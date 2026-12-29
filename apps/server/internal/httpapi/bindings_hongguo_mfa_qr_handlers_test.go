package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/hongguo"
)

const (
	testHandlerQRAttemptA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	testHandlerQRAttemptB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	testHandlerQRImage    = "data:image/png;base64,iVBORw0KGgo="
)

type fakeHongguoMFAQRProvider struct {
	mu sync.Mutex

	startResult *hongguo.BridgeMFAQRStartResult
	startErr    error
	startCalls  int

	pollResult *hongguo.BridgeMFAQRStatusResult
	pollErr    error
	pollFn     func(ctx context.Context, attemptID string) (*hongguo.BridgeMFAQRStatusResult, error)
	pollCalls  int
	lastPollID string
}

var (
	_ hongguo.Provider      = (*fakeHongguoMFAQRProvider)(nil)
	_ hongguo.MFAQRProvider = (*fakeHongguoMFAQRProvider)(nil)
)

func (f *fakeHongguoMFAQRProvider) Search(context.Context, string, int, string) ([]hongguo.Drama, bool, error) {
	return nil, false, errors.New("unused")
}

func (f *fakeHongguoMFAQRProvider) Episodes(context.Context, string, string) (*hongguo.EpisodesResult, error) {
	return nil, errors.New("unused")
}

func (f *fakeHongguoMFAQRProvider) Play(context.Context, string, string, string) (*hongguo.PlayInfo, error) {
	return nil, errors.New("unused")
}

func (f *fakeHongguoMFAQRProvider) setStart(result *hongguo.BridgeMFAQRStartResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.startResult = result
	f.startErr = err
}

func (f *fakeHongguoMFAQRProvider) setPoll(result *hongguo.BridgeMFAQRStatusResult, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pollResult = result
	f.pollErr = err
	f.pollFn = nil
}

func (f *fakeHongguoMFAQRProvider) setPollFn(fn func(ctx context.Context, attemptID string) (*hongguo.BridgeMFAQRStatusResult, error)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pollFn = fn
	f.pollResult = nil
	f.pollErr = nil
}

func (f *fakeHongguoMFAQRProvider) StartHongguoMFAQR(context.Context) (*hongguo.BridgeMFAQRStartResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.startCalls++
	if f.startResult == nil && f.startErr == nil {
		return nil, nil
	}
	if f.startResult == nil {
		return nil, f.startErr
	}
	copied := *f.startResult
	if f.startResult.Error != nil {
		errCopy := *f.startResult.Error
		copied.Error = &errCopy
	}
	return &copied, f.startErr
}

func (f *fakeHongguoMFAQRProvider) PollHongguoMFAQR(ctx context.Context, attemptID string) (*hongguo.BridgeMFAQRStatusResult, error) {
	f.mu.Lock()
	f.pollCalls++
	f.lastPollID = attemptID
	fn := f.pollFn
	result := f.pollResult
	err := f.pollErr
	f.mu.Unlock()
	if fn != nil {
		return fn(ctx, attemptID)
	}
	if result == nil {
		return nil, err
	}
	copied := *result
	if result.Error != nil {
		errCopy := *result.Error
		copied.Error = &errCopy
	}
	return &copied, err
}

func (f *fakeHongguoMFAQRProvider) counts() (start, poll int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.startCalls, f.pollCalls
}

func (f *fakeHongguoMFAQRProvider) lastPoll() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastPollID
}

func callHongguoMFAQRHandler(t *testing.T, handler gin.HandlerFunc, user *authedUser, method, path string, params gin.Params, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	c.Request = req
	c.Params = params
	if user != nil {
		c.Set(ctxUserKey, *user)
	}
	handler(c)
	c.Writer.WriteHeaderNow()
	return rec
}

func startHongguoMFAQRSetup(t *testing.T, attempts string, start *hongguo.BridgeMFAQRStartResult) (*Server, *fakeHongguoMFAQRProvider, *fakeHongguoBindingDB, *bytes.Buffer, authedUser) {
	t.Helper()
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoMFAQRProvider{}
	provider.setStart(start, nil)
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("seed start status = %d body=%s", rec.Code, rec.Body.String())
	}
	var resp api.BindingQrStartResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode start response %q: %v", rec.Body.String(), err)
	}
	if resp.SessionId != attempts {
		t.Fatalf("seed sessionId = %q, want %q", resp.SessionId, attempts)
	}
	return s, provider, store, &logs, user
}

