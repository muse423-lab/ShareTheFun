package hongguo

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

var (
	_ ProfileBridge   = (*BridgeClient)(nil)
	_ ProfileProvider = (*WebProvider)(nil)
)

func TestNormalizeAvatarURL(t *testing.T) {
	valid := map[string]string{
		"http://img.example/avatar.png?x=1": "https://img.example/avatar.png?x=1",
		"https://img.example/avatar.png":    "https://img.example/avatar.png",
		"https://img.example/" + strings.Repeat("a", hongguoAvatarMaxBytes-len("https://img.example/")): "https://img.example/" + strings.Repeat("a", hongguoAvatarMaxBytes-len("https://img.example/")),
	}
	for raw, want := range valid {
		if got := NormalizeAvatarURL(raw); got != want {
			t.Fatalf("NormalizeAvatarURL(%q) = %q, want %q", raw, got, want)
		}
	}
	bad := []string{
		"",
		"ftp://img.example/a.png",
		"javascript:alert(1)",
		"//img.example/a.png",
		"https://",
		"https:///path.png",
		" HTTP://img.example/a.png",
		"http://img.example/a b.png",
		" https://img.example/a.png",
		"https://img.example/a.png ",
		"https://img.example/a\tb.png",
		"https://img.example/a\nb.png",
		"https://img.example/a\x7fb.png",
		"https://img.example/" + strings.Repeat("a", hongguoAvatarMaxBytes-len("https://img.example/")+1),
	}
	for _, raw := range bad {
		if got := NormalizeAvatarURL(raw); got != "" {
			t.Fatalf("NormalizeAvatarURL(%q) = %q, want empty", raw, got)
		}
	}
}

func TestBridgeClientSMSLoginAvatarNormalization(t *testing.T) {
	cases := []struct {
		name       string
		avatarJSON string
		want       string
	}{
		{"http upgraded", `"avatar":"http://img.example/a.png"`, "https://img.example/a.png"},
		{"https kept", `"avatar":"https://img.example/a.png"`, "https://img.example/a.png"},
		{"invalid scheme dropped", `"avatar":"javascript:alert(1)"`, ""},
		{"whitespace dropped", `"avatar":"https://img.example/a b.png"`, ""},
		{"control dropped", `"avatar":"https://img.example/a\u0000b.png"`, ""},
		{"overlong dropped", `"avatar":"https://img.example/` + strings.Repeat("a", hongguoAvatarMaxBytes) + `"`, ""},
		{"empty", `"avatar":""`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(`{"ok":true,"cookie":"sessionid=abc","token":"tok","uid":"uid-1","userName":"用户",` + tc.avatarJSON + `}`))
			})
			res, err := bridge.SMSLogin(context.Background(), "13800000000", "123456")
			if err != nil {
				t.Fatalf("SMSLogin: %v", err)
			}
			if res.Avatar != tc.want {
				t.Fatalf("avatar = %q, want %q", res.Avatar, tc.want)
			}
		})
	}
}

func TestBridgeClientSMSMFAVerifyAvatarNormalization(t *testing.T) {
	cases := []struct {
		name       string
		avatarJSON string
		want       string
	}{
		{"http upgraded", `"avatar":"http://img.example/mfa.png"`, "https://img.example/mfa.png"},
		{"invalid dropped", `"avatar":"ftp://img.example/mfa.png"`, ""},
		{"overlong dropped", `"avatar":"https://img.example/` + strings.Repeat("a", hongguoAvatarMaxBytes+1) + `"`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(`{"ok":true,"cookie":"sessionid=new","token":"tok","uid":"uid","userName":"用户",` + tc.avatarJSON + `}`))
			})
			res, err := bridge.SMSMFAVerify(context.Background(), "13800000000", "123456", "challenge_1")
			if err != nil {
				t.Fatalf("SMSMFAVerify: %v", err)
			}
			if res.Avatar != tc.want {
				t.Fatalf("avatar = %q, want %q", res.Avatar, tc.want)
			}
		})
	}
}

