package hongguo

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

var (
	_ MFAQRProvider = (*WebProvider)(nil)
	_ MFAQRBridge   = (*BridgeClient)(nil)
)

const (
	testMFAQRAttemptID      = "0123456789abcdef0123456789abcdef"
	testMFAQRImageDataURL   = "data:image/png;base64,iVBORw0KGgo="
	testMFAQRAttemptIDOther = "fedcba9876543210fedcba9876543210"
)

func TestBridgeClientMFAQRStartSuccess(t *testing.T) {
	var gotMethod, gotPath, gotAuth, gotContentType string
	var gotBody map[string]any
	bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotContentType = r.Header.Get("Content-Type")
		gotBody = decodeJSONBody(t, r)
		_, _ = fmt.Fprintf(w, `{
			"ok": true,
			"status": "waiting",
			"attemptId": %q,
			"imageDataUrl": %q,
			"expiresAt": 1700000060,
			"pollAfter": 1.5,
			"message": "  使用红果短剧 App 扫码登录  "
		}`, testMFAQRAttemptID, testMFAQRImageDataURL)
	})
	res, err := bridge.StartMFAQR(context.Background())
	if err != nil {
		t.Fatalf("StartMFAQR: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/account/qr/start" ||
		gotAuth != "Bearer bridge-token" || gotContentType != "application/json" {
		t.Fatalf("request method=%q path=%q auth=%q content-type=%q", gotMethod, gotPath, gotAuth, gotContentType)
	}
	if len(gotBody) != 0 {
		t.Fatalf("start request body = %#v, want empty object", gotBody)
	}
	if !res.OK || res.Status != "waiting" || res.AttemptID != testMFAQRAttemptID ||
		res.ImageDataURL != testMFAQRImageDataURL || res.ExpiresAt != 1700000060 ||
		res.PollAfter != 1.5 || res.Message != "使用红果短剧 App 扫码登录" || res.Error != nil {
		t.Fatalf("start result = %+v", res)
	}
}

func TestBridgeClientMFAQRStartBusinessFailureRedacted(t *testing.T) {
	t.Run("known error code", func(t *testing.T) {
		secret := "SENSITIVE 13800000000 token=abc"
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = fmt.Fprintf(w, `{
				"ok": false,
				"status": "failed",
				"error": {"code": "QR_NETWORK", "message": %q},
				"message": %q
			}`, secret, secret)
		})
		res, err := bridge.StartMFAQR(context.Background())
		if err != nil {
			t.Fatalf("StartMFAQR failure result: %v", err)
		}
		if res.OK || res.Status != "failed" || res.Error == nil ||
			res.Error.Code != "QR_NETWORK" || res.AttemptID != "" || res.ImageDataURL != "" {
			t.Fatalf("failure result = %+v", res)
		}
		if strings.Contains(res.Error.Message, secret) || strings.Contains(res.Message, secret) ||
			strings.Contains(res.Error.Message, "13800000000") {
			t.Fatalf("failure leaked secret: %+v", res)
		}
		if res.Error.Message == "" || res.Message == "" {
			t.Fatalf("failure missing readable message: %+v", res)
		}
	})
	t.Run("unknown error code maps to safe fallback", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":false,"status":"failed","error":{"code":"MY_SECRET_CODE","message":"upstream exploded"},"message":""}`))
		})
		res, err := bridge.StartMFAQR(context.Background())
		if err != nil {
			t.Fatalf("StartMFAQR: %v", err)
		}
		if res.Error == nil || res.Error.Code != "QR_FAILED" || res.Error.Message == "" {
			t.Fatalf("sanitized result = %+v", res)
		}
		if strings.Contains(res.Error.Message, "upstream exploded") {
			t.Fatalf("raw upstream message leaked: %+v", res.Error)
		}
	})
}