func decodeHongguoMFAQRStatus(t *testing.T, rec *httptest.ResponseRecorder) api.BindingQrStatusResponse {
	t.Helper()
	var resp api.BindingQrStatusResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode status response %q: %v", rec.Body.String(), err)
	}
	return resp
}

func startQRResult(attemptID string, expiresAt float64) *hongguo.BridgeMFAQRStartResult {
	return &hongguo.BridgeMFAQRStartResult{
		OK:           true,
		Status:       "waiting",
		AttemptID:    attemptID,
		ImageDataURL: testHandlerQRImage,
		ExpiresAt:    expiresAt,
		PollAfter:    1.5,
		Message:      "使用红果短剧 App 扫码登录",
	}
}

func TestHongguoSMSMFAQRStartSuccess(t *testing.T) {
	now := time.Unix(1700000000, 500_000_000)
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoMFAQRProvider{}
	provider.setStart(startQRResult(testHandlerQRAttemptA, 1700000060), nil)
	var logs bytes.Buffer
	s := newHongguoSMSHandlerServer(provider, store, &logs)
	s.hongguoMFAQRNow = func() time.Time { return now }

	rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var resp api.BindingQrStartResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.SessionId != testHandlerQRAttemptA || resp.QrUrl != testHandlerQRImage || resp.ExpiresIn != 60 {
		t.Fatalf("start response = %+v", resp)
	}
	if start, _ := provider.counts(); start != 1 {
		t.Fatalf("provider start calls = %d, want 1", start)
	}
	if strings.Contains(rec.Body.String(), "cookie") || strings.Contains(rec.Body.String(), "token") {
		t.Fatalf("start response leaked fields: %s", rec.Body.String())
	}
	if logs.String() != "" && (strings.Contains(logs.String(), testHandlerQRAttemptA) ||
		strings.Contains(logs.String(), "iVBORw0KGgo") ||
		strings.Contains(logs.String(), "cookie") || strings.Contains(logs.String(), "token")) {
		t.Fatalf("start logs leaked sensitive data: %s", logs.String())
	}
	if strings.Contains(rec.Body.String(), "1700000060") && resp.ExpiresIn != 60 {
		t.Fatalf("unexpected expiry")
	}
	// Ownership was recorded for the current user/session.
	s.hongguoMFAQRMu.Lock()
	entry := s.hongguoMFAQRAttempts[testHandlerQRAttemptA]
	s.hongguoMFAQRMu.Unlock()
	if entry == nil || entry.userID != user.ID || !entry.expiresAt.Equal(now.Add(hongguoMFAQRTTL)) {
		t.Fatalf("ownership entry = %+v", entry)
	}
}

func TestHongguoSMSMFAQRStartExpiresInClamping(t *testing.T) {
	now := time.Unix(1700000000, 500_000_000)
	cases := []struct {
		expiresAt float64
		want      int
	}{
		{0, 60},
		{1699999990, 1},
		{1700000120, 120},
		{1700000999, 600},
		{1700000060, 60}, // ceil(59.5)
	}
	for _, tc := range cases {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		provider := &fakeHongguoMFAQRProvider{}
		provider.setStart(startQRResult(testHandlerQRAttemptA, tc.expiresAt), nil)
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		s.hongguoMFAQRNow = func() time.Time { return now }
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("expiresAt %v status = %d body=%s", tc.expiresAt, rec.Code, rec.Body.String())
		}
		var resp api.BindingQrStartResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if resp.ExpiresIn != tc.want {
			t.Fatalf("expiresAt %v expiresIn = %d, want %d", tc.expiresAt, resp.ExpiresIn, tc.want)
		}
	}
}

