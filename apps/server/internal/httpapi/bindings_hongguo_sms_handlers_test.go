package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bindingbox"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

type fakeHongguoBindingDB struct {
	mu          sync.Mutex
	rows        map[string]db.UserBinding
	uidOwners   map[string]uuid.UUID
	upsertCalls int
}

func newFakeHongguoBindingDB() *fakeHongguoBindingDB {
	return &fakeHongguoBindingDB{
		rows:      make(map[string]db.UserBinding),
		uidOwners: make(map[string]uuid.UUID),
	}
}

func fakeBindingKey(userID uuid.UUID, platform string) string {
	return userID.String() + "|" + platform
}

func fakeUIDKey(platform, uid string) string {
	return platform + "|" + uid
}

func (f *fakeHongguoBindingDB) seedBinding(userID uuid.UUID, platform, uid, displayName, credential string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now().UTC()
	f.rows[fakeBindingKey(userID, platform)] = db.UserBinding{
		UserID:      userID,
		Platform:    platform,
		PlatformUid: uid,
		DisplayName: displayName,
		Credential:  credential,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	f.uidOwners[fakeUIDKey(platform, uid)] = userID
}

func (f *fakeHongguoBindingDB) binding(userID uuid.UUID, platform string) (db.UserBinding, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row, ok := f.rows[fakeBindingKey(userID, platform)]
	return row, ok
}

func (f *fakeHongguoBindingDB) deleteBinding(userID uuid.UUID, platform string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if row, ok := f.rows[fakeBindingKey(userID, platform)]; ok {
		if owner, owned := f.uidOwners[fakeUIDKey(platform, row.PlatformUid)]; owned && owner == userID {
			delete(f.uidOwners, fakeUIDKey(platform, row.PlatformUid))
		}
		delete(f.rows, fakeBindingKey(userID, platform))
	}
}

func (f *fakeHongguoBindingDB) upsertCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.upsertCalls
}

func (f *fakeHongguoBindingDB) Exec(context.Context, string, ...interface{}) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, errors.New("not implemented")
}

func (f *fakeHongguoBindingDB) Query(_ context.Context, sql string, args ...interface{}) (pgx.Rows, error) {
	if !strings.Contains(sql, "FROM user_bindings") || len(args) < 1 {
		return nil, errors.New("not implemented")
	}
	userID, ok := args[0].(uuid.UUID)
	if !ok {
		return nil, errors.New("bad list args")
	}
	f.mu.Lock()
	rows := make([]db.UserBinding, 0, len(f.rows))
	for _, row := range f.rows {
		if row.UserID == userID {
			rows = append(rows, row)
		}
	}
	f.mu.Unlock()
	sort.Slice(rows, func(i, j int) bool { return rows[i].Platform < rows[j].Platform })
	return &fakeBindingRows{rows: rows}, nil
}

type fakeBindingRows struct {
	rows   []db.UserBinding
	index  int
	closed bool
}

func (r *fakeBindingRows) Close() { r.closed = true }

func (r *fakeBindingRows) Err() error { return nil }

func (r *fakeBindingRows) CommandTag() pgconn.CommandTag { return pgconn.CommandTag{} }

func (r *fakeBindingRows) FieldDescriptions() []pgconn.FieldDescription { return nil }

func (r *fakeBindingRows) Next() bool {
	if r.closed || r.index >= len(r.rows) {
		r.closed = true
		return false
	}
	return true
}

func (r *fakeBindingRows) Scan(dest ...interface{}) error {
	if r.index < 0 || r.index >= len(r.rows) {
		return errors.New("scan without row")
	}
	err := fakeBindingRow{row: r.rows[r.index]}.Scan(dest...)
	r.index++
	return err
}

func (r *fakeBindingRows) Values() ([]interface{}, error) {
	if r.index <= 0 || r.index > len(r.rows) {
		return nil, errors.New("values without row")
	}
	row := r.rows[r.index-1]
	return []interface{}{row.UserID, row.Platform, row.PlatformUid, row.DisplayName, row.AvatarUrl, row.Credential, row.CreatedAt, row.UpdatedAt}, nil
}

func (r *fakeBindingRows) RawValues() [][]byte { return nil }

func (r *fakeBindingRows) Conn() *pgx.Conn { return nil }

func (r *fakeBindingRows) TypeMap() *pgtype.Map { return nil }