func TestBridgeClientMFAQRStartRejectsMalformedResponses(t *testing.T) {
	tooLargeImage := "data:image/png;base64," + strings.Repeat("A", 701*1024)
	cases := []struct {
		name string
		body string
	}{
		{"not json", `not json`},
		{"missing attempt id", `{"ok":true,"status":"waiting","imageDataUrl":"` + testMFAQRImageDataURL + `"}`},
		{"short attempt id", `{"ok":true,"status":"waiting","attemptId":"abc","imageDataUrl":"` + testMFAQRImageDataURL + `"}`},
		{"uppercase attempt id", `{"ok":true,"status":"waiting","attemptId":"0123456789ABCDEF0123456789abcdef","imageDataUrl":"` + testMFAQRImageDataURL + `"}`},
		{"missing image", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `"}`},
		{"gif image", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"data:image/gif;base64,AAAA"}`},
		{"invalid base64 image", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"data:image/png;base64,!!!!"}`},
		{"oversized image", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"` + tooLargeImage + `"}`},
		{"wrong status", `{"ok":true,"status":"scanned","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"` + testMFAQRImageDataURL + `"}`},
		{"error on success", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"` + testMFAQRImageDataURL + `","error":{"code":"QR_NETWORK","message":"x"}}`},
		{"failure wrong status", `{"ok":false,"status":"expired","error":{"code":"QR_EXPIRED","message":"x"}}`},
		{"negative expiry", `{"ok":true,"status":"waiting","attemptId":"` + testMFAQRAttemptID + `","imageDataUrl":"` + testMFAQRImageDataURL + `","expiresAt":-1}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(tc.body))
			})
			res, err := bridge.StartMFAQR(context.Background())
			if err == nil || !errors.Is(err, ErrUpstream) {
				t.Fatalf("result=%+v err=%v, want ErrUpstream", res, err)
			}
		})
	}
}

func TestBridgeClientMFAQRUpstreamErrorsRedacted(t *testing.T) {
	t.Run("http 400 maps invalid input", func(t *testing.T) {
		secret := "SENSITIVE-13800000000"
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = fmt.Fprintf(w, `{"error":{"code":"invalid_input","message":%q}}`, secret)
		})
		_, err := bridge.StartMFAQR(context.Background())
		if !errors.Is(err, ErrInvalidInput) || strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "13800000000") {
			t.Fatalf("err = %v, want redacted ErrInvalidInput", err)
		}
	})
	t.Run("http 502 maps redacted upstream", func(t *testing.T) {
		secret := "SENSITIVE-UPSTREAM-TOKEN"
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = fmt.Fprintf(w, `{"error":{"code":"upstream","message":%q}}`, secret)
		})
		_, err := bridge.StartMFAQR(context.Background())
		if !errors.Is(err, ErrUpstream) || strings.Contains(err.Error(), secret) {
			t.Fatalf("err = %v, want redacted ErrUpstream", err)
		}
	})
}

