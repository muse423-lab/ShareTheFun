package netease

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheckLogin(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/nuser/account/get", func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Cookie") {
		case "MUSIC_U=valid":
			_, _ = w.Write([]byte(`{"code":200,"account":{"id":7},"profile":{"userId":7,"nickname":"测试"}}`))
		case "MUSIC_U=expired":
			_, _ = w.Write([]byte(`{"code":200,"account":null,"profile":null}`))
		case "MUSIC_U=error":
			_, _ = w.Write([]byte(`{"code":500}`))
		default:
			http.NotFound(w, r)
		}
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	if ok, err := c.CheckLogin(ctx, "MUSIC_U=valid"); err != nil || !ok {
		t.Fatalf("valid cookie: ok=%v err=%v", ok, err)
	}
	if ok, err := c.CheckLogin(ctx, "MUSIC_U=expired"); err != nil || ok {
		t.Fatalf("expired cookie: ok=%v err=%v", ok, err)
	}
	if ok, err := c.CheckLogin(ctx, "MUSIC_U=error"); err != nil || ok {
		t.Fatalf("error code cookie: ok=%v err=%v", ok, err)
	}
}
