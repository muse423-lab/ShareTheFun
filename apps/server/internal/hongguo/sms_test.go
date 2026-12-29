package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

var (
	_ SMSMFAProvider = (*WebProvider)(nil)
	_ SMSMFABridge   = (*BridgeClient)(nil)
)

func newSMSBridgeServer(t *testing.T, handler http.HandlerFunc) (*BridgeClient, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	bridge := NewAppBridge(AppBridgeOptions{
		ExternalURL:   srv.URL,
		ExternalToken: "bridge-token",
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if bridge == nil {
		t.Fatal("external bridge should be configured")
	}
	t.Cleanup(func() { _ = bridge.Close() })
	return bridge, srv
}

func decodeJSONBody(t *testing.T, r *http.Request) map[string]any {
	t.Helper()
	defer r.Body.Close()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatalf("read request body: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode request body %q: %v", string(body), err)
	}
	return decoded
}

func TestBridgeClientSMSLoginMFAChallenge(t *testing.T) {
	var gotMethod, gotPath, gotAuth, gotContentType string
	var gotBody map[string]any
	bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotContentType = r.Header.Get("Content-Type")
		gotBody = decodeJSONBody(t, r)
		_, _ = w.Write([]byte(`{
			"ok": false,
			"status": "mfaRequired",
			"mfaRequired": true,
			"errorCode": "mfa_required",
			"challengeId": "challenge_alpha_123",
			"mobile": "138****0000",
			"requiresManualSms": true,
			"directions": [{"recipient": "+8610086", "text": "  HF\n123  "}],
			"message": "使用登录手机号的系统短信应用发送以下文字，然后在当前页面完成验证。无需安装红果手机应用。"
		}`))
	})
	res, err := bridge.SMSLogin(context.Background(), " 13800000000 ", " 123456 ")
	if err != nil {
		t.Fatalf("SMSLogin: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/account/login" || gotAuth != "Bearer bridge-token" || gotContentType != "application/json" {
		t.Fatalf("request method=%q path=%q auth=%q content-type=%q", gotMethod, gotPath, gotAuth, gotContentType)
	}
	if gotBody["mobile"] != "13800000000" || gotBody["code"] != "123456" || len(gotBody) != 2 {
		t.Fatalf("request body = %#v", gotBody)
	}
	if res.OK || res.Status != "mfaRequired" || !res.MFARequired {
		t.Fatalf("result = %+v", res)
	}
	if res.ChallengeID != "challenge_alpha_123" || res.Mobile != "138****0000" || !res.RequiresManualSMS {
		t.Fatalf("challenge fields = %+v", res)
	}
	if len(res.Directions) != 1 || res.Directions[0].Recipient != "+8610086" || res.Directions[0].Text != "HF123" {
		t.Fatalf("directions = %+v", res.Directions)
	}
	if res.Message == "" || res.Cookie != "" || res.Token != "" {
		t.Fatalf("message/cookie/token = %q %q %q", res.Message, res.Cookie, res.Token)
	}
}

func TestBridgeClientSMSLoginRejectsMalformedMFA(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{"invalid challenge id", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"bad id!","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"HF"}],"message":"指引"}`},
		{"challenge id too long", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"` + strings.Repeat("a", 129) + `","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"HF"}],"message":"指引"}`},
		{"missing mobile", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"","requiresManualSms":true,"directions":[{"recipient":"10086","text":"HF"}],"message":"指引"}`},
		{"too many directions", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"1"},{"recipient":"10086","text":"2"},{"recipient":"10086","text":"3"},{"recipient":"10086","text":"4"},{"recipient":"10086","text":"5"},{"recipient":"10086","text":"6"}],"message":"指引"}`},
		{"invalid direction recipient", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"abc","text":"HF"}],"message":"指引"}`},
		{"empty direction text", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"   "}],"message":"指引"}`},
		{"missing directions", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[],"message":"指引"}`},
		{"missing message", `{"ok":false,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"HF"}]}`},
		{"unknown status", `{"ok":false,"status":"weird","challengeId":"challenge_1","message":"指引"}`},
		{"mfa and ok", `{"ok":true,"status":"mfaRequired","mfaRequired":true,"challengeId":"challenge_1","mobile":"138****0000","requiresManualSms":true,"directions":[{"recipient":"10086","text":"HF"}],"message":"指引"}`},
		{"success cookie too large", `{"ok":true,"cookie":"` + strings.Repeat("a", 16385) + `","token":""}`},
		{"success token too large", `{"ok":true,"cookie":"","token":"` + strings.Repeat("b", 8193) + `"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(tc.body))
			})
			res, err := bridge.SMSLogin(context.Background(), "13800000000", "123456")
			if err == nil {
				t.Fatalf("expected error, got %+v", res)
			}
			if !errors.Is(err, ErrUpstream) {
				t.Fatalf("error = %v, want ErrUpstream", err)
			}
		})
	}
}