func TestBridgeClientMFAQRPollStates(t *testing.T) {
	validID := testMFAQRAttemptID
	t.Run("waiting scanned verifying", func(t *testing.T) {
		bodies := []string{
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"waiting","expiresAt":1700000060,"pollAfter":1.5,"message":"使用红果短剧 App 扫码登录","imageDataUrl":%q}`, validID, testMFAQRImageDataURL),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"scanned","expiresAt":1700000060,"pollAfter":1.5,"message":"已扫码，请在红果短剧 App 中确认登录"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"verifying","expiresAt":1700000060,"pollAfter":1.5,"message":"手机已确认，正在连接账号"}`, validID),
		}
		wantStatus := []string{"waiting", "scanned", "verifying"}
		for i, body := range bodies {
			var gotMethod, gotPath, gotAuth, gotContentType string
			var gotBody map[string]any
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				gotMethod = r.Method
				gotPath = r.URL.Path
				gotAuth = r.Header.Get("Authorization")
				gotContentType = r.Header.Get("Content-Type")
				gotBody = decodeJSONBody(t, r)
				_, _ = w.Write([]byte(body))
			})
			res, err := bridge.PollMFAQR(context.Background(), validID)
			if err != nil {
				t.Fatalf("PollMFAQR %s: %v", wantStatus[i], err)
			}
			if gotMethod != http.MethodPost || gotPath != "/account/qr/status" ||
				gotAuth != "Bearer bridge-token" || gotContentType != "application/json" {
				t.Fatalf("request method=%q path=%q auth=%q content-type=%q", gotMethod, gotPath, gotAuth, gotContentType)
			}
			if len(gotBody) != 1 || gotBody["attemptId"] != validID {
				t.Fatalf("poll request body = %#v", gotBody)
			}
			if !res.OK || res.Status != wantStatus[i] || res.AttemptID != validID || res.Message == "" {
				t.Fatalf("poll result = %+v", res)
			}
			if wantStatus[i] == "waiting" && res.ImageDataURL != testMFAQRImageDataURL {
				t.Fatalf("waiting image = %q", res.ImageDataURL)
			}
		}
	})
	t.Run("confirmed", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = fmt.Fprintf(w, `{"ok":true,"attemptId":%q,"status":"confirmed","message":"扫码登录成功","cookie":"sessionid=new; sid_tt=abc","token":"tok-new","uid":"uid-1","userName":"红果用户"}`, validID)
		})
		res, err := bridge.PollMFAQR(context.Background(), " "+validID+" ")
		if err != nil {
			t.Fatalf("PollMFAQR confirmed: %v", err)
		}
		if !res.OK || res.Status != "confirmed" || res.Cookie != "sessionid=new; sid_tt=abc" ||
			res.Token != "tok-new" || res.UID != "uid-1" || res.UserName != "红果用户" {
			t.Fatalf("confirmed result = %+v", res)
		}
	})
	t.Run("confirmed empty session allowed", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = fmt.Fprintf(w, `{"ok":true,"attemptId":%q,"status":"confirmed","message":"ok","cookie":"","token":""}`, validID)
		})
		res, err := bridge.PollMFAQR(context.Background(), validID)
		if err != nil {
			t.Fatalf("PollMFAQR empty confirmed: %v", err)
		}
		if !res.OK || res.Status != "confirmed" || res.Cookie != "" || res.Token != "" {
			t.Fatalf("empty confirmed result = %+v", res)
		}
	})
	t.Run("terminal states", func(t *testing.T) {
		cases := []struct {
			status      string
			code        string
			message     string
			wantCode    string
			wantMessage string
		}{
			{"expired", "QR_EXPIRED", "二维码已失效，请刷新二维码", "QR_EXPIRED", "二维码已失效，请刷新二维码"},
			{"cancelled", "QR_CANCELLED", "已取消扫码登录，请刷新二维码重试", "QR_CANCELLED", "已取消扫码登录，请刷新二维码重试"},
			{"failed", "QR_MOBILE_SESSION_UNAVAILABLE", "扫码账号暂时无法连接手机账号数据，请使用验证码登录", "QR_MOBILE_SESSION_UNAVAILABLE", "扫码账号暂时无法连接手机账号数据，请使用验证码登录"},
		}
		for _, tc := range cases {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = fmt.Fprintf(w, `{"ok":false,"attemptId":%q,"status":%q,"message":%q,"error":{"code":%q,"message":%q}}`,
					validID, tc.status, tc.message, tc.code, tc.message)
			})
			res, err := bridge.PollMFAQR(context.Background(), validID)
			if err != nil {
				t.Fatalf("PollMFAQR %s: %v", tc.status, err)
			}
			if res.OK || res.Status != tc.status || res.Error == nil ||
				res.Error.Code != tc.wantCode || res.Message != tc.wantMessage ||
				res.Cookie != "" || res.Token != "" {
				t.Fatalf("terminal result %s = %+v", tc.status, res)
			}
		}
	})
	t.Run("unknown attempt is safe expired result", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = fmt.Fprintf(w, `{"ok":false,"attemptId":%q,"status":"expired","message":"二维码已失效，请刷新二维码","error":{"code":"QR_EXPIRED","message":"二维码已失效，请刷新二维码"}}`, validID)
		})
		res, err := bridge.PollMFAQR(context.Background(), validID)
		if err != nil {
			t.Fatalf("PollMFAQR unknown: %v", err)
		}
		if res.OK || res.Status != "expired" || res.Error == nil || res.Error.Code != "QR_EXPIRED" {
			t.Fatalf("unknown result = %+v", res)
		}
	})
}

