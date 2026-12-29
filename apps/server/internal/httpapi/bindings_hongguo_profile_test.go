package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

type fakeHongguoProfileProvider struct {
	*fakeHongguoSMSProvider

	mu         sync.Mutex
	result     *hongguo.BridgeProfileResult
	err        error
	calls      int
	lastCookie string
	lastToken  string
	onCall     func()
}

var (
	_ hongguo.Provider        = (*fakeHongguoProfileProvider)(nil)
	_ hongguo.ProfileProvider = (*fakeHongguoProfileProvider)(nil)
)

func (f *fakeHongguoProfileProvider) setProfile(result *hongguo.BridgeProfileResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.result = result
	f.err = err
}

func (f *fakeHongguoProfileProvider) setOnCall(fn func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.onCall = fn
}

func (f *fakeHongguoProfileProvider) HongguoProfile(_ context.Context, cookie, token string) (*hongguo.BridgeProfileResult, error) {
	f.mu.Lock()
	f.calls++
	f.lastCookie = cookie
	f.lastToken = token
	onCall := f.onCall
	result := f.result
	err := f.err
	f.mu.Unlock()
	if onCall != nil {
		onCall()
	}
	if result == nil {
		return nil, err
	}
	copied := *result
	return &copied, err
}

func (f *fakeHongguoProfileProvider) profileCalls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

func (f *fakeHongguoProfileProvider) lastProfileCredential() (string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastCookie, f.lastToken
}

func seedHongguoBindingRow(store *fakeHongguoBindingDB, userID uuid.UUID, platform, uid, displayName string, avatar *string, credential string) {
	store.mu.Lock()
	defer store.mu.Unlock()
	now := time.Now().UTC()
	store.rows[fakeBindingKey(userID, platform)] = db.UserBinding{
		UserID:      userID,
		Platform:    platform,
		PlatformUid: uid,
		DisplayName: displayName,
		AvatarUrl:   avatar,
		Credential:  credential,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	store.uidOwners[fakeUIDKey(platform, uid)] = userID
}

func sealHongguoTestCredential(t *testing.T, s *Server, cookie, token string) string {
	t.Helper()
	sealed, err := s.bindingBox.Seal([]byte(hongguo.EncodeCredential(cookie, token)))
	if err != nil {
		t.Fatalf("seal credential: %v", err)
	}
	return sealed
}

func decodeBindingList(t *testing.T, rec *httptest.ResponseRecorder) api.PlatformBindingListResponse {
	t.Helper()
	var resp api.PlatformBindingListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode binding list %q: %v", rec.Body.String(), err)
	}
	return resp
}

func bindingItemForPlatform(t *testing.T, resp api.PlatformBindingListResponse, platform string) api.PlatformBinding {
	t.Helper()
	for _, item := range resp.Items {
		if string(item.Platform) == platform {
			return item
		}
	}
	t.Fatalf("binding for %q not found in %+v", platform, resp.Items)
	return api.PlatformBinding{}
}