func (f *fakeHongguoBindingDB) QueryRow(_ context.Context, sql string, args ...interface{}) pgx.Row {
	if strings.Contains(sql, "FROM user_bindings") {
		if len(args) < 2 {
			return fakeBindingRow{err: errors.New("bad get args")}
		}
		userID, ok := args[0].(uuid.UUID)
		platform, ok2 := args[1].(string)
		if !ok || !ok2 {
			return fakeBindingRow{err: errors.New("bad get args")}
		}
		f.mu.Lock()
		row, found := f.rows[fakeBindingKey(userID, platform)]
		f.mu.Unlock()
		if !found {
			return fakeBindingRow{err: pgx.ErrNoRows}
		}
		return fakeBindingRow{row: row}
	}
	if strings.Contains(sql, "INSERT INTO user_bindings") {
		if len(args) < 6 {
			return fakeBindingRow{err: errors.New("bad upsert args")}
		}
		userID, ok0 := args[0].(uuid.UUID)
		platform, ok1 := args[1].(string)
		uid, ok2 := args[2].(string)
		displayName, ok3 := args[3].(string)
		avatar, ok4 := args[4].(*string)
		credential, ok5 := args[5].(string)
		if !ok0 || !ok1 || !ok2 || !ok3 || !ok4 || !ok5 {
			return fakeBindingRow{err: errors.New("bad upsert args")}
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		if owner, exists := f.uidOwners[fakeUIDKey(platform, uid)]; exists && owner != userID {
			return fakeBindingRow{err: &pgconn.PgError{Code: "23505", Message: "duplicate key value violates unique constraint"}}
		}
		if existing, exists := f.rows[fakeBindingKey(userID, platform)]; exists {
			if existing.PlatformUid != uid {
				if owner, stillOwned := f.uidOwners[fakeUIDKey(platform, existing.PlatformUid)]; stillOwned && owner == userID {
					delete(f.uidOwners, fakeUIDKey(platform, existing.PlatformUid))
				}
			}
		}
		now := time.Now().UTC()
		createdAt := now
		if existing, exists := f.rows[fakeBindingKey(userID, platform)]; exists {
			createdAt = existing.CreatedAt
		}
		row := db.UserBinding{
			UserID:      userID,
			Platform:    platform,
			PlatformUid: uid,
			DisplayName: displayName,
			AvatarUrl:   avatar,
			Credential:  credential,
			CreatedAt:   createdAt,
			UpdatedAt:   now,
		}
		f.rows[fakeBindingKey(userID, platform)] = row
		f.uidOwners[fakeUIDKey(platform, uid)] = userID
		f.upsertCalls++
		return fakeBindingRow{row: row}
	}
	return fakeBindingRow{err: errors.New("unexpected query")}
}

type fakeBindingRow struct {
	row db.UserBinding
	err error
}

func (r fakeBindingRow) Scan(dest ...interface{}) error {
	if r.err != nil {
		return r.err
	}
	values := []interface{}{
		r.row.UserID,
		r.row.Platform,
		r.row.PlatformUid,
		r.row.DisplayName,
		r.row.AvatarUrl,
		r.row.Credential,
		r.row.CreatedAt,
		r.row.UpdatedAt,
	}
	if len(dest) != len(values) {
		return fmt.Errorf("scan destination count %d, want %d", len(dest), len(values))
	}
	for i, target := range dest {
		switch ptr := target.(type) {
		case *uuid.UUID:
			value, ok := values[i].(uuid.UUID)
			if !ok {
				return fmt.Errorf("scan %d type mismatch", i)
			}
			*ptr = value
		case *string:
			value, ok := values[i].(string)
			if !ok {
				return fmt.Errorf("scan %d type mismatch", i)
			}
			*ptr = value
		case **string:
			value, ok := values[i].(*string)
			if !ok {
				return fmt.Errorf("scan %d type mismatch", i)
			}
			*ptr = value
		case *time.Time:
			value, ok := values[i].(time.Time)
			if !ok {
				return fmt.Errorf("scan %d type mismatch", i)
			}
			*ptr = value
		default:
			return fmt.Errorf("scan destination %T unsupported", target)
		}
	}
	return nil
}

type fakeHongguoSMSProvider struct {
	mu sync.Mutex

	loginResult *hongguo.BridgeSMSLoginResult
	loginErr    error
	loginCalls  int

	sendResult *hongguo.BridgeSMSCodeResult
	sendErr    error
	sendCalls  int

	verifyFn       func(ctx context.Context, mobile, code, challengeID string) (*hongguo.BridgeSMSMFAVerifyResult, error)
	verifyResult   *hongguo.BridgeSMSMFAVerifyResult
	verifyErr      error
	verifyCalls    int
	lastVerifyArgs [3]string
}

var (
	_ hongguo.Provider       = (*fakeHongguoSMSProvider)(nil)
	_ hongguo.SMSProvider    = (*fakeHongguoSMSProvider)(nil)
	_ hongguo.SMSMFAProvider = (*fakeHongguoSMSProvider)(nil)
)

func (f *fakeHongguoSMSProvider) Search(context.Context, string, int, string) ([]hongguo.Drama, bool, error) {
	return nil, false, errors.New("unused")
}

func (f *fakeHongguoSMSProvider) Episodes(context.Context, string, string) (*hongguo.EpisodesResult, error) {
	return nil, errors.New("unused")
}

func (f *fakeHongguoSMSProvider) Play(context.Context, string, string, string) (*hongguo.PlayInfo, error) {
	return nil, errors.New("unused")
}

func (f *fakeHongguoSMSProvider) setLogin(result *hongguo.BridgeSMSLoginResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.loginResult = result
	f.loginErr = err
}

func (f *fakeHongguoSMSProvider) setSend(result *hongguo.BridgeSMSCodeResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sendResult = result
	f.sendErr = err
}

func (f *fakeHongguoSMSProvider) setVerify(result *hongguo.BridgeSMSMFAVerifyResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.verifyResult = result
	f.verifyErr = err
	f.verifyFn = nil
}

func (f *fakeHongguoSMSProvider) setVerifyFn(fn func(ctx context.Context, mobile, code, challengeID string) (*hongguo.BridgeSMSMFAVerifyResult, error)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.verifyFn = fn
	f.verifyResult = nil
	f.verifyErr = nil
}

func (f *fakeHongguoSMSProvider) SendHongguoSMSCode(context.Context, string) (*hongguo.BridgeSMSCodeResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sendCalls++
	return f.sendResult, f.sendErr
}

func (f *fakeHongguoSMSProvider) HongguoSMSLogin(context.Context, string, string) (*hongguo.BridgeSMSLoginResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.loginCalls++
	return f.loginResult, f.loginErr
}

func (f *fakeHongguoSMSProvider) HongguoSMSMFAVerify(ctx context.Context, mobile, code, challengeID string) (*hongguo.BridgeSMSMFAVerifyResult, error) {
	f.mu.Lock()
	f.verifyCalls++
	f.lastVerifyArgs = [3]string{mobile, code, challengeID}
	fn := f.verifyFn
	result := f.verifyResult
	err := f.verifyErr
	f.mu.Unlock()
	if fn != nil {
		return fn(ctx, mobile, code, challengeID)
	}
	if result == nil {
		return nil, err
	}
	copied := *result
	if result.Directions != nil {
		copied.Directions = append([]hongguo.BridgeSMSMFADirection(nil), result.Directions...)
	}
	return &copied, err
}

func (f *fakeHongguoSMSProvider) counts() (login, send, verify int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.loginCalls, f.sendCalls, f.verifyCalls
}

func (f *fakeHongguoSMSProvider) lastVerify() [3]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastVerifyArgs
}