func TestBridgeClientMFAQRPollInputValidationAndErrors(t *testing.T) {
	t.Run("local input validation does not call bridge", func(t *testing.T) {
		var hits atomic.Int32
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			_, _ = w.Write([]byte(`{"ok":true}`))
		})
		for _, id := range []string{"", "abc", strings.Repeat("a", 33), "0123456789ABCDEF0123456789abcdef", "0123456789abcdef0123456789abcde ", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"} {
			if _, err := bridge.PollMFAQR(context.Background(), id); !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("id %q error = %v, want ErrInvalidInput", id, err)
			}
		}
		if hits.Load() != 0 {
			t.Fatalf("bridge hits = %d, want 0", hits.Load())
		}
	})
	t.Run("bridge http 400 maps invalid input without echo", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"code":"invalid_input","message":"` + testMFAQRAttemptID + `"}}`))
		})
		_, err := bridge.PollMFAQR(context.Background(), testMFAQRAttemptID)
		if !errors.Is(err, ErrInvalidInput) || strings.Contains(err.Error(), testMFAQRAttemptID) {
			t.Fatalf("err = %v, want redacted ErrInvalidInput", err)
		}
	})
	t.Run("bridge http 502 redacted", func(t *testing.T) {
		secret := "SENSITIVE-COOKIE-TOKEN"
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = fmt.Fprintf(w, `{"error":{"code":"upstream","message":%q}}`, secret)
		})
		_, err := bridge.PollMFAQR(context.Background(), testMFAQRAttemptID)
		if !errors.Is(err, ErrUpstream) || strings.Contains(err.Error(), secret) {
			t.Fatalf("err = %v, want redacted ErrUpstream", err)
		}
	})
	t.Run("malformed responses", func(t *testing.T) {
		validID := testMFAQRAttemptID
		tooLargeCookie := strings.Repeat("a", 16385)
		tooLargeToken := strings.Repeat("b", 8193)
		cases := []string{
			`not json`,
			fmt.Sprintf(`{"ok":false,"attemptId":%q,"status":"waiting","message":"x"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"expired","message":"x"}`, validID),
			fmt.Sprintf(`{"ok":false,"attemptId":%q,"status":"confirmed","cookie":"x"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"waiting","cookie":"sessionid=x"}`, validID),
			fmt.Sprintf(`{"ok":false,"attemptId":%q,"status":"expired","cookie":"sessionid=x","error":{"code":"QR_EXPIRED","message":"x"}}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"confirmed","cookie":%q}`, validID, tooLargeCookie),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"confirmed","token":%q}`, validID, tooLargeToken),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"confirmed","cookie":"sessionid=\nnew"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"confirmed"}`, testMFAQRAttemptIDOther),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"waiting","imageDataUrl":"not-a-data-url"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"weird"}`, validID),
			fmt.Sprintf(`{"ok":true,"attemptId":%q,"status":"confirmed","error":{"code":"QR_FAILED","message":"x"}}`, validID),
		}
		for _, body := range cases {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(body))
			})
			if res, err := bridge.PollMFAQR(context.Background(), validID); err == nil || !errors.Is(err, ErrUpstream) {
				t.Fatalf("body %q result=%+v err=%v, want ErrUpstream", body, res, err)
			}
		}
	})
}