func TestHandleListBindingsBackfillsHongguoAvatar(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoProfileProvider{
		fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
		result: &hongguo.BridgeProfileResult{
			OK:       true,
			UID:      "uid-profile",
			UserName: "红果昵称",
			Avatar:   "http://img.example/backfill.jpg",
		},
	}
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie; passport_csrf_token=csrf", "synthetic-token")
	seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "红果账号", nil, sealed)

	rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
	if item.AvatarUrl == nil || *item.AvatarUrl != "https://img.example/backfill.jpg" {
		t.Fatalf("avatarUrl = %v", item.AvatarUrl)
	}
	if item.DisplayName != "红果昵称" {
		t.Fatalf("displayName = %q, want 红果昵称", item.DisplayName)
	}
	if item.Status != api.PlatformBindingStatusValid {
		t.Fatalf("status = %q, want valid", item.Status)
	}
	if provider.profileCalls() != 1 {
		t.Fatalf("profile calls = %d, want 1", provider.profileCalls())
	}
	cookie, token := provider.lastProfileCredential()
	if cookie != "sessionid=synthetic-cookie; passport_csrf_token=csrf" || token != "synthetic-token" {
		t.Fatalf("profile credential cookie=%q token=%q", cookie, token)
	}
	row, ok := store.binding(user.ID, "hongguo")
	if !ok || row.AvatarUrl == nil || *row.AvatarUrl != "https://img.example/backfill.jpg" {
		t.Fatalf("stored row = %+v ok=%v", row, ok)
	}
	if row.DisplayName != "红果昵称" || row.PlatformUid != "uid-existing" || row.Credential != sealed {
		t.Fatalf("backfill overwrote preserved fields: %+v", row)
	}
	if store.upsertCount() != 1 {
		t.Fatalf("upsert calls = %d, want 1", store.upsertCount())
	}
	logText := logs.String()
	for _, forbidden := range []string{"synthetic-cookie", "synthetic-token", "passport_csrf_token"} {
		if strings.Contains(logText, forbidden) {
			t.Fatalf("logs leaked %q: %s", forbidden, logText)
		}
	}

	// Once the avatar is present, subsequent list calls do not query the profile.
	rec2 := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec2.Code != http.StatusOK {
		t.Fatalf("second status = %d body=%s", rec2.Code, rec2.Body.String())
	}
	if provider.profileCalls() != 1 || store.upsertCount() != 1 {
		t.Fatalf("repeat list profile=%d upsert=%d", provider.profileCalls(), store.upsertCount())
	}
	item2 := bindingItemForPlatform(t, decodeBindingList(t, rec2), "hongguo")
	if item2.AvatarUrl == nil || *item2.AvatarUrl != "https://img.example/backfill.jpg" {
		t.Fatalf("second avatarUrl = %v", item2.AvatarUrl)
	}
}

func TestHandleListBindingsSkipsHongguoBackfillWhenAvatarPresentOrUnsupported(t *testing.T) {
	t.Run("existing avatar", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoProfileProvider{
			fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
			result:                 &hongguo.BridgeProfileResult{OK: true, UserName: "不应覆盖", Avatar: "https://img.example/new.jpg"},
		}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
		existingAvatar := "https://img.example/existing.jpg"
		seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "已有名字", &existingAvatar, sealed)

		rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
		if item.AvatarUrl == nil || *item.AvatarUrl != existingAvatar || item.DisplayName != "已有名字" {
			t.Fatalf("item = %+v", item)
		}
		if provider.profileCalls() != 0 || store.upsertCount() != 0 {
			t.Fatalf("profile calls=%d upserts=%d, want 0", provider.profileCalls(), store.upsertCount())
		}
	})

	t.Run("provider without profile capability", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &stubHongguoProvider{inner: hongguo.NewMockProvider()}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
		seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "红果账号", nil, sealed)

		rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
		if item.AvatarUrl != nil {
			t.Fatalf("avatarUrl = %v, want nil", item.AvatarUrl)
		}
		if store.upsertCount() != 0 {
			t.Fatalf("upserts = %d, want 0", store.upsertCount())
		}
	})

	t.Run("empty string avatar pointer is backfilled", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoProfileProvider{
			fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
			result:                 &hongguo.BridgeProfileResult{OK: true, Avatar: "https://img.example/filled.jpg"},
		}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
		emptyAvatar := ""
		seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "已有名字", &emptyAvatar, sealed)

		rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
		item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
		if item.AvatarUrl == nil || *item.AvatarUrl != "https://img.example/filled.jpg" {
			t.Fatalf("item = %+v", item)
		}
		if item.DisplayName != "已有名字" {
			t.Fatalf("displayName = %q, want preserved", item.DisplayName)
		}
	})
}