func hongguoTestUser(id uuid.UUID, token string) authedUser {
	return authedUser{
		ID:          id,
		Username:    "tester",
		DisplayName: "Tester",
		Status:      "active",
		Token:       token,
	}
}

func newHongguoSMSHandlerServer(provider hongguo.Provider, store *fakeHongguoBindingDB, logs *bytes.Buffer) *Server {
	lg := slog.New(slog.NewTextHandler(io.Discard, nil))
	if logs != nil {
		lg = slog.New(slog.NewJSONHandler(logs, nil))
	}
	return &Server{
		log:        lg,
		hongguo:    provider,
		queries:    db.New(store),
		bindingBox: bindingbox.New("unit-test-binding-secret"),
	}
}

func callHongguoHandler(t *testing.T, handler gin.HandlerFunc, user *authedUser, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	c.Request = req
	if user != nil {
		c.Set(ctxUserKey, *user)
	}
	handler(c)
	c.Writer.WriteHeaderNow()
	return rec
}

func decodeBindingStatusResponse(t *testing.T, rec *httptest.ResponseRecorder) api.BindingQrStatusResponse {
	t.Helper()
	var resp api.BindingQrStatusResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode binding response %q: %v", rec.Body.String(), err)
	}
	return resp
}

func decodeHongguoErrorEnvelope(t *testing.T, rec *httptest.ResponseRecorder) api.ErrorResponse {
	t.Helper()
	var body api.ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error response %q: %v", rec.Body.String(), err)
	}
	return body
}