func TestValidMFAQRImageDataURL(t *testing.T) {
	validPNG := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("\x89PNG\r\n\x1a\npayload"))
	validJPEG := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte("\xff\xd8\xffpayload"))
	rawNoPad := "data:image/png;base64,iVBORw0KGgo"
	tooLarge := "data:image/png;base64," + strings.Repeat("A", 701*1024)
	tooLargeDecoded := "data:image/png;base64," + base64.StdEncoding.EncodeToString(make([]byte, 512*1024+1))
	good := []string{validPNG, validJPEG, rawNoPad}
	for _, value := range good {
		if !ValidMFAQRImageDataURL(value) {
			t.Fatalf("image %q should be valid", value)
		}
	}
	bad := []string{
		"",
		"not-a-data-url",
		"data:image/gif;base64,AAAA",
		"data:text/plain;base64,AAAA",
		"data:image/png;base64,",
		"data:image/png;base64,!!!!",
		"data:image/png;base64,AA=A",
		"data:image/png;base64,A===",
		validPNG + " ",
		tooLarge,
		tooLargeDecoded,
	}
	for _, value := range bad {
		if ValidMFAQRImageDataURL(value) {
			t.Fatalf("image %q should be invalid", value[:min(len(value), 80)])
		}
	}
	if !ValidMFAQRAttemptID(testMFAQRAttemptID) || ValidMFAQRAttemptID("ABC") || ValidMFAQRAttemptID(strings.Repeat("g", 32)) {
		t.Fatal("attempt ID validation mismatch")
	}
}

type nonMFAQRBridge struct{}

func (nonMFAQRBridge) Episodes(context.Context, string) (*EpisodesResult, error) {
	return nil, ErrDisabled
}

func (nonMFAQRBridge) Play(context.Context, string, string, string, string) (*AppBridgePlayResult, error) {
	return nil, ErrDisabled
}

func TestWebProviderMFAQRDisabledAndForwarding(t *testing.T) {
	t.Run("disabled without bridge", func(t *testing.T) {
		provider := NewWebProvider("")
		if _, err := provider.StartHongguoMFAQR(context.Background()); !errors.Is(err, ErrDisabled) {
			t.Fatalf("start err = %v, want ErrDisabled", err)
		}
		if _, err := provider.PollHongguoMFAQR(context.Background(), testMFAQRAttemptID); !errors.Is(err, ErrDisabled) {
			t.Fatalf("poll err = %v, want ErrDisabled", err)
		}
	})
	t.Run("disabled without QR capability", func(t *testing.T) {
		provider := NewWebProvider("")
		provider.SetAppBridge(nonMFAQRBridge{})
		if _, err := provider.StartHongguoMFAQR(context.Background()); !errors.Is(err, ErrDisabled) {
			t.Fatalf("start err = %v, want ErrDisabled", err)
		}
	})
	t.Run("forwards to bridge", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/account/qr/start":
				_, _ = fmt.Fprintf(w, `{"ok":true,"status":"waiting","attemptId":%q,"imageDataUrl":%q,"expiresAt":1700000060,"pollAfter":1.5,"message":"使用红果短剧 App 扫码登录"}`, testMFAQRAttemptID, testMFAQRImageDataURL)
			case "/account/qr/status":
				_, _ = fmt.Fprintf(w, `{"ok":true,"attemptId":%q,"status":"waiting","expiresAt":1700000060,"pollAfter":1.5,"message":"使用红果短剧 App 扫码登录"}`, testMFAQRAttemptID)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		})
		provider := NewWebProvider("")
		provider.SetAppBridge(bridge)
		start, err := provider.StartHongguoMFAQR(context.Background())
		if err != nil || start.AttemptID != testMFAQRAttemptID {
			t.Fatalf("start = %+v err=%v", start, err)
		}
		poll, err := provider.PollHongguoMFAQR(context.Background(), testMFAQRAttemptID)
		if err != nil || poll.Status != "waiting" {
			t.Fatalf("poll = %+v err=%v", poll, err)
		}
	})
}