func TestBridgeClientMFAQRStatusAvatarNormalization(t *testing.T) {
	validID := testMFAQRAttemptID
	cases := []struct {
		name       string
		avatarJSON string
		want       string
	}{
		{"http upgraded", `"avatar":"http://img.example/qr.png"`, "https://img.example/qr.png"},
		{"invalid dropped", `"avatar":"not-a-url"`, ""},
		{"overlong dropped", `"avatar":"https://img.example/` + strings.Repeat("a", hongguoAvatarMaxBytes+1) + `"`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(`{"ok":true,"attemptId":"` + validID + `","status":"confirmed","message":"扫码登录成功","cookie":"sessionid=new","token":"tok","uid":"uid-1","userName":"红果用户",` + tc.avatarJSON + `}`))
			})
			res, err := bridge.PollMFAQR(context.Background(), validID)
			if err != nil {
				t.Fatalf("PollMFAQR: %v", err)
			}
			if res.Avatar != tc.want {
				t.Fatalf("avatar = %q, want %q", res.Avatar, tc.want)
			}
		})
	}
	t.Run("non-confirmed avatar is cleared", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":true,"attemptId":"` + validID + `","status":"waiting","message":"使用红果短剧 App 扫码登录","avatar":"https://img.example/qr.png"}`))
		})
		res, err := bridge.PollMFAQR(context.Background(), validID)
		if err != nil {
			t.Fatalf("PollMFAQR: %v", err)
		}
		if res.Avatar != "" {
			t.Fatalf("waiting avatar = %q, want empty", res.Avatar)
		}
	})
}

func TestBridgeClientFetchProfile(t *testing.T) {
	t.Run("success and bounds", func(t *testing.T) {
		var gotMethod, gotPath, gotAuth, gotContentType string
		var gotBody map[string]any
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			gotMethod = r.Method
			gotPath = r.URL.Path
			gotAuth = r.Header.Get("Authorization")
			gotContentType = r.Header.Get("Content-Type")
			gotBody = decodeJSONBody(t, r)
			_, _ = w.Write([]byte(`{"ok":true,"uid":"` + strings.Repeat("u", 600) + `","userName":"` + strings.Repeat("n", 300) + `","avatar":"http://img.example/avatar.png"}`))
		})
		res, err := bridge.FetchProfile(context.Background(), " sessionid=abc; foo=bar ", " tt-token ")
		if err != nil {
			t.Fatalf("FetchProfile: %v", err)
		}
		if gotMethod != http.MethodPost || gotPath != "/account/profile" ||
			gotAuth != "Bearer bridge-token" || gotContentType != "application/json" {
			t.Fatalf("request method=%q path=%q auth=%q content-type=%q", gotMethod, gotPath, gotAuth, gotContentType)
		}
		if len(gotBody) != 2 || gotBody["cookie"] != "sessionid=abc; foo=bar" || gotBody["token"] != "tt-token" {
			t.Fatalf("request body = %#v", gotBody)
		}
		if !res.OK || len([]rune(res.UID)) != smsMFAMaxUIDRunes || len([]rune(res.UserName)) != smsMFAMaxUserNameRunes {
			t.Fatalf("bounded result = %+v", res)
		}
		if res.Avatar != "https://img.example/avatar.png" {
			t.Fatalf("avatar = %q", res.Avatar)
		}

		invalidAvatarBridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":true,"uid":"uid-1","userName":"用户","avatar":"javascript:alert(1)"}`))
		})
		invalidAvatar, err := invalidAvatarBridge.FetchProfile(context.Background(), "sessionid=abc", "")
		if err != nil {
			t.Fatalf("FetchProfile invalid avatar: %v", err)
		}
		if invalidAvatar.Avatar != "" {
			t.Fatalf("invalid avatar = %q, want empty", invalidAvatar.Avatar)
		}
	})
	t.Run("local input validation does not call bridge", func(t *testing.T) {
		var hits atomic.Int32
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			_, _ = w.Write([]byte(`{"ok":true}`))
		})
		cases := []struct{ cookie, token string }{
			{"", ""},
			{"   ", "\t"},
			{"sessionid=bad\ncookie", ""},
			{"", "bad\x00token"},
			{strings.Repeat("a", smsMFAMaxCookieBytes+1), ""},
			{"", strings.Repeat("b", smsMFAMaxTokenBytes+1)},
		}
		for _, tc := range cases {
			if _, err := bridge.FetchProfile(context.Background(), tc.cookie, tc.token); !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("input %+v error = %v, want ErrInvalidInput", tc, err)
			}
		}
		if hits.Load() != 0 {
			t.Fatalf("bridge hits = %d, want 0", hits.Load())
		}
	})
	t.Run("errors are redacted", func(t *testing.T) {
		secret := "SENSITIVE-COOKIE-TOKEN"
		cases := []struct {
			name       string
			status     int
			body       string
			wantErrors error
		}{
			{"http 400", http.StatusBadRequest, `{"error":{"code":"invalid_input","message":"` + secret + `"}}`, ErrInvalidInput},
			{"http 502", http.StatusBadGateway, `{"error":{"code":"upstream","message":"` + secret + `"}}`, ErrUpstream},
			{"malformed", http.StatusOK, `not json`, ErrUpstream},
			{"business failure", http.StatusOK, `{"ok":false,"error":"` + secret + `","uid":"uid-x","avatar":"https://img.example/x.png"}`, ErrUpstream},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
					w.WriteHeader(tc.status)
					_, _ = w.Write([]byte(tc.body))
				})
				res, err := bridge.FetchProfile(context.Background(), "sessionid=abc", "tok")
				if err == nil || !errors.Is(err, tc.wantErrors) {
					t.Fatalf("result=%+v err=%v, want %v", res, err, tc.wantErrors)
				}
				if strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "sessionid=abc") || strings.Contains(err.Error(), "tok") {
					t.Fatalf("error leaked sensitive data: %v", err)
				}
			})
		}
	})
}