func seedHongguoMFAChallenge(t *testing.T, s *Server, provider *fakeHongguoSMSProvider, user authedUser, mobile, challengeID string) api.HongguoSmsMfaChallenge {
	t.Helper()
	provider.setLogin(&hongguo.BridgeSMSLoginResult{
		OK:                false,
		Status:            "mfaRequired",
		MFARequired:       true,
		ChallengeID:       challengeID,
		Mobile:            hongguo.MaskMobile(mobile),
		RequiresManualSMS: true,
		Directions:        []hongguo.BridgeSMSMFADirection{{Recipient: "10086", Text: "SENDVERIFY"}},
		Message:           "请保留原登录验证码并按指引发送短信",
	}, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/login",
		`{"mobile":"`+mobile+`","code":"123456"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("seed login status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingStatusResponse(t, rec)
	if resp.Status != bindingStatusMFARequired || resp.Mfa == nil || resp.Mfa.ChallengeId != challengeID {
		t.Fatalf("seed login response = %+v", resp)
	}
	return *resp.Mfa
}

func TestHongguoSMSLoginMFAChallenge(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	provider.setLogin(&hongguo.BridgeSMSLoginResult{
		OK:                false,
		Status:            "mfaRequired",
		MFARequired:       true,
		ErrorCode:         "mfa_required",
		ChallengeID:       "challenge_alpha_123",
		Mobile:            "13800000000",
		RequiresManualSMS: true,
		Directions: []hongguo.BridgeSMSMFADirection{
			{Recipient: "10086", Text: "请发送 HF\n123"},
			{Recipient: "10086", Text: "第二"},
			{Recipient: "10086", Text: "第三"},
			{Recipient: "10086", Text: "第四"},
			{Recipient: "10086", Text: "第五"},
			{Recipient: "10086", Text: "第六"},
		},
		Message: "请保留原登录短信验证码 13800000000，并按指引发送短信后继续绑定\n",
	}, nil)
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/login",
		`{"mobile":"13800000000","code":"123456"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingStatusResponse(t, rec)
	if resp.Status != bindingStatusMFARequired {
		t.Fatalf("status = %q, want mfa_required", resp.Status)
	}
	if resp.MfaRequired == nil || !*resp.MfaRequired {
		t.Fatalf("mfaRequired = %v, want true", resp.MfaRequired)
	}
	if resp.Message == nil || *resp.Message != hongguoSMSMFATopMessage {
		t.Fatalf("message = %v, want %q", resp.Message, hongguoSMSMFATopMessage)
	}
	if resp.Binding != nil || resp.Mfa == nil {
		t.Fatalf("response binding=%v mfa=%v", resp.Binding, resp.Mfa)
	}
	mfa := resp.Mfa
	if mfa.ChallengeId != "challenge_alpha_123" || mfa.Mobile != "138****0000" || !mfa.RequiresManualSms {
		t.Fatalf("mfa = %+v", mfa)
	}
	if len(mfa.Directions) != 5 || mfa.Directions[0].Recipient != "10086" || strings.Contains(mfa.Directions[0].Text, "\n") {
		t.Fatalf("directions = %+v", mfa.Directions)
	}
	if strings.Contains(mfa.Message, "\n") || !strings.Contains(mfa.Message, "请保留原登录短信验证码") {
		t.Fatalf("mfa message = %q", mfa.Message)
	}
	raw := rec.Body.String()
	for _, forbidden := range []string{"13800000000", `"cookie"`, `"token"`, `"binding"`} {
		if strings.Contains(raw, forbidden) {
			t.Fatalf("login MFA response leaked %q: %s", forbidden, raw)
		}
	}
	if store.upsertCount() != 0 {
		t.Fatalf("binding upserts = %d, want 0", store.upsertCount())
	}
	s.hongguoSMSMfaMu.Lock()
	stored := len(s.hongguoSMSMfaChallenges)
	s.hongguoSMSMfaMu.Unlock()
	if stored != 1 {
		t.Fatalf("stored challenges = %d, want 1", stored)
	}
	logText := logs.String()
	for _, forbidden := range []string{"13800000000", "123456", "challenge_alpha_123", "10086", "HF"} {
		if strings.Contains(logText, forbidden) {
			t.Fatalf("logs leaked %q: %s", forbidden, logText)
		}
	}
}

func TestHongguoSMSLoginNonMFARegression(t *testing.T) {
	t.Run("success encrypts binding", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		provider.setLogin(&hongguo.BridgeSMSLoginResult{
			OK:          true,
			Cookie:      "sessionid=secret-cookie; passport_csrf_token=csrf",
			Token:       "secret-token",
			UID:         "uid-1",
			UserName:    "红果用户",
			Avatar:      "http://img.example/avatar.jpg",
			DiagHeaders: []string{"x-tt-token"},
			TokenPath:   "data.token",
		}, nil)
		var logs bytes.Buffer
		s := newHongguoSMSHandlerServer(provider, store, &logs)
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
		if resp.Binding.Platform != api.Hongguo || resp.Binding.DisplayName != "红果用户" || resp.Binding.Status != api.PlatformBindingStatusValid {
			t.Fatalf("binding = %+v", resp.Binding)
		}
		if resp.Binding.AvatarUrl == nil || *resp.Binding.AvatarUrl != "https://img.example/avatar.jpg" {
			t.Fatalf("binding avatarUrl = %v", resp.Binding.AvatarUrl)
		}
		if strings.Contains(rec.Body.String(), "secret-cookie") || strings.Contains(rec.Body.String(), "secret-token") {
			t.Fatalf("response leaked session: %s", rec.Body.String())
		}
		row, ok := store.binding(user.ID, "hongguo")
		if !ok || row.PlatformUid != "uid-1" || row.DisplayName != "红果用户" {
			t.Fatalf("stored binding = %+v ok=%v", row, ok)
		}
		if row.AvatarUrl == nil || *row.AvatarUrl != "https://img.example/avatar.jpg" {
			t.Fatalf("stored avatarUrl = %v", row.AvatarUrl)
		}
		if strings.Contains(row.Credential, "secret-cookie") || strings.Contains(row.Credential, "secret-token") {
			t.Fatalf("credential stored in plaintext: %q", row.Credential)
		}
		plain, err := s.bindingBox.Open(row.Credential)
		if err != nil {
			t.Fatalf("open credential: %v", err)
		}
		cookie, token := hongguo.ParseCredential(string(plain))
		if cookie != "sessionid=secret-cookie; passport_csrf_token=csrf" || token != "secret-token" {
			t.Fatalf("decrypted credential cookie=%q token=%q", cookie, token)
		}
	})
	t.Run("normal failure", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		provider.setLogin(&hongguo.BridgeSMSLoginResult{OK: false, Error: "验证码不正确，请重试", ErrorCode: "1203"}, nil)
		s := newHongguoSMSHandlerServer(provider, store, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/login",
			`{"mobile":"13800000000","code":"123456"}`)
		resp := decodeBindingStatusResponse(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || *resp.Message != "验证码不正确，请重试" {
			t.Fatalf("response = %d %+v body=%s", rec.Code, resp, rec.Body.String())
		}
		if store.upsertCount() != 0 {
			t.Fatal("failure must not create binding")
		}
	})
	t.Run("already bound", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		store.seedBinding(user.ID, "hongguo", "uid-existing", "已有", "sealed")
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/login",
			`{"mobile":"13800000000","code":"123456"}`)
		if rec.Code != http.StatusConflict {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "already_bound" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatal("already bound must not verify")
		}
	})
	t.Run("disabled", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		s := newHongguoSMSHandlerServer(nil, newFakeHongguoBindingDB(), nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/login",
			`{"mobile":"13800000000","code":"123456"}`)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("status = %d", rec.Code)
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "hongguo_disabled" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
	})
	t.Run("invalid input", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/login",
			`{"mobile":"123","code":"123456"}`)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d", rec.Code)
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "invalid_input" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if login, _, _ := provider.counts(); login != 0 {
			t.Fatal("invalid input must not call provider")
		}
	})
	t.Run("upstream error redacted", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		provider := &fakeHongguoSMSProvider{}
		secret := "SENSITIVE-UPSTREAM 13800000000 123456"
		provider.setLogin(nil, fmt.Errorf("%w: %s", hongguo.ErrUpstream, secret))
		var logs bytes.Buffer
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), &logs)
		rec := callHongguoHandler(t, s.handleHongguoSmsLogin, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/login",
			`{"mobile":"13800000000","code":"123456"}`)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_upstream" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if strings.Contains(rec.Body.String(), secret) || strings.Contains(logs.String(), secret) {
			t.Fatalf("upstream error leaked: body=%s logs=%s", rec.Body.String(), logs.String())
		}
	})
}

