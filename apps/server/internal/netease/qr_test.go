package netease

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestQrLoginAndCookiePlay(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/weapi/login/qrcode/unikey", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.FormValue("params") == "" || r.FormValue("encSecKey") == "" {
			t.Errorf("unikey request = %s params=%q encSecKey=%q", r.Method, r.FormValue("params"), r.FormValue("encSecKey"))
		}
		http.SetCookie(w, &http.Cookie{Name: "NMTID", Value: "session-nmtid"})
		_, _ = w.Write([]byte(`{"code":200,"unikey":"UNIKEY-1"}`))
	})
	mux.HandleFunc("/weapi/login/qrcode/client/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.FormValue("params") == "" || r.FormValue("encSecKey") == "" {
			t.Errorf("poll request = %s params=%q encSecKey=%q", r.Method, r.FormValue("params"), r.FormValue("encSecKey"))
		}
		if !strings.Contains(r.Header.Get("Cookie"), "NMTID=session-nmtid") {
			t.Errorf("poll cookie = %q", r.Header.Get("Cookie"))
		}
		if r.Header.Get("X-login-chain-id") == "" {
			t.Errorf("missing X-login-chain-id header")
		}
		http.SetCookie(w, &http.Cookie{Name: "MUSIC_U", Value: "music-u-value"})
		_, _ = w.Write([]byte(`{"code":803,"message":"授权登陆成功"}`))
	})
	mux.HandleFunc("/api/nuser/account/get", func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Cookie"), "MUSIC_U=music-u-value") {
			t.Errorf("account cookie = %q", r.Header.Get("Cookie"))
		}
		_, _ = w.Write([]byte(`{"code":200,"profile":{"userId":777,"nickname":"云村用户","avatarUrl":"http://img/avatar.jpg"}}`))
	})
	mux.HandleFunc("/api/song/enhance/player/url", func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Cookie"), "MUSIC_U=music-u-value") {
			t.Errorf("play cookie = %q", r.Header.Get("Cookie"))
		}
		_, _ = w.Write([]byte(`{"code":200,"data":[{"id":111,"url":"http://cdn/vip.mp3","code":200,"br":320000}]}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	session, err := c.QRGenerate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if session.Key != "UNIKEY-1" || !strings.Contains(session.URL, "scanlogin?codekey=UNIKEY-1") || session.ChainID == "" || !strings.Contains(session.URL, "chainId="+session.ChainID) {
		t.Fatalf("session = %+v", session)
	}
	if session.Cookie != "NMTID=session-nmtid" {
		t.Fatalf("session cookie = %q", session.Cookie)
	}
	poll, err := c.QRPoll(ctx, "UNIKEY-1", session.Cookie, session.ChainID)
	if err != nil {
		t.Fatal(err)
	}
	if poll.Status != "confirmed" || poll.Cookies["MUSIC_U"] != "music-u-value" || poll.UID != "777" || poll.Name != "云村用户" {
		t.Fatalf("poll = %+v", poll)
	}
	if poll.Avatar != "https://img/avatar.jpg" {
		t.Fatalf("avatar = %q", poll.Avatar)
	}
	info, err := c.PlayWithCookie(ctx, 111, cookieHeader(poll.Cookies))
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://cdn/vip.mp3" || info.Bitrate != 320000 {
		t.Fatalf("play info = %+v", info)
	}
}

func TestQrLoginBehaviorVerification(t *testing.T) {
	mux := http.NewServeMux()
	verified := false
	mux.HandleFunc("/weapi/login/qrcode/unikey", func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "NMTID", Value: "session-nmtid"})
		_, _ = w.Write([]byte(`{"code":200,"unikey":"UNIKEY-2"}`))
	})
	mux.HandleFunc("/weapi/login/qrcode/client/login", func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Cookie"), "NMTID=session-nmtid") {
			t.Errorf("poll cookie = %q", r.Header.Get("Cookie"))
		}
		if !verified {
			_, _ = w.Write([]byte(`{"code":8821,"message":"需要行为验证码验证","data":{"verifyId":61,"verifyType":2,"verifyToken":"vtoken","params":{"event_id":"evid","sign":"sig"}}}`))
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "MUSIC_U", Value: "u"})
		_, _ = w.Write([]byte(`{"code":803,"message":"ok"}`))
	})
	mux.HandleFunc("/weapi/frontrisk/verify/getqrcode", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.FormValue("params") == "" || r.FormValue("encSecKey") == "" {
			t.Errorf("verify qr request = %s params=%q encSecKey=%q", r.Method, r.FormValue("params"), r.FormValue("encSecKey"))
		}
		if !strings.Contains(r.Header.Get("Cookie"), "NMTID=session-nmtid") {
			t.Errorf("verify qr cookie = %q", r.Header.Get("Cookie"))
		}
		_, _ = w.Write([]byte(`{"code":200,"data":{"qrCode":"qr-ticket"}}`))
	})
	mux.HandleFunc("/api/nuser/account/get", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":200,"profile":{"userId":888,"nickname":"验证用户"}}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	session, err := c.QRGenerate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	poll, err := c.QRPoll(ctx, session.Key, session.Cookie, session.ChainID)
	if err != nil {
		t.Fatal(err)
	}
	if poll.Status != "verify" || poll.Verify == nil {
		t.Fatalf("poll = %+v", poll)
	}
	v := poll.Verify
	if v.VerifyID != "61" || v.VerifyType != 2 || v.Token != "vtoken" || v.EventID != "evid" || v.Sign != "sig" {
		t.Fatalf("verify = %+v", v)
	}
	verifyURL, err := c.QRVerifyURL(ctx, v, session.Cookie)
	if err != nil {
		t.Fatal(err)
	}
	wantURL := `https://st.music.163.com/encrypt-pages?qrCode=qr-ticket&verifyToken=vtoken&verifyId=61&verifyType=2&params={"event_id":"evid","sign":"sig"}`
	if verifyURL != wantURL {
		t.Fatalf("verify url = %q, want %q", verifyURL, wantURL)
	}
	verified = true
	confirmed, err := c.QRPoll(ctx, session.Key, session.Cookie, session.ChainID)
	if err != nil {
		t.Fatal(err)
	}
	if confirmed.Status != "confirmed" || confirmed.UID != "888" || confirmed.Cookies["MUSIC_U"] != "u" {
		t.Fatalf("confirmed = %+v", confirmed)
	}
}

func TestQrPoll8821WithoutVerificationData(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/weapi/login/qrcode/client/login", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":8821,"message":"需要行为验证码验证","data":null}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	poll, err := c.QRPoll(context.Background(), "UNIKEY-3", "", "chain")
	if err != nil {
		t.Fatal(err)
	}
	if poll.Status != "error" || poll.Code != 8821 || !strings.Contains(poll.Raw, "8821") {
		t.Fatalf("poll = %+v", poll)
	}
}

