package bilibili

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestQrLoginAndCookiePlay(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/x/passport-login/web/qrcode/generate", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":0,"data":{"url":"https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=KEY123","qrcode_key":"KEY123"}}`))
	})
	mux.HandleFunc("/x/passport-login/web/qrcode/poll", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("qrcode_key") == "wait" {
			_, _ = w.Write([]byte(`{"code":0,"data":{"code":86101,"message":"未扫码"}}`))
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "SESSDATA", Value: "sess-value"})
		http.SetCookie(w, &http.Cookie{Name: "DedeUserID", Value: "12345"})
		_, _ = w.Write([]byte(`{"code":0,"data":{"code":0,"refresh_token":"rt","url":"https://passport.biligame.com/x/passport-login/web/crossDomain"}}`))
	})
	mux.HandleFunc("/x/web-interface/nav", func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Cookie"), "SESSDATA=sess-value") {
			t.Errorf("nav cookie = %q", r.Header.Get("Cookie"))
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{"isLogin":true,"mid":12345,"uname":"测试UP","face":"http://img/face.jpg"}}`))
	})
	mux.HandleFunc("/x/player/playurl", func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Cookie"), "SESSDATA=sess-value") {
			t.Errorf("play cookie = %q", r.Header.Get("Cookie"))
		}
		if r.URL.Query().Get("qn") != "80" {
			t.Errorf("qn = %q, want 80 with cookie", r.URL.Query().Get("qn"))
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{"quality":80,"timelength":1000,"durl":[{"url":"https://cdn/1080.mp4"}]}}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.passportBase = srv.URL
	ctx := context.Background()

	session, err := c.QRGenerate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if session.Key != "KEY123" || !strings.Contains(session.URL, "qrcode_key=KEY123") {
		t.Fatalf("session = %+v", session)
	}
	waiting, err := c.QRPoll(ctx, "wait")
	if err != nil || waiting.Status != "waiting" {
		t.Fatalf("waiting poll = %+v err=%v", waiting, err)
	}
	poll, err := c.QRPoll(ctx, "KEY123")
	if err != nil {
		t.Fatal(err)
	}
	if poll.Status != "confirmed" || poll.Cookies["SESSDATA"] != "sess-value" || poll.UID != "12345" || poll.Name != "测试UP" {
		t.Fatalf("poll = %+v", poll)
	}
	if poll.Avatar != "https://img/face.jpg" {
		t.Fatalf("avatar = %q", poll.Avatar)
	}
	info, err := c.PlayWithCookie(ctx, "BV1tqsa6eEPs", 43745215807, CookieHeader(poll.Cookies))
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://cdn/1080.mp4" || info.Quality != 80 {
		t.Fatalf("play info = %+v", info)
	}
}