func TestBridgeClientSMSLoginNonMFARegression(t *testing.T) {
	bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true,"cookie":"sessionid=abc","token":"tok","uid":"uid-1","userName":"用户","diagHeaders":["x-tt-token"],"diagKeys":["data.token[3]"],"tokenPath":"data.token"}`))
	})
	res, err := bridge.SMSLogin(context.Background(), "13800000000", "123456")
	if err != nil {
		t.Fatalf("SMSLogin: %v", err)
	}
	if !res.OK || res.Cookie != "sessionid=abc" || res.Token != "tok" || res.UID != "uid-1" || res.UserName != "用户" || res.MFARequired {
		t.Fatalf("result = %+v", res)
	}

	failBridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":false,"error":"验证码不正确","errorCode":"1203"}`))
	})
	failRes, err := failBridge.SMSLogin(context.Background(), "13800000000", "000000")
	if err != nil {
		t.Fatalf("SMSLogin failure: %v", err)
	}
	if failRes.OK || failRes.Error != "验证码不正确" || failRes.ErrorCode != "1203" || failRes.Status != "" {
		t.Fatalf("failure result = %+v", failRes)
	}
}

func TestBridgeClientSMSLoginUpstreamErrorRedacted(t *testing.T) {
	secret := "SENSITIVE-UPSTREAM-BODY-13800000000"
	bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":{"code":"upstream","message":"` + secret + `"}}`))
	})
	_, err := bridge.SMSLogin(context.Background(), "13800000000", "123456")
	if err == nil || !errors.Is(err, ErrUpstream) {
		t.Fatalf("err = %v, want ErrUpstream", err)
	}
	if strings.Contains(err.Error(), secret) {
		t.Fatalf("error leaked upstream body: %v", err)
	}
}

func TestBridgeClientSMSMFAVerifySuccess(t *testing.T) {
	var gotMethod, gotPath, gotAuth, gotContentType string
	var gotBody map[string]any
	bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotContentType = r.Header.Get("Content-Type")
		gotBody = decodeJSONBody(t, r)
		_, _ = w.Write([]byte(`{
			"ok": true,
			"cookie": "sessionid=new; sessionid_ss=newss",
			"token": "token-new",
			"uid": "uid-new",
			"userName": "红果用户",
			"diagHeaders": ["x-tt-token"],
			"diagKeys": ["data.token[4]"],
			"tokenPath": "data.token"
		}`))
	})
	res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_alpha_123")
	if err != nil {
		t.Fatalf("SMSMFAVerify: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/account/mfa/verify" || gotAuth != "Bearer bridge-token" || gotContentType != "application/json" {
		t.Fatalf("request method=%q path=%q auth=%q content-type=%q", gotMethod, gotPath, gotAuth, gotContentType)
	}
	if len(gotBody) != 3 ||
		gotBody["mobile"] != "13800000000" ||
		gotBody["code"] != "123456" ||
		gotBody["challengeId"] != "challenge_alpha_123" {
		t.Fatalf("request body = %#v", gotBody)
	}
	if !res.OK || res.Cookie != "sessionid=new; sessionid_ss=newss" || res.Token != "token-new" ||
		res.UID != "uid-new" || res.UserName != "红果用户" || res.TokenPath != "data.token" {
		t.Fatalf("result = %+v", res)
	}
}

func TestBridgeClientSMSMFAVerifyPendingAndError(t *testing.T) {
	t.Run("pending", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{
				"ok": false,
				"status": "mfaPending",
				"pending": true,
				"challengeId": "challenge_alpha_123",
				"mobile": "138****0000",
				"requiresManualSms": true,
				"directions": [{"recipient": "10086", "text": "HF"}],
				"message": "尚未确认收到验证短信，请确认已向指定号码发送短信后稍后再试",
				"error": "尚未确认收到上行短信，请稍后重试",
				"errorCode": "mfa_pending"
			}`))
		})
		res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_alpha_123")
		if err != nil {
			t.Fatalf("SMSMFAVerify pending: %v", err)
		}
		if !res.Pending || res.Status != "mfaPending" || res.OK || res.ErrorCode != "mfa_pending" {
			t.Fatalf("pending result = %+v", res)
		}
		if res.ChallengeID != "challenge_alpha_123" || res.Mobile != "138****0000" ||
			len(res.Directions) != 1 || res.Directions[0].Recipient != "10086" || res.Directions[0].Text != "HF" {
			t.Fatalf("pending challenge fields = %+v", res)
		}
	})
	t.Run("busy", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":false,"status":"mfaPending","pending":true,"challengeId":"challenge_alpha_123","errorCode":"busy","message":"请稍候"}`))
		})
		res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_alpha_123")
		if err != nil {
			t.Fatalf("SMSMFAVerify busy: %v", err)
		}
		if !res.Pending || res.ErrorCode != "busy" || !strings.Contains(res.Message, "请稍候") {
			t.Fatalf("busy result = %+v", res)
		}
	})
	t.Run("error", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":false,"status":"error","errorCode":"mfa_invalid_code","error":"验证码不正确","message":"验证码不正确"}`))
		})
		res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_alpha_123")
		if err != nil {
			t.Fatalf("SMSMFAVerify error: %v", err)
		}
		if res.OK || res.Pending || res.Status != "error" || res.ErrorCode != "mfa_invalid_code" || res.Error != "验证码不正确" {
			t.Fatalf("error result = %+v", res)
		}
	})
}