func TestHandleListBindingsBackfillFailureKeepsOldValuesAndIsThrottled(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	secretErr := errors.New("SENSITIVE-UPSTREAM synthetic-cookie synthetic-token 13800000000")
	provider := &fakeHongguoProfileProvider{
		fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
		err:                    secretErr,
	}
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "synthetic-token")
	seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "红果账号", nil, sealed)

	rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
	if item.AvatarUrl != nil || item.DisplayName != "红果账号" {
		t.Fatalf("failure should keep old values: %+v", item)
	}
	row, _ := store.binding(user.ID, "hongguo")
	if row.AvatarUrl != nil || row.DisplayName != "红果账号" || row.Credential != sealed || store.upsertCount() != 0 {
		t.Fatalf("stored row changed on failure: %+v upserts=%d", row, store.upsertCount())
	}
	if provider.profileCalls() != 1 {
		t.Fatalf("profile calls = %d, want 1", provider.profileCalls())
	}
	logText := logs.String()
	for _, forbidden := range []string{
		"SENSITIVE", "synthetic-cookie", "synthetic-token", "13800000000", "sessionid=",
	} {
		if strings.Contains(logText, forbidden) || strings.Contains(rec.Body.String(), forbidden) {
			t.Fatalf("failure leaked %q: logs=%s body=%s", forbidden, logText, rec.Body.String())
		}
	}
	if !strings.Contains(logText, "upstream") {
		t.Fatalf("logs missing safe errorClass: %s", logText)
	}

	// A short-term backoff suppresses repeated profile requests for the same credential.
	rec2 := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec2.Code != http.StatusOK {
		t.Fatalf("second status = %d body=%s", rec2.Code, rec2.Body.String())
	}
	if provider.profileCalls() != 1 || store.upsertCount() != 0 {
		t.Fatalf("throttle failed profile=%d upserts=%d", provider.profileCalls(), store.upsertCount())
	}
}

func TestHandleListBindingsBackfillInvalidProfileDoesNotUpdate(t *testing.T) {
	cases := []struct {
		name    string
		result  *hongguo.BridgeProfileResult
		wantErr error
	}{
		{
			name:   "invalid avatar and blank name",
			result: &hongguo.BridgeProfileResult{OK: true, Avatar: "javascript:alert(1)", UserName: "   "},
		},
		{
			name:   "control characters in name only",
			result: &hongguo.BridgeProfileResult{OK: true, Avatar: "https://img.example/a b.jpg", UserName: "\n\t"},
		},
		{
			name: "nil result",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user := hongguoTestUser(uuid.New(), "jwt-token-a")
			store := newFakeHongguoBindingDB()
			provider := &fakeHongguoProfileProvider{
				fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
				result:                 tc.result,
				err:                    tc.wantErr,
			}
			s := newHongguoSMSHandlerServer(provider, store, nil)
			sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
			seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "已有名字", nil, sealed)

			rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
			}
			item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
			if item.AvatarUrl != nil || item.DisplayName != "已有名字" {
				t.Fatalf("invalid profile updated item: %+v", item)
			}
			if store.upsertCount() != 0 {
				t.Fatalf("invalid profile upserts = %d, want 0", store.upsertCount())
			}
			if provider.profileCalls() != 1 {
				t.Fatalf("profile calls = %d, want 1", provider.profileCalls())
			}
		})
	}
}