func TestHongguoSMSMFAVerifySuccess(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_success_123")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:       true,
		Cookie:   "sessionid=new-session; sessionid_ss=new-session-ss",
		Token:    "tt-token-new",
		UID:      "uid-new",
		UserName: "新账号",
		Avatar:   "https://img.example/mfa.jpg",
	}, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"654321","challengeId":"`+challenge.ChallengeId+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingStatusResponse(t, rec)
	if resp.Status != bindingStatusConfirmed || resp.Binding == nil {
		t.Fatalf("response = %+v body=%s", resp, rec.Body.String())
	}
	if resp.Binding.DisplayName != "新账号" || resp.Binding.Platform != api.Hongguo {
		t.Fatalf("binding = %+v", resp.Binding)
	}
	if resp.Binding.AvatarUrl == nil || *resp.Binding.AvatarUrl != "https://img.example/mfa.jpg" {
		t.Fatalf("binding avatarUrl = %v", resp.Binding.AvatarUrl)
	}
	args := provider.lastVerify()
	if args[0] != "13800000000" || args[1] != "654321" || args[2] != "challenge_success_123" {
		t.Fatalf("provider args = %#v", args)
	}
	raw := rec.Body.String()
	for _, forbidden := range []string{"13800000000", "654321", "new-session", "tt-token-new", "challenge_success_123"} {
		if strings.Contains(raw, forbidden) {
			t.Fatalf("verify response leaked %q: %s", forbidden, raw)
		}
	}
	row, ok := store.binding(user.ID, "hongguo")
	if !ok || row.PlatformUid != "uid-new" || row.DisplayName != "新账号" {
		t.Fatalf("stored binding = %+v ok=%v", row, ok)
	}
	if row.AvatarUrl == nil || *row.AvatarUrl != "https://img.example/mfa.jpg" {
		t.Fatalf("stored avatarUrl = %v", row.AvatarUrl)
	}
	plain, err := s.bindingBox.Open(row.Credential)
	if err != nil {
		t.Fatalf("open credential: %v", err)
	}
	cookie, token := hongguo.ParseCredential(string(plain))
	if cookie != "sessionid=new-session; sessionid_ss=new-session-ss" || token != "tt-token-new" {
		t.Fatalf("decrypted credential cookie=%q token=%q", cookie, token)
	}
	logText := logs.String()
	for _, forbidden := range []string{"13800000000", "654321", "challenge_success_123", "new-session", "tt-token-new", "SENDVERIFY", "10086"} {
		if strings.Contains(logText, forbidden) {
			t.Fatalf("logs leaked %q: %s", forbidden, logText)
		}
	}
	// Single use: after removing the binding, the same challenge is expired.
	store.deleteBinding(user.ID, "hongguo")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=second"}, nil)
	rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"654321","challengeId":"`+challenge.ChallengeId+`"}`)
	resp2 := decodeBindingStatusResponse(t, rec2)
	if rec2.Code != http.StatusOK || resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
		t.Fatalf("second verify response = %d %+v", rec2.Code, resp2)
	}
	if _, _, verify := provider.counts(); verify != 1 {
		t.Fatalf("provider verify calls = %d, want 1", verify)
	}
}

func TestHongguoSMSMFAVerifyPendingThenSuccess(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_pending_1")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:                false,
		Status:            "mfaPending",
		Pending:           true,
		ChallengeID:       "challenge_pending_1",
		Mobile:            "138****0000",
		RequiresManualSMS: true,
		Directions:        []hongguo.BridgeSMSMFADirection{{Recipient: "10010", Text: "NEWGUIDE"}},
		Message:           "尚未确认收到验证短信，请确认已向指定号码发送短信后稍后再试",
		ErrorCode:         "mfa_pending",
		Error:             "尚未确认收到上行短信，请稍后重试",
	}, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"challenge_pending_1"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("pending status = %d body=%s", rec.Code, rec.Body.String())
	}
	resp := decodeBindingStatusResponse(t, rec)
	if resp.Status != bindingStatusMFAPending || resp.Pending == nil || !*resp.Pending || resp.Mfa == nil {
		t.Fatalf("pending response = %+v", resp)
	}
	if resp.Mfa.ChallengeId != challenge.ChallengeId || resp.Mfa.Mobile != "138****0000" {
		t.Fatalf("pending mfa = %+v", resp.Mfa)
	}
	if len(resp.Mfa.Directions) != 1 || resp.Mfa.Directions[0].Recipient != "10010" || resp.Mfa.Directions[0].Text != "NEWGUIDE" {
		t.Fatalf("pending directions = %+v", resp.Mfa.Directions)
	}
	if resp.Message == nil || !strings.Contains(*resp.Message, "尚未确认") {
		t.Fatalf("pending message = %v", resp.Message)
	}
	if store.upsertCount() != 0 {
		t.Fatal("pending must not create a binding")
	}
	// Busy retry with no message uses the busy guidance and keeps the challenge.
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:          false,
		Status:      "mfaPending",
		Pending:     true,
		ChallengeID: "challenge_pending_1",
		ErrorCode:   "busy",
	}, nil)
	busyRec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"challenge_pending_1"}`)
	busyResp := decodeBindingStatusResponse(t, busyRec)
	if busyRec.Code != http.StatusOK || busyResp.Status != bindingStatusMFAPending || busyResp.Pending == nil || !*busyResp.Pending {
		t.Fatalf("busy response = %d %+v", busyRec.Code, busyResp)
	}
	if busyResp.Message == nil || !strings.Contains(*busyResp.Message, "稍候") {
		t.Fatalf("busy message = %v", busyResp.Message)
	}
	if len(busyResp.Mfa.Directions) != 1 || busyResp.Mfa.Directions[0].Recipient != "10010" {
		t.Fatalf("busy directions not preserved: %+v", busyResp.Mfa.Directions)
	}
	// Retry can still succeed.
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:       true,
		Cookie:   "sessionid=after-pending",
		Token:    "tok-after-pending",
		UID:      "uid-after-pending",
		UserName: "重试成功",
	}, nil)
	rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"challenge_pending_1"}`)
	resp2 := decodeBindingStatusResponse(t, rec2)
	if rec2.Code != http.StatusOK || resp2.Status != bindingStatusConfirmed || resp2.Binding == nil {
		t.Fatalf("retry response = %d %+v body=%s", rec2.Code, resp2, rec2.Body.String())
	}
	if row, ok := store.binding(user.ID, "hongguo"); !ok || row.PlatformUid != "uid-after-pending" {
		t.Fatalf("stored binding = %+v ok=%v", row, ok)
	}
}

func TestHongguoSMSMFAVerifyPendingDoesNotExtendTTL(t *testing.T) {
	now := time.Unix(2000, 0)
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	s.hongguoSMSMfaNow = func() time.Time { return now }
	challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_ttl_1")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:          false,
		Status:      "mfaPending",
		Pending:     true,
		ChallengeID: "challenge_ttl_1",
		ErrorCode:   "mfa_pending",
		Message:     "请稍后重试",
	}, nil)
	now = now.Add(14 * time.Minute)
	rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
	if resp := decodeBindingStatusResponse(t, rec); rec.Code != http.StatusOK || resp.Status != bindingStatusMFAPending {
		t.Fatalf("pending response = %d %+v", rec.Code, resp)
	}
	now = now.Add(2 * time.Minute)
	rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
	resp2 := decodeBindingStatusResponse(t, rec2)
	if rec2.Code != http.StatusOK || resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
		t.Fatalf("expired response = %d %+v body=%s", rec2.Code, resp2, rec2.Body.String())
	}
	if _, _, verify := provider.counts(); verify != 1 {
		t.Fatalf("provider verify calls = %d, want 1", verify)
	}
}

func TestHongguoSMSMFAVerifyInvalidCodeRetry(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_code_1")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:        false,
		Status:    "error",
		ErrorCode: "mfa_invalid_code",
		Error:     "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
		Message:   "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
	}, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"000000","challengeId":"`+challenge.ChallengeId+`"}`)
	resp := decodeBindingStatusResponse(t, rec)
	if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || !strings.Contains(*resp.Message, "验证码") {
		t.Fatalf("invalid code response = %d %+v body=%s", rec.Code, resp, rec.Body.String())
	}
	if store.upsertCount() != 0 {
		t.Fatal("invalid code must not bind")
	}
	if _, _, verify := provider.counts(); verify != 1 {
		t.Fatalf("verify calls = %d, want 1", verify)
	}
	// Challenge is retained so the original SMS code can be corrected and retried.
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:       true,
		Cookie:   "sessionid=fixed",
		Token:    "token-fixed",
		UID:      "uid-fixed",
		UserName: "修正成功",
	}, nil)
	rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
	resp2 := decodeBindingStatusResponse(t, rec2)
	if rec2.Code != http.StatusOK || resp2.Status != bindingStatusConfirmed || resp2.Binding == nil {
		t.Fatalf("corrected retry response = %d %+v body=%s", rec2.Code, resp2, rec2.Body.String())
	}
}