func TestBridgeClientSMSMFAVerifyRejectsBadRequestsAndResponses(t *testing.T) {
	t.Run("local input validation does not call bridge", func(t *testing.T) {
		var hits atomic.Int32
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			_, _ = w.Write([]byte(`{"ok":true}`))
		})
		cases := []struct{ mobile, code, challenge string }{
			{"23800000000", "123456", "challenge_1"},
			{"13800000000", "12", "challenge_1"},
			{"13800000000", "1234a6", "challenge_1"},
			{"13800000000", "123456", "bad id"},
			{"13800000000", "123456", strings.Repeat("a", 129)},
			{"13800000000", "123456", ""},
		}
		for _, tc := range cases {
			if _, err := bridge.SMSMFAVerify(context.Background(), tc.mobile, tc.code, tc.challenge); !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("input %+v error = %v, want ErrInvalidInput", tc, err)
			}
		}
		if hits.Load() != 0 {
			t.Fatalf("bridge hits = %d, want 0", hits.Load())
		}
	})
	t.Run("bridge http 400 maps to invalid input", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"code":"invalid_input","message":"手机号 13800000000 不正确"}}`))
		})
		_, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_1")
		if !errors.Is(err, ErrInvalidInput) {
			t.Fatalf("error = %v, want ErrInvalidInput", err)
		}
		if strings.Contains(err.Error(), "13800000000") {
			t.Fatalf("error echoed input: %v", err)
		}
	})
	t.Run("bridge http 502 redacted", func(t *testing.T) {
		secret := "SENSITIVE-UPSTREAM-BODY"
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"code":"upstream","message":"` + secret + `"}}`))
		})
		_, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_1")
		if !errors.Is(err, ErrUpstream) || strings.Contains(err.Error(), secret) {
			t.Fatalf("error = %v, want redacted ErrUpstream", err)
		}
	})
	t.Run("malformed and overlong responses", func(t *testing.T) {
		cases := []string{
			`not json`,
			`{"ok":true,"cookie":"` + strings.Repeat("a", 16385) + `"}`,
			`{"ok":true,"token":"` + strings.Repeat("b", 8193) + `"}`,
			`{"ok":true,"status":"mfaPending","pending":true,"challengeId":"challenge_1"}`,
			`{"ok":false,"status":"mfaPending","pending":true,"challengeId":"other_challenge","message":"请稍候"}`,
			`{"ok":false,"status":"mfaPending","pending":true,"challengeId":"challenge_1","directions":[{"recipient":"10086","text":"1"},{"recipient":"10086","text":"2"},{"recipient":"10086","text":"3"},{"recipient":"10086","text":"4"},{"recipient":"10086","text":"5"},{"recipient":"10086","text":"6"}]}`,
			`{"ok":false,"status":"mfaPending","pending":true,"challengeId":"challenge_1","directions":[{"recipient":"bad","text":"HF"}]}`,
			`{"ok":false,"status":"weird","errorCode":"mfa_failed"}`,
		}
		for _, body := range cases {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(body))
			})
			if res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_1"); err == nil || !errors.Is(err, ErrUpstream) {
				t.Fatalf("body %q result=%+v err=%v, want ErrUpstream", body, res, err)
			}
		}
	})
}

func TestMaskMobileAndSanitizeMFADirections(t *testing.T) {
	if got := MaskMobile("13800000000"); got != "138****0000" {
		t.Fatalf("MaskMobile full = %q", got)
	}
	if got := MaskMobile(" 138****0000 "); got != "138****0000" {
		t.Fatalf("MaskMobile masked = %q", got)
	}
	if got := MaskMobile("not-a-phone"); got != "" {
		t.Fatalf("MaskMobile invalid = %q, want empty", got)
	}
	raw := []BridgeSMSMFADirection{
		{Recipient: " 10086 ", Text: "  ha\nllo  "},
		{Recipient: "bad", Text: "ignored"},
		{Recipient: "10010", Text: "   "},
		{Recipient: "10086", Text: "ha\nllo"}, // duplicate after cleaning
		{Recipient: "10000", Text: strings.Repeat("字", 300)},
		{Recipient: "10001", Text: "five"},
		{Recipient: "10002", Text: "six"},
		{Recipient: "10003", Text: "seven"},
	}
	cleaned := SanitizeMFADirections(raw)
	if len(cleaned) != 5 {
		t.Fatalf("cleaned len = %d, want 5: %+v", len(cleaned), cleaned)
	}
	if cleaned[0].Recipient != "10086" || cleaned[0].Text != "hallo" {
		t.Fatalf("first direction = %+v", cleaned[0])
	}
	if cleaned[1].Recipient != "10000" || len([]rune(cleaned[1].Text)) != smsMFAMaxDirectionText {
		t.Fatalf("long direction = %+v (runes=%d)", cleaned[1], len([]rune(cleaned[1].Text)))
	}
}
