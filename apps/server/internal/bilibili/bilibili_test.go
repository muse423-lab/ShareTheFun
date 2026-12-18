package bilibili

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestExtractBvidAndPage(t *testing.T) {
	cases := []struct {
		in   string
		bvid string
		p    int
	}{
		{"BV1tqsa6eEPs", "BV1tqsa6eEPs", 1},
		{"  bv1tqsa6eEPs ", "", 1},
		{"https://www.bilibili.com/video/BV1wWJa61EYv/?p=3", "BV1wWJa61EYv", 3},
		{"https://m.bilibili.com/video/BV1wWJa61EYv?p=12&share=1", "BV1wWJa61EYv", 12},
		{"not a bv", "", 1},
	}
	for _, tc := range cases {
		bv, ok := ExtractBvid(tc.in)
		if bv != tc.bvid || ok != (tc.bvid != "") {
			t.Fatalf("ExtractBvid(%q) = %q,%v want %q", tc.in, bv, ok, tc.bvid)
		}
		if tc.bvid != "" && ExtractPage(tc.in) != tc.p {
			t.Fatalf("ExtractPage(%q) = %d want %d", tc.in, ExtractPage(tc.in), tc.p)
		}
	}
	if ValidBvid("BV1tqsa6eEPs") != true || ValidBvid("BV123") != false {
		t.Fatal("ValidBvid mismatch")
	}
}

func TestResolveVideoWithSeason(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/x/web-interface/view" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
          "code": 0, "message": "OK",
          "data": {
            "bvid": "BV1tqsa6eEPs", "title": "single", "pic": "http://cover", "duration": 1381,
            "owner": {"name": "owner1"},
            "pages": [{"cid": 43745215807, "page": 1, "part": "part-1", "duration": 1381}],
            "ugc_season": {
              "id": 7784498, "title": "big season", "ep_count": 2,
              "sections": [{"episodes": [
                {"bvid": "BV1jeYq6nEaP", "cid": 41868394918, "title": "ep one",
                 "arc": {"title": "ep one", "duration": 829}, "page": {"duration": 829}},
                {"bvid": "BV1tqsa6eEPs", "cid": 43745215807, "title": "ep two",
                 "arc": {"title": "ep two", "duration": 1381}, "page": {"duration": 1381}}
              ]}]
            }
          }
        }`))
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	info, err := c.Resolve(context.Background(), "BV1tqsa6eEPs")
	if err != nil {
		t.Fatal(err)
	}
	if info.Bvid != "BV1tqsa6eEPs" || info.Title != "single" || info.Owner != "owner1" {
		t.Fatalf("unexpected info: %+v", info)
	}
	if len(info.Pages) != 1 || info.Pages[0].Cid != 43745215807 || info.Pages[0].Title != "part-1" {
		t.Fatalf("pages: %+v", info.Pages)
	}
	if info.Season == nil || info.Season.ID != 7784498 || len(info.Season.Episodes) != 2 {
		t.Fatalf("season: %+v", info.Season)
	}
	if info.Season.Episodes[0].Bvid != "BV1jeYq6nEaP" || info.Season.Episodes[0].Duration != 829 {
		t.Fatalf("episode: %+v", info.Season.Episodes[0])
	}
}

func TestResolveRejectsInvalidInput(t *testing.T) {
	c := NewClient()
	if _, err := c.Resolve(context.Background(), "hello world"); err == nil {
		t.Fatal("expected invalid input error")
	}
}

func TestPlayResolvesAndCaches(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/x/player/playurl" {
			http.NotFound(w, r)
			return
		}
		calls.Add(1)
		if r.URL.Query().Get("platform") != "html5" || r.URL.Query().Get("qn") != "64" {
			t.Errorf("unexpected query: %s", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":0,"data":{"quality":64,"timelength":240866,"durl":[{"url":"https://cdn.example/v.mp4","size":34307757,"length":240866}]}}`))
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()
	info, err := c.Play(ctx, "BV1wWJa61EYv", 42806936153)
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://cdn.example/v.mp4" || info.Quality != 64 || info.Duration != 240.866 {
		t.Fatalf("unexpected play info: %+v", info)
	}
	if _, err := c.Play(ctx, "BV1wWJa61EYv", 42806936153); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected cached second call, upstream calls=%d", calls.Load())
	}
	if _, err := c.Play(ctx, "bad", 1); err == nil {
		t.Fatal("expected validation error")
	}
}