func TestHongguoSMSMFAQRStartErrors(t *testing.T) {
	t.Run("unauthenticated", func(t *testing.T) {
		provider := &fakeHongguoMFAQRProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, nil, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "unauthenticated" {
			t.Fatalf("error code = %q", env.Error.Code)
		}
	})
	t.Run("already bound and disabled", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		store := newFakeHongguoBindingDB()
		store.seedBinding(user.ID, "hongguo", "uid-bound", "已有", "sealed")
		provider := &fakeHongguoMFAQRProvider{}
		s := newHongguoSMSHandlerServer(provider, store, nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
		if rec.Code != http.StatusConflict {
			t.Fatalf("already bound status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "already_bound" {
			t.Fatalf("already bound code = %q", env.Error.Code)
		}
		if start, _ := provider.counts(); start != 0 {
			t.Fatalf("provider start calls = %d, want 0", start)
		}

		for _, disabledProvider := range []hongguo.Provider{
			nil,
			hongguo.NewMockProvider(),
			&stubHongguoProvider{inner: hongguo.NewMockProvider()},
		} {
			disabled := newHongguoSMSHandlerServer(disabledProvider, newFakeHongguoBindingDB(), nil)
			rec2 := callHongguoMFAQRHandler(t, disabled.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
			if rec2.Code != http.StatusServiceUnavailable {
				t.Fatalf("disabled status = %d body=%s", rec2.Code, rec2.Body.String())
			}
			if env := decodeHongguoErrorEnvelope(t, rec2); env.Error.Code != "hongguo_disabled" {
				t.Fatalf("disabled code = %q", env.Error.Code)
			}
		}
	})
	t.Run("provider errors and business failures", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		secret := "SENSITIVE-UPSTREAM-13800000000-TOKEN"
		cases := []struct {
			name       string
			result     *hongguo.BridgeMFAQRStartResult
			err        error
			wantStatus int
			wantCode   string
		}{
			{"upstream error", nil, fmt.Errorf("%w: %s", hongguo.ErrUpstream, secret), http.StatusBadGateway, "binding_upstream"},
			{"disabled error", nil, fmt.Errorf("%w: %s", hongguo.ErrDisabled, secret), http.StatusServiceUnavailable, "hongguo_disabled"},
			{"invalid input", nil, fmt.Errorf("%w: %s", hongguo.ErrInvalidInput, secret), http.StatusBadRequest, "invalid_input"},
			{"nil result", nil, nil, http.StatusBadGateway, "binding_upstream"},
			{"business failed", &hongguo.BridgeMFAQRStartResult{
				OK: false, Status: "failed",
				Error:   &hongguo.BridgeMFAQRError{Code: "QR_NETWORK", Message: secret},
				Message: secret,
			}, nil, http.StatusBadGateway, "binding_upstream"},
			{"invalid attempt id", &hongguo.BridgeMFAQRStartResult{
				OK: true, Status: "waiting", AttemptID: "bad", ImageDataURL: testHandlerQRImage,
			}, nil, http.StatusBadGateway, "binding_upstream"},
			{"invalid image", &hongguo.BridgeMFAQRStartResult{
				OK: true, Status: "waiting", AttemptID: testHandlerQRAttemptA, ImageDataURL: "https://evil.example/qr.png",
			}, nil, http.StatusBadGateway, "binding_upstream"},
		}
		for _, tc := range cases {
			provider := &fakeHongguoMFAQRProvider{}
			provider.setStart(tc.result, tc.err)
			var logs bytes.Buffer
			s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), &logs)
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
			if rec.Code != tc.wantStatus {
				t.Fatalf("%s status = %d body=%s", tc.name, rec.Code, rec.Body.String())
			}
			if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != tc.wantCode {
				t.Fatalf("%s code = %q", tc.name, env.Error.Code)
			}
			if strings.Contains(rec.Body.String(), secret) || strings.Contains(logs.String(), secret) ||
				strings.Contains(rec.Body.String(), "13800000000") || strings.Contains(logs.String(), "13800000000") {
				t.Fatalf("%s leaked secret: body=%s logs=%s", tc.name, rec.Body.String(), logs.String())
			}
			if strings.Contains(rec.Body.String(), "https://evil.example") {
				t.Fatalf("%s leaked URL: %s", tc.name, rec.Body.String())
			}
		}
	})
}