func TestHongguoSMSMFAVerifyTerminalErrorsClearChallenge(t *testing.T) {
	cases := []struct {
		code    string
		message string
	}{
		{"mfa_expired", "安全验证已过期，请重新发送验证码后重试"},
		{"mfa_account_changed", "验证手机号或登录会话已变更，请重新发送验证码"},
		{"mfa_unsupported", "该账号要求的安全验证方式暂不支持，无法通过短信验证完成绑定"},
		{"mfa_context_missing", "安全验证上下文缺失，请重新发送验证码后重试"},
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			user := hongguoTestUser(uuid.New(), "jwt-token-a")
			store := newFakeHongguoBindingDB()
			provider := &fakeHongguoSMSProvider{}
			s := newHongguoSMSHandlerServer(provider, store, nil)
			challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_terminal_1")
			provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
				OK:        false,
				Status:    "error",
				ErrorCode: tc.code,
				Error:     "upstream detail must not leak",
				Message:   "upstream detail must not leak",
			}, nil)
			rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
				`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
			resp := decodeBindingStatusResponse(t, rec)
			if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || *resp.Message != tc.message {
				t.Fatalf("response = %d %+v body=%s", rec.Code, resp, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "upstream detail") || strings.Contains(rec.Body.String(), "13800000000") {
				t.Fatalf("error response leaked detail: %s", rec.Body.String())
			}
			if store.upsertCount() != 0 {
				t.Fatal("terminal error must not bind")
			}
			// The terminal error clears the challenge; the next attempt is expired without calling the bridge.
			provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=x"}, nil)
			rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
				`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
			resp2 := decodeBindingStatusResponse(t, rec2)
			if rec2.Code != http.StatusOK || resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
				t.Fatalf("post-terminal response = %d %+v", rec2.Code, resp2)
			}
			if _, _, verify := provider.counts(); verify != 1 {
				t.Fatalf("verify calls = %d, want 1", verify)
			}
		})
	}
}