func TestHandleListBindingsBackfillDoesNotOverwriteConcurrentChanges(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoProfileProvider{
		fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
		result: &hongguo.BridgeProfileResult{
			OK:       true,
			UserName: "覆盖尝试",
			Avatar:   "https://img.example/backfill.jpg",
		},
	}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
	seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "红果账号", nil, sealed)

	concurrentAvatar := "https://img.example/concurrent.jpg"
	provider.setOnCall(func() {
		store.mu.Lock()
		defer store.mu.Unlock()
		row := store.rows[fakeBindingKey(user.ID, "hongguo")]
		row.AvatarUrl = &concurrentAvatar
		store.rows[fakeBindingKey(user.ID, "hongguo")] = row
	})

	rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
	if item.AvatarUrl == nil || *item.AvatarUrl != concurrentAvatar {
		t.Fatalf("concurrent avatar overwritten in response: %+v", item)
	}
	row, _ := store.binding(user.ID, "hongguo")
	if row.AvatarUrl == nil || *row.AvatarUrl != concurrentAvatar || store.upsertCount() != 0 {
		t.Fatalf("concurrent avatar overwritten in store: %+v upserts=%d", row, store.upsertCount())
	}

	t.Run("credential changed concurrently", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoProfileProvider{
			fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
			result:                 &hongguo.BridgeProfileResult{OK: true, Avatar: "https://img.example/backfill.jpg"},
		}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
		seedHongguoBindingRow(store, user.ID, "hongguo", "uid-existing", "红果账号", nil, sealed)
		newSealed := sealHongguoTestCredential(t, s, "sessionid=new-cookie", "new-token")
		newAvatar := "https://img.example/new-binding.jpg"
		provider.setOnCall(func() {
			store.mu.Lock()
			defer store.mu.Unlock()
			row := store.rows[fakeBindingKey(user.ID, "hongguo")]
			row.Credential = newSealed
			row.AvatarUrl = &newAvatar
			row.DisplayName = "新绑定"
			store.rows[fakeBindingKey(user.ID, "hongguo")] = row
		})

		rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		item := bindingItemForPlatform(t, decodeBindingList(t, rec), "hongguo")
		if item.AvatarUrl == nil || *item.AvatarUrl != newAvatar || item.DisplayName != "新绑定" {
			t.Fatalf("concurrent binding not preserved in response: %+v", item)
		}
		row, _ := store.binding(user.ID, "hongguo")
		if row.Credential != newSealed || row.AvatarUrl == nil || *row.AvatarUrl != newAvatar || store.upsertCount() != 0 {
			t.Fatalf("concurrent binding overwritten: %+v upserts=%d", row, store.upsertCount())
		}
	})
}

func TestHandleListBindingsOtherPlatformUnaffected(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoProfileProvider{
		fakeHongguoSMSProvider: &fakeHongguoSMSProvider{},
		result:                 &hongguo.BridgeProfileResult{OK: true, Avatar: "https://img.example/should-not-use.jpg"},
	}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	sealed := sealHongguoTestCredential(t, s, "sessionid=synthetic-cookie", "")
	dummy, err := s.bindingBox.Seal([]byte("other-credential"))
	if err != nil {
		t.Fatalf("seal: %v", err)
	}
	seedHongguoBindingRow(store, user.ID, "other", "other-uid", "其他平台", nil, dummy)
	seedHongguoBindingRow(store, user.ID, "hongguo", "hg-uid", "红果账号", nil, sealed)

	rec := callHongguoHandler(t, s.handleListBindings, &user, http.MethodGet, "/api/v1/auth/me/bindings", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingList(t, rec)
	other := bindingItemForPlatform(t, resp, "other")
	if other.AvatarUrl != nil || other.DisplayName != "其他平台" {
		t.Fatalf("other platform item changed: %+v", other)
	}
	hongguoItem := bindingItemForPlatform(t, resp, "hongguo")
	if hongguoItem.AvatarUrl == nil || *hongguoItem.AvatarUrl != "https://img.example/should-not-use.jpg" {
		t.Fatalf("hongguo item = %+v", hongguoItem)
	}
	if provider.profileCalls() != 1 {
		t.Fatalf("profile calls = %d, want 1 (hongguo only)", provider.profileCalls())
	}
	if row, _ := store.binding(user.ID, "other"); row.Credential != dummy || row.AvatarUrl != nil {
		t.Fatalf("other platform row changed: %+v", row)
	}
}

func TestHongguoSMSLoginInvalidAvatarLeavesAvatarNull(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	provider.setLogin(&hongguo.BridgeSMSLoginResult{
		OK:       true,
		Cookie:   "sessionid=secret-cookie",
		Token:    "secret-token",
		UID:      "uid-1",
		UserName: "红果用户",
		Avatar:   "javascript:alert(1)",
	}, nil)
	s := newHongguoSMSHandlerServer(provider, store, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/login",
		`{"mobile":"13800000000","code":"123456"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingStatusResponse(t, rec)
	if resp.Status != bindingStatusConfirmed || resp.Binding == nil {
		t.Fatalf("response = %+v", resp)
	}
	if resp.Binding.AvatarUrl != nil {
		t.Fatalf("binding avatarUrl = %v, want nil", resp.Binding.AvatarUrl)
	}
	row, ok := store.binding(user.ID, "hongguo")
	if !ok || row.AvatarUrl != nil {
		t.Fatalf("stored row = %+v ok=%v", row, ok)
	}
}