func TestHongguoSMSMFAQRStartClearsOldOwnership(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	provider := &fakeHongguoMFAQRProvider{}
	s := newHongguoSMSHandlerServer(provider, store, nil)

	provider.setStart(startQRResult(testHandlerQRAttemptA, 0), nil)
	rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("start A status = %d body=%s", rec.Code, rec.Body.String())
	}
	provider.setStart(startQRResult(testHandlerQRAttemptB, 0), nil)
	rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("start B status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
		gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
	resp := decodeHongguoMFAQRStatus(t, rec)
	if rec.Code != http.StatusOK || resp.Status != bindingStatusExpired || resp.Message == nil ||
		*resp.Message != hongguoMFAQRExpiredMessage {
		t.Fatalf("old attempt poll = %d %+v", rec.Code, resp)
	}
	if _, poll := provider.counts(); poll != 0 {
		t.Fatalf("provider poll calls after start B = %d, want 0", poll)
	}

	// A failed new start still invalidates the previous ownership.
	provider.setStart(nil, fmt.Errorf("%w: boom", hongguo.ErrUpstream))
	rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("failing start status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptB,
		gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptB}}, "")
	resp = decodeHongguoMFAQRStatus(t, rec)
	if rec.Code != http.StatusOK || resp.Status != bindingStatusExpired {
		t.Fatalf("attempt B after failed start = %d %+v", rec.Code, resp)
	}
	if _, poll := provider.counts(); poll != 0 {
		t.Fatalf("provider poll calls after failed start = %d, want 0", poll)
	}
}

