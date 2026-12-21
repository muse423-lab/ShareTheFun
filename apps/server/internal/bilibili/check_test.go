package bilibili

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheckLogin(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/x/web-interface/nav", func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Cookie") {
		case "SESSDATA=valid":
			_, _ = w.Write([]byte(`{"code":0,"data":{"isLogin":true,"mid":42,"uname":"测试"}}`))
		case "SESSDATA=expired":
			_, _ = w.Write([]byte(`{"code":-101,"message":"账号未登录","data":{"isLogin":false}}`))
		case "SESSDATA=risk":
			_, _ = w.Write([]byte(`{"code":-352,"message":"风控校验失败"}`))
		default:
			http.NotFound(w, r)
		}
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	if ok, err := c.CheckLogin(ctx, "SESSDATA=valid"); err != nil || !ok {
		t.Fatalf("valid cookie: ok=%v err=%v", ok, err)
	}
	if ok, err := c.CheckLogin(ctx, "SESSDATA=expired"); err != nil || ok {
		t.Fatalf("expired cookie: ok=%v err=%v", ok, err)
	}
	if ok, err := c.CheckLogin(ctx, "SESSDATA=risk"); err == nil || ok {
		t.Fatalf("risk cookie must be unknown: ok=%v err=%v", ok, err)
	}
}
