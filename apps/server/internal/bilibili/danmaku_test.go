package bilibili

import (
	"bytes"
	"compress/flate"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDanmakuParseRawDeflate(t *testing.T) {
	xmlBody := `<?xml version="1.0" encoding="UTF-8"?><i>` +
		`<d p="12.5,1,25,16777215,1700000000,0,abcd,123,10">第一条弹幕</d>` +
		`<d p="30.0,5,18,16711680,1700000001,0,abcd,124,10">顶部红色</d>` +
		`<d p="bad,1,25,0,0,0,a,1,1">ignored</d>` +
		`</i>`
	var buf bytes.Buffer
	fw, err := flate.NewWriter(&buf, flate.DefaultCompression)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write([]byte(xmlBody))
	_ = fw.Close()
	compressed := buf.Bytes()

	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/x/v1/dm/list.so" || r.URL.Query().Get("oid") != "43745215807" {
			http.NotFound(w, r)
			return
		}
		calls++
		w.Header().Set("Content-Encoding", "deflate")
		_, _ = w.Write(compressed)
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	items, err := c.Danmaku(context.Background(), 43745215807)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("items = %+v", items)
	}
	if items[0].Time != 12.5 || items[0].Mode != 1 || items[0].Color != 16777215 || items[0].Text != "第一条弹幕" {
		t.Fatalf("item0 = %+v", items[0])
	}
	if items[1].Mode != 5 || items[1].FontSize != 18 || items[1].Color != 16711680 {
		t.Fatalf("item1 = %+v", items[1])
	}
	// Second call is served from cache.
	if _, err := c.Danmaku(context.Background(), 43745215807); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("expected cached second call, calls=%d", calls)
	}
}