func TestHongguoSMSMFAQRPollStates(t *testing.T) {
	t.Run("waiting scanned verify", func(t *testing.T) {
		s, provider, _, _, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
		cases := []struct {
			resultStatus string
			wantStatus   api.BindingQrStatusResponseStatus
			message      string
			wantMessage  string
		}{
			{"waiting", bindingStatusWaiting, "使用红果短剧 App 扫码登录", "使用红果短剧 App 扫码登录"},
			{"scanned", bindingStatusScanned, "已扫码，请在红果短剧 App 中确认登录", "已扫码，请在红果短剧 App 中确认登录"},
			{"verifying", bindingStatusVerify, "手机已确认，正在连接账号", "手机已确认，正在连接账号"},
		}
		for _, tc := range cases {
			provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
				OK: true, Status: tc.resultStatus, AttemptID: testHandlerQRAttemptA,
				Message: tc.message, ExpiresAt: 1700000060, PollAfter: 1.5,
			}, nil)
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
				gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
			resp := decodeHongguoMFAQRStatus(t, rec)
			if rec.Code != http.StatusOK || resp.Status != tc.wantStatus || resp.Message == nil ||
				*resp.Message != tc.wantMessage {
				t.Fatalf("state %s response = %d %+v", tc.resultStatus, rec.Code, resp)
			}
			if resp.Binding != nil {
				t.Fatalf("state %s returned binding", tc.resultStatus)
			}
		}
		if _, poll := provider.counts(); poll != 3 || provider.lastPoll() != testHandlerQRAttemptA {
			t.Fatalf("poll counts = %d last=%q", poll, provider.lastPoll())
		}
	})

	t.Run("confirmed binds encrypted session once", func(t *testing.T) {
		s, provider, store, logs, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
		cookieValue := "sessionid=secret-cookie; sid_tt=secret-sid"
		tokenValue := "secret-token-value"
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "confirmed", AttemptID: testHandlerQRAttemptA,
			Cookie: cookieValue, Token: tokenValue, UID: "uid-confirmed", UserName: "红果用户",
			Avatar:  "http://img.example/qr.jpg",
			Message: "扫码登录成功，已连接手机历史与收藏",
		}, nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		resp := decodeHongguoMFAQRStatus(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusConfirmed || resp.Binding == nil {
			t.Fatalf("confirmed response = %d %+v body=%s", rec.Code, resp, rec.Body.String())
		}
		if resp.Binding.Platform != api.Hongguo || resp.Binding.DisplayName != "红果用户" {
			t.Fatalf("binding = %+v", resp.Binding)
		}
		if resp.Binding.AvatarUrl == nil || *resp.Binding.AvatarUrl != "https://img.example/qr.jpg" {
			t.Fatalf("binding avatarUrl = %v", resp.Binding.AvatarUrl)
		}
		row, ok := store.binding(user.ID, "hongguo")
		if !ok || row.PlatformUid != "uid-confirmed" || row.DisplayName != "红果用户" {
			t.Fatalf("stored binding = %+v ok=%v", row, ok)
		}
		if row.AvatarUrl == nil || *row.AvatarUrl != "https://img.example/qr.jpg" {
			t.Fatalf("stored avatarUrl = %v", row.AvatarUrl)
		}
		raw, err := s.bindingBox.Open(row.Credential)
		if err != nil {
			t.Fatalf("open credential: %v", err)
		}
		gotCookie, gotToken := hongguo.ParseCredential(string(raw))
		if gotCookie != cookieValue || gotToken != tokenValue {
			t.Fatalf("stored credential mismatch cookie=%q token=%q", gotCookie, gotToken)
		}
		body := rec.Body.String()
		if strings.Contains(body, cookieValue) || strings.Contains(body, tokenValue) ||
			strings.Contains(body, "secret-cookie") || strings.Contains(body, "secret-token") {
			t.Fatalf("confirmed response leaked credential: %s", body)
		}
		if strings.Contains(logs.String(), cookieValue) || strings.Contains(logs.String(), tokenValue) ||
			strings.Contains(logs.String(), testHandlerQRAttemptA) ||
			strings.Contains(logs.String(), "secret-cookie") || strings.Contains(logs.String(), "secret-token") {
			t.Fatalf("logs leaked credential/attempt: %s", logs.String())
		}
		// The attempt is single-use: a repeated poll returns expired without
		// calling the bridge again.
		rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		resp2 := decodeHongguoMFAQRStatus(t, rec2)
		if rec2.Code != http.StatusOK || resp2.Status != bindingStatusExpired || resp2.Binding != nil {
			t.Fatalf("repeated poll = %d %+v", rec2.Code, resp2)
		}
		if _, poll := provider.counts(); poll != 1 {
			t.Fatalf("provider poll calls = %d, want 1", poll)
		}
	})

	t.Run("confirmed binding conflict", func(t *testing.T) {
		s, provider, store, _, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
		store.seedBinding(uuid.New(), "hongguo", "uid-taken", "其他用户", "sealed")
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "confirmed", AttemptID: testHandlerQRAttemptA,
			Cookie: "sessionid=conflict", Token: "token-conflict", UID: "uid-taken", UserName: "冲突",
		}, nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec.Code != http.StatusConflict {
			t.Fatalf("conflict status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_taken" {
			t.Fatalf("conflict code = %q", env.Error.Code)
		}
		if _, ok := store.binding(user.ID, "hongguo"); ok {
			t.Fatal("conflict must not bind current user")
		}
		if strings.Contains(rec.Body.String(), "sessionid=conflict") || strings.Contains(rec.Body.String(), "token-conflict") {
			t.Fatalf("conflict response leaked credential: %s", rec.Body.String())
		}
		rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if resp2 := decodeHongguoMFAQRStatus(t, rec2); resp2.Status != bindingStatusExpired {
			t.Fatalf("poll after conflict = %+v", resp2)
		}
		if _, poll := provider.counts(); poll != 1 {
			t.Fatalf("provider poll calls = %d, want 1", poll)
		}
	})

	t.Run("confirmed empty session", func(t *testing.T) {
		s, provider, store, _, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "confirmed", AttemptID: testHandlerQRAttemptA,
			Cookie: "  ", Token: "",
		}, nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		resp := decodeHongguoMFAQRStatus(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusError || resp.Message == nil ||
			*resp.Message != hongguoMFAQREmptySessionMessage || resp.Binding != nil {
			t.Fatalf("empty session response = %d %+v", rec.Code, resp)
		}
		if store.upsertCount() != 0 {
			t.Fatal("empty session must not bind")
		}
		rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if resp2 := decodeHongguoMFAQRStatus(t, rec2); resp2.Status != bindingStatusExpired {
			t.Fatalf("poll after empty session = %+v", resp2)
		}
		if _, poll := provider.counts(); poll != 1 {
			t.Fatalf("provider poll calls = %d, want 1", poll)
		}
	})

	t.Run("expired cancelled failed", func(t *testing.T) {
		cases := []struct {
			status      string
			wantStatus  api.BindingQrStatusResponseStatus
			message     string
			wantMessage string
		}{
			{"expired", bindingStatusExpired, "二维码已失效，请刷新二维码", "二维码已失效，请刷新二维码"},
			{"cancelled", bindingStatusError, "已取消扫码登录，请刷新二维码重试", "已取消扫码登录，请刷新二维码重试"},
			{"failed", bindingStatusError, "扫码登录暂时无法完成，请刷新二维码重试", "扫码登录暂时无法完成，请刷新二维码重试"},
		}
		for _, tc := range cases {
			s, provider, store, _, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
			provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
				OK: false, Status: tc.status, AttemptID: testHandlerQRAttemptA,
				Message: tc.message,
				Error:   &hongguo.BridgeMFAQRError{Code: "QR_EXPIRED", Message: tc.message},
			}, nil)
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
				gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
			resp := decodeHongguoMFAQRStatus(t, rec)
			if rec.Code != http.StatusOK || resp.Status != tc.wantStatus || resp.Message == nil ||
				*resp.Message != tc.wantMessage {
				t.Fatalf("state %s response = %d %+v", tc.status, rec.Code, resp)
			}
			if store.upsertCount() != 0 {
				t.Fatalf("state %s must not bind", tc.status)
			}
			rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
				gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
			if resp2 := decodeHongguoMFAQRStatus(t, rec2); resp2.Status != bindingStatusExpired {
				t.Fatalf("poll after %s = %+v", tc.status, resp2)
			}
			if _, poll := provider.counts(); poll != 1 {
				t.Fatalf("state %s provider poll calls = %d, want 1", tc.status, poll)
			}
		}
	})
}