func TestWebProviderHongguoProfile(t *testing.T) {
	t.Run("disabled without bridge", func(t *testing.T) {
		provider := NewWebProvider("")
		if _, err := provider.HongguoProfile(context.Background(), "sessionid=abc", ""); !errors.Is(err, ErrDisabled) {
			t.Fatalf("err = %v, want ErrDisabled", err)
		}
	})
	t.Run("disabled without profile capability", func(t *testing.T) {
		provider := NewWebProvider("")
		provider.SetAppBridge(&fakeAppBridge{})
		if _, err := provider.HongguoProfile(context.Background(), "sessionid=abc", ""); !errors.Is(err, ErrDisabled) {
			t.Fatalf("err = %v, want ErrDisabled", err)
		}
	})
	t.Run("forwards to bridge", func(t *testing.T) {
		bridge, _ := newSMSBridgeServer(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/account/profile" {
				t.Errorf("path = %q, want /account/profile", r.URL.Path)
			}
			body := decodeJSONBody(t, r)
			if body["cookie"] != "sessionid=abc" || body["token"] != "tok" {
				t.Errorf("body = %#v", body)
			}
			_, _ = w.Write([]byte(`{"ok":true,"uid":"uid-1","userName":"用户","avatar":"https://img.example/a.png"}`))
		})
		provider := NewWebProvider("")
		provider.SetAppBridge(bridge)
		res, err := provider.HongguoProfile(context.Background(), "sessionid=abc", "tok")
		if err != nil {
			t.Fatalf("HongguoProfile: %v", err)
		}
		if !res.OK || res.UID != "uid-1" || res.UserName != "用户" || res.Avatar != "https://img.example/a.png" {
			t.Fatalf("result = %+v", res)
		}
		_ = provider.Close()
	})
}