func TestHongguoSMSMFAVerifyOwnershipIsolation(t *testing.T) {
	userA := hongguoTestUser(uuid.New(), "jwt-token-a")
	userB := hongguoTestUser(uuid.New(), "jwt-token-b")

	t.Run("cross user cannot verify or inspect", func(t *testing.T) {
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, userA, "13800000000", "challenge_cross_1")
		recB := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userB, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		respB := decodeBindingStatusResponse(t, recB)
		if recB.Code != http.StatusOK || respB.Status != bindingStatusError || respB.Message == nil || !strings.Contains(*respB.Message, "过期") {
			t.Fatalf("cross-user response = %d %+v", recB.Code, respB)
		}
		if strings.Contains(recB.Body.String(), "10086") || strings.Contains(recB.Body.String(), "SENDVERIFY") {
			t.Fatalf("cross-user response leaked challenge info: %s", recB.Body.String())
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
		// User A's challenge is still usable.
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=a", UID: "uid-a", UserName: "A"}, nil)
		recA := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		respA := decodeBindingStatusResponse(t, recA)
		if recA.Code != http.StatusOK || respA.Status != bindingStatusConfirmed {
			t.Fatalf("owner verify response = %d %+v", recA.Code, respA)
		}
	})

	t.Run("mobile mismatch clears own challenge", func(t *testing.T) {
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, userA, "13800000000", "challenge_mobile_1")
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13900000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		resp := decodeBindingStatusResponse(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || *resp.Message != hongguoSMSMFAAccountChangedMsg {
			t.Fatalf("mobile mismatch response = %d %+v", rec.Code, resp)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=a"}, nil)
		rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		resp2 := decodeBindingStatusResponse(t, rec2)
		if resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
			t.Fatalf("post-mismatch response = %d %+v", rec2.Code, resp2)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
	})

	t.Run("session mismatch clears own challenge", func(t *testing.T) {
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, userA, "13800000000", "challenge_session_1")
		otherSession := hongguoTestUser(userA.ID, "jwt-token-other")
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &otherSession, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		resp := decodeBindingStatusResponse(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || *resp.Message != hongguoSMSMFAAccountChangedMsg {
			t.Fatalf("session mismatch response = %d %+v", rec.Code, resp)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
	})

	t.Run("new login and send-code invalidate old challenges", func(t *testing.T) {
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		old := seedHongguoMFAChallenge(t, s, provider, userA, "13800000000", "challenge_old_1")
		// A new login challenge replaces the old one.
		seedHongguoMFAChallenge(t, s, provider, userA, "13800000000", "challenge_new_2")
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=x"}, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+old.ChallengeId+`"}`)
		resp := decodeBindingStatusResponse(t, rec)
		if resp.Status != bindingStatusError || resp.Message == nil || !strings.Contains(*resp.Message, "过期") {
			t.Fatalf("old challenge response = %+v", resp)
		}
		// Sending a new code clears the new challenge too.
		provider.setSend(&hongguo.BridgeSMSCodeResult{OK: true, HasTicket: true, RetryTime: 60}, nil)
		sendRec := callHongguoHandler(t, s.handleHongguoSmsSendCode, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/send",
			`{"mobile":"13800000000"}`)
		if sendRec.Code != http.StatusOK {
			t.Fatalf("send code status = %d body=%s", sendRec.Code, sendRec.Body.String())
		}
		rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"challenge_new_2"}`)
		resp2 := decodeBindingStatusResponse(t, rec2)
		if resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
			t.Fatalf("challenge after send-code = %+v", resp2)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
	})
}