func TestHongguoSMSMFAQRPollPermissionsAndIsolation(t *testing.T) {
	t.Run("unauthenticated and invalid session id", func(t *testing.T) {
		provider := &fakeHongguoMFAQRProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, nil, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("unauthenticated status = %d body=%s", rec.Code, rec.Body.String())
		}
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		badIDs := []string{
			"",
			"abc",
			strings.Repeat("a", 33),
			"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
			"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
			"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!",
		}
		for _, id := range badIDs {
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+id,
				gin.Params{{Key: "sessionId", Value: id}}, "")
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("invalid id %q status = %d body=%s", id, rec.Code, rec.Body.String())
			}
			if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "invalid_input" {
				t.Fatalf("invalid id %q code = %q", id, env.Error.Code)
			}
			if id != "" && strings.Contains(rec.Body.String(), id) {
				t.Fatalf("invalid id %q echoed: %s", id, rec.Body.String())
			}
		}
		if _, poll := provider.counts(); poll != 0 {
			t.Fatalf("provider poll calls = %d, want 0", poll)
		}
	})

	t.Run("disabled and missing ownership", func(t *testing.T) {
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		disabled := newHongguoSMSHandlerServer(hongguo.NewMockProvider(), newFakeHongguoBindingDB(), nil)
		rec := callHongguoMFAQRHandler(t, disabled.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("disabled status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "hongguo_disabled" {
			t.Fatalf("disabled code = %q", env.Error.Code)
		}

		provider := &fakeHongguoMFAQRProvider{}
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		resp := decodeHongguoMFAQRStatus(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusExpired || resp.Message == nil ||
			*resp.Message != hongguoMFAQRExpiredMessage {
			t.Fatalf("missing ownership response = %d %+v", rec.Code, resp)
		}
		if _, poll := provider.counts(); poll != 0 {
			t.Fatalf("provider poll calls = %d, want 0", poll)
		}
	})

	t.Run("cross user and session isolation", func(t *testing.T) {
		userA := hongguoTestUser(uuid.New(), "jwt-token-a")
		userB := hongguoTestUser(uuid.New(), "jwt-token-b")
		userAOtherSession := hongguoTestUser(userA.ID, "jwt-token-a2")
		provider := &fakeHongguoMFAQRProvider{}
		provider.setStart(startQRResult(testHandlerQRAttemptA, 0), nil)
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &userA, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("start status = %d body=%s", rec.Code, rec.Body.String())
		}
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "waiting", AttemptID: testHandlerQRAttemptA,
			Message: "使用红果短剧 App 扫码登录",
		}, nil)

		// Another user's poll gets the same expired answer and never calls the bridge.
		recB := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &userB, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		respB := decodeHongguoMFAQRStatus(t, recB)
		if recB.Code != http.StatusOK || respB.Status != bindingStatusExpired || respB.Message == nil ||
			*respB.Message != hongguoMFAQRExpiredMessage {
			t.Fatalf("foreign poll = %d %+v", recB.Code, respB)
		}
		if _, poll := provider.counts(); poll != 0 {
			t.Fatalf("foreign poll called provider: %d", poll)
		}

		// Same user with a different login session token is also rejected.
		recS := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &userAOtherSession, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if respS := decodeHongguoMFAQRStatus(t, recS); respS.Status != bindingStatusExpired {
			t.Fatalf("other session poll = %+v", respS)
		}
		if _, poll := provider.counts(); poll != 0 {
			t.Fatalf("other session poll called provider: %d", poll)
		}

		// A still works after foreign probes.
		recA := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &userA, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		respA := decodeHongguoMFAQRStatus(t, recA)
		if recA.Code != http.StatusOK || respA.Status != bindingStatusWaiting {
			t.Fatalf("owner poll = %d %+v", recA.Code, respA)
		}
	})

	t.Run("ownership ttl expiry", func(t *testing.T) {
		now := time.Unix(1700000000, 0)
		user := hongguoTestUser(uuid.New(), "jwt-token-a")
		provider := &fakeHongguoMFAQRProvider{}
		provider.setStart(startQRResult(testHandlerQRAttemptA, 0), nil)
		s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)
		s.hongguoMFAQRNow = func() time.Time { return now }
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("start status = %d body=%s", rec.Code, rec.Body.String())
		}
		s.hongguoMFAQRNow = func() time.Time { return now.Add(hongguoMFAQRTTL) }
		rec = callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		resp := decodeHongguoMFAQRStatus(t, rec)
		if rec.Code != http.StatusOK || resp.Status != bindingStatusExpired || resp.Message == nil ||
			*resp.Message != hongguoMFAQRExpiredMessage {
			t.Fatalf("expired ownership = %d %+v", rec.Code, resp)
		}
		if _, poll := provider.counts(); poll != 0 {
			t.Fatalf("expired ownership called provider: %d", poll)
		}
		s.hongguoMFAQRMu.Lock()
		remaining := len(s.hongguoMFAQRAttempts)
		s.hongguoMFAQRMu.Unlock()
		if remaining != 0 {
			t.Fatalf("expected cleaned attempt map, got %d", remaining)
		}
	})
}