func TestParseQRVerifyFlexibleShapes(t *testing.T) {
	raw := `{"verifyId":"77","verifyType":"3","verifyToken":" tok ","params":"{\"event_id\":\"e1\",\"sign\":\"s1\"}"}`
	v := parseQRVerify([]byte(raw))
	if v == nil || v.VerifyID != "77" || v.VerifyType != 3 || v.Token != "tok" || v.EventID != "e1" || v.Sign != "s1" {
		t.Fatalf("verify = %+v", v)
	}
	if parseQRVerify([]byte(`{"verifyId":1}`)) != nil {
		t.Fatal("expected nil for incomplete data")
	}
}

func TestQrLoginCaptchaChallenge(t *testing.T) {
	mux := http.NewServeMux()
	attempts := 0
	mux.HandleFunc("/weapi/login/qrcode/unikey", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":200,"unikey":"UNIKEY-4"}`))
	})
	mux.HandleFunc("/weapi/login/qrcode/client/login", func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			_, _ = w.Write([]byte(`{"code":8821,"captchaId":"73a18dc827b24b18ad0783701a75277d","message":"请切换其他登录方式或升级新版本再试","redirectUrl":"https://qa-yyy.igame.163.com/anquanhuanjingfengxian"}`))
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "MUSIC_U", Value: "u"})
		_, _ = w.Write([]byte(`{"code":803,"message":"ok"}`))
	})
	mux.HandleFunc("/api/nuser/account/get", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":200,"profile":{"userId":999,"nickname":"风控用户"}}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()
	session, err := c.QRGenerate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	poll, err := c.QRPoll(ctx, session.Key, session.Cookie, session.ChainID)
	if err != nil {
		t.Fatal(err)
	}
	if poll.Status != "captcha" || poll.Verify == nil || poll.Verify.CaptchaID != "73a18dc827b24b18ad0783701a75277d" ||
		poll.Verify.RedirectURL != "https://qa-yyy.igame.163.com/anquanhuanjingfengxian" {
		t.Fatalf("poll = %+v verify=%+v", poll, poll.Verify)
	}
	confirmed, err := c.QRPollWithCaptcha(ctx, session.Key, session.Cookie, session.ChainID, "captcha-token")
	if err != nil {
		t.Fatal(err)
	}
	if confirmed.Status != "confirmed" || confirmed.UID != "999" || confirmed.Cookies["MUSIC_U"] != "u" {
		t.Fatalf("confirmed = %+v", confirmed)
	}
}