func TestHongguoSMSMFAVerifyInputAndPreconditions(t *testing.T) {
	t.Run("unauthenticated", func(t *testing.T) {
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, nil, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"challenge_1"}`)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "unauthenticated" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
	})
	t.Run("invalid input", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		bodies := []string{
			`{"mobile":`,
			`{}`,
			`{"mobile":"123","code":"123456","challengeId":"challenge_1"}`,
			`{"mobile":"13800000000","code":"12","challengeId":"challenge_1"}`,
			`{"mobile":"13800000000","code":"1234a6","challengeId":"challenge_1"}`,
			`{"mobile":"13800000000","code":"123456","challengeId":"bad id"}`,
			`{"mobile":"13800000000","code":"123456","challengeId":"` + strings.Repeat("a", 129) + `"}`,
			`{"mobile":"13800000000","code":"123456","challengeId":""}`,
		}
		for _, body := range bodies {
			rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify", body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("body %q status = %d body=%s", body, rec.Code, rec.Body.String())
			}
			if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "invalid_input" {
				t.Fatalf("body %q error code = %q", body, env.Error.Code)
			}
			if strings.Contains(rec.Body.String(), "13800000000") || strings.Contains(rec.Body.String(), "bad id") {
				t.Fatalf("invalid input response echoed input: %s", rec.Body.String())
			}
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
	})
	t.Run("already bound and disabled", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		store.seedBinding(user.ID, "hongguo", "uid-bound", "已有", "sealed")
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"challenge_1"}`)
		if rec.Code != http.StatusConflict {
			t.Fatalf("already bound status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "already_bound" {
			t.Fatalf("already bound code = %q", env.Error.Code)
		}

		disabled := newHongguoSMSHandlerServer(nil, newFakeHongguoBindingDB(), nil)
		rec2 := callHongguoHandler(t, disabled.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"challenge_1"}`)
		if rec2.Code != http.StatusServiceUnavailable {
			t.Fatalf("disabled status = %d body=%s", rec2.Code, rec2.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec2); env.Error.Code != "hongguo_disabled" {
			t.Fatalf("disabled code = %q", env.Error.Code)
		}

		// A provider without MFA capability is treated as disabled.
		noMFA := newHongguoSMSHandlerServer(&stubHongguoProvider{inner: hongguo.NewMockProvider()}, newFakeHongguoBindingDB(), nil)
		rec3 := callHongguoHandler(t, noMFA.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"challenge_1"}`)
		if rec3.Code != http.StatusServiceUnavailable {
			t.Fatalf("no-mfa provider status = %d body=%s", rec3.Code, rec3.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec3); env.Error.Code != "hongguo_disabled" {
			t.Fatalf("no-mfa provider code = %q", env.Error.Code)
		}
		if _, _, verify := provider.counts(); verify != 0 {
			t.Fatalf("provider verify calls = %d, want 0", verify)
		}
	})
	t.Run("upstream failure redacted and challenge retained", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		var logs bytes.Buffer
		s := newHongguoSMSHandlerServer(provider, store, &logs)
		challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_upstream_1")
		secret := "SENSITIVE-UPSTREAM 13800000000 123456 challenge_upstream_1"
		provider.setVerify(nil, fmt.Errorf("%w: %s", hongguo.ErrUpstream, secret))
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_upstream" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if strings.Contains(rec.Body.String(), secret) || strings.Contains(logs.String(), secret) {
			t.Fatalf("upstream failure leaked: body=%s logs=%s", rec.Body.String(), logs.String())
		}
		// Transient upstream failure keeps the challenge retryable.
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=recovered", UID: "uid-r", UserName: "恢复"}, nil)
		rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		if resp2 := decodeBindingStatusResponse(t, rec2); rec2.Code != http.StatusOK || resp2.Status != bindingStatusConfirmed {
			t.Fatalf("retry after upstream failure = %d %+v", rec2.Code, resp2)
		}
	})
	t.Run("provider invalid input and nil result", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_invalid_1")
		provider.setVerify(nil, fmt.Errorf("%w: 13800000000", hongguo.ErrInvalidInput))
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("invalid provider input status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "invalid_input" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if strings.Contains(rec.Body.String(), "13800000000") {
			t.Fatalf("invalid input echoed mobile: %s", rec.Body.String())
		}

		provider.setVerify(nil, nil)
		rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		resp2 := decodeBindingStatusResponse(t, rec2)
		if rec2.Code != http.StatusOK || resp2.Status != bindingStatusError || resp2.Message == nil {
			t.Fatalf("nil result response = %d %+v", rec2.Code, resp2)
		}
		if store.upsertCount() != 0 {
			t.Fatal("nil result must not bind")
		}
	})
}

func TestHongguoSMSMFAVerifyBindingConflictAndEmptySession(t *testing.T) {
	t.Run("binding taken", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		otherUser := uuid.New()
		store := newFakeHongguoBindingDB()
		store.seedBinding(otherUser, "hongguo", "uid-taken", "其他用户", "sealed")
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_conflict_1")
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
			OK:       true,
			Cookie:   "sessionid=conflict",
			UID:      "uid-taken",
			UserName: "冲突",
		}, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		if rec.Code != http.StatusConflict {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_taken" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
		if _, ok := store.binding(user.ID, "hongguo"); ok {
			t.Fatal("conflict must not bind current user")
		}
		// The consumed challenge is gone.
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "sessionid=x"}, nil)
		rec2 := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		if resp2 := decodeBindingStatusResponse(t, rec2); resp2.Status != bindingStatusError || resp2.Message == nil || !strings.Contains(*resp2.Message, "过期") {
			t.Fatalf("challenge after conflict = %+v", resp2)
		}
	})
	t.Run("empty session", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		provider := &fakeHongguoSMSProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_empty_1")
		provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{OK: true, Cookie: "", Token: ""}, nil)
		rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
			`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
		resp := decodeBindingStatusResponse(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil || *resp.Message != hongguoSMSMFAEmptySessionMsg {
			t.Fatalf("empty session response = %d %+v body=%s", rec.Code, resp, rec.Body.String())
		}
		if resp.Binding != nil || store.upsertCount() != 0 {
			t.Fatal("empty session must not bind")
		}
		if strings.Contains(rec.Body.String(), "cookie") || strings.Contains(rec.Body.String(), "token") {
			t.Fatalf("empty session response leaked fields: %s", rec.Body.String())
		}
	})
}

func TestHongguoSMSMFAVerifyMalformedPendingChallenge(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoSMSProvider{}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	challenge := seedHongguoMFAChallenge(t, s, provider, user, "13800000000", "challenge_malformed_1")
	provider.setVerify(&hongguo.BridgeSMSMFAVerifyResult{
		OK:          false,
		Status:      "mfaPending",
		Pending:     true,
		ChallengeID: "different_challenge",
		ErrorCode:   "mfa_pending",
		Message:     "请稍后重试",
	}, nil)
	rec := callHongguoHandler(t, s.handleHongguoSmsMFAVerify, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/verify",
		`{"mobile":"13800000000","code":"123456","challengeId":"`+challenge.ChallengeId+`"}`)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_upstream" {
		t.Fatalf("error code = %q", env.Error.Code)
	}
	if store.upsertCount() != 0 {
		t.Fatal("malformed response must not bind")
	}
}