func TestHongguoSMSMFAQRPollProviderErrorsRetainOwnership(t *testing.T) {
	secret := "SENSITIVE-UPSTREAM-COOKIE-TOKEN"
	cases := []struct {
		name       string
		err        error
		wantStatus int
		wantCode   string
	}{
		{"upstream error", fmt.Errorf("%w: %s", hongguo.ErrUpstream, secret), http.StatusBadGateway, "binding_upstream"},
		{"disabled error", fmt.Errorf("%w: %s", hongguo.ErrDisabled, secret), http.StatusServiceUnavailable, "hongguo_disabled"},
		{"invalid input", fmt.Errorf("%w: %s", hongguo.ErrInvalidInput, secret), http.StatusBadRequest, "invalid_input"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, provider, _, logs, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
			provider.setPoll(nil, tc.err)
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
				gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
			}
			if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != tc.wantCode {
				t.Fatalf("code = %q", env.Error.Code)
			}
			if strings.Contains(rec.Body.String(), secret) || strings.Contains(logs.String(), secret) {
				t.Fatalf("leaked secret: body=%s logs=%s", rec.Body.String(), logs.String())
			}
			// Ownership is retained so a transient failure can be retried.
			provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
				OK: true, Status: "waiting", AttemptID: testHandlerQRAttemptA,
				Message: "使用红果短剧 App 扫码登录",
			}, nil)
			rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
				gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
			if resp2 := decodeHongguoMFAQRStatus(t, rec2); rec2.Code != http.StatusOK || resp2.Status != bindingStatusWaiting {
				t.Fatalf("retry response = %d %+v", rec2.Code, resp2)
			}
		})
	}

	t.Run("malformed provider result", func(t *testing.T) {
		s, provider, _, logs, user := startHongguoMFAQRSetup(t, testHandlerQRAttemptA, startQRResult(testHandlerQRAttemptA, 0))
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "weird", AttemptID: testHandlerQRAttemptA,
		}, nil)
		rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("unknown status = %d body=%s", rec.Code, rec.Body.String())
		}
		if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "binding_upstream" {
			t.Fatalf("unknown status code = %q", env.Error.Code)
		}
		if strings.Contains(logs.String(), testHandlerQRAttemptA) {
			t.Fatalf("logs leaked attempt id: %s", logs.String())
		}
		provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
			OK: true, Status: "waiting", AttemptID: testHandlerQRAttemptB,
		}, nil)
		rec2 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec2.Code != http.StatusBadGateway {
			t.Fatalf("mismatched attempt = %d body=%s", rec2.Code, rec2.Body.String())
		}
		provider.setPoll(nil, nil)
		rec3 := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
			"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
			gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
		if rec3.Code != http.StatusBadGateway {
			t.Fatalf("nil result = %d body=%s", rec3.Code, rec3.Body.String())
		}
	})
}

func TestHongguoSMSMFAQRStartRejectsInvalidRequestBodies(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	provider := &fakeHongguoMFAQRProvider{}
	provider.setStart(&hongguo.BridgeMFAQRStartResult{
		OK:           true,
		Status:       "waiting",
		AttemptID:    testHandlerQRAttemptA,
		ImageDataURL: testHandlerQRImage,
		ExpiresAt:    1700000060,
	}, nil)
	s := newHongguoSMSHandlerServer(provider, newFakeHongguoBindingDB(), nil)

	// Spec 5.7.1: only no body or an empty JSON object is accepted. Malformed
	// JSON, non-object JSON, or browser-supplied fields must be rejected with
	// 400 before anything reaches the bridge.
	badBodies := []struct {
		name string
		body string
	}{
		{"malformed json", "{not json"},
		{"non-object json", "[]"},
		{"browser supplied mobile", `{"mobile":"13800000000"}`},
		{"bridge parameter", `{"attemptId":"` + testHandlerQRAttemptA + `"}`},
	}
	for _, tc := range badBodies {
		t.Run(tc.name, func(t *testing.T) {
			before, _ := provider.counts()
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
			}
			env := decodeHongguoErrorEnvelope(t, rec)
			if env.Error.Code != "invalid_input" && env.Error.Code != "invalid_request" {
				t.Fatalf("error code = %q", env.Error.Code)
			}
			after, _ := provider.counts()
			if after != before {
				t.Fatalf("provider start calls = %d, want %d", after, before)
			}
		})
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"empty body", ""},
		{"empty object", "{}"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRStart, &user, http.MethodPost,
				"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr", nil, tc.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestHongguoSMSMFAQRPollAlreadyBoundReturnsConflict(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	store := newFakeHongguoBindingDB()
	store.seedBinding(user.ID, "hongguo", "uid-existing", "已有绑定", "sealed")
	provider := &fakeHongguoMFAQRProvider{}
	s := newHongguoSMSHandlerServer(provider, store, nil)
	now := time.Unix(1700000000, 0)
	s.hongguoMFAQRNow = func() time.Time { return now }
	s.storeHongguoMFAQRAttempt(user, testHandlerQRAttemptA, now)
	provider.setPoll(&hongguo.BridgeMFAQRStatusResult{
		OK: true, Status: "waiting", AttemptID: testHandlerQRAttemptA,
		Message: "使用红果短剧 App 扫码登录",
	}, nil)

	rec := callHongguoMFAQRHandler(t, s.handleHongguoSmsMFAQRPoll, &user, http.MethodGet,
		"/api/v1/auth/me/bindings/hongguo/sms/mfa/qr/"+testHandlerQRAttemptA,
		gin.Params{{Key: "sessionId", Value: testHandlerQRAttemptA}}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "already_bound" {
		t.Fatalf("error code = %q", env.Error.Code)
	}
	if _, poll := provider.counts(); poll != 0 {
		t.Fatalf("already-bound poll called provider: %d", poll)
	}
}

func TestHongguoRemovedQREndpointStillRejects(t *testing.T) {
	user := hongguoTestUser(uuid.New(), "jwt-token-a")
	s := newHongguoSMSHandlerServer(nil, newFakeHongguoBindingDB(), nil)
	rec := callHongguoMFAQRHandler(t, s.handleStartBindingQR, &user, http.MethodPost,
		"/api/v1/auth/me/bindings/hongguo/qr", nil, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if env := decodeHongguoErrorEnvelope(t, rec); env.Error.Code != "invalid_platform" {
		t.Fatalf("code = %q", env.Error.Code)
	}
	rec2 := callHongguoMFAQRHandler(t, s.handlePollBindingQR, &user, http.MethodGet,
		"/api/v1/auth/me/bindings/hongguo/qr/"+uuid.NewString(),
		gin.Params{{Key: "platform", Value: "hongguo"}, {Key: "sessionId", Value: uuid.NewString()}}, "")
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("poll status = %d body=%s", rec2.Code, rec2.Body.String())
	}
	if env := decodeHongguoErrorEnvelope(t, rec2); env.Error.Code != "invalid_platform" {
		t.Fatalf("poll code = %q", env.Error.Code)
	}
}
