package bilibili

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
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

func TestExtractAid(t *testing.T) {
	cases := []struct {
		in string
		id int64
		ok bool
	}{
		{"av170001", 170001, true},
		{"AV170001", 170001, true},
		{"https://www.bilibili.com/video/av170001?p=2", 170001, true},
		{"【标题】 av170001", 170001, true},
		{"BV1tqsa6eEPs", 0, false},
		{"have123", 0, false},
	}
	for _, tc := range cases {
		id, ok := ExtractAid(tc.in)
		if id != tc.id || ok != tc.ok {
			t.Fatalf("ExtractAid(%q) = %d,%v want %d,%v", tc.in, id, ok, tc.id, tc.ok)
		}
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

func TestResolveByAidAndShareText(t *testing.T) {
	var lastQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x/frontend/finger/spi":
			_, _ = w.Write([]byte(`{"code":0,"data":{"b_3":"b3","b_4":"b4"}}`))
		case "/x/web-interface/view":
			lastQuery = r.URL.RawQuery
			if !strings.Contains(r.Header.Get("Cookie"), "buvid3=b3") {
				http.Error(w, "missing fingerprint", http.StatusPreconditionFailed)
				return
			}
			_, _ = w.Write([]byte(`{"code":0,"data":{"bvid":"BV1GJ411x7h7","title":"rick","duration":5,"owner":{"name":"up"},"pages":[{"cid":42,"page":1,"part":"p1","duration":5}]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.http = srv.Client()
	info, err := c.Resolve(context.Background(), "av80433022")
	if err != nil {
		t.Fatal(err)
	}
	if lastQuery != "aid=80433022" || info.Bvid != "BV1GJ411x7h7" || len(info.Pages) != 1 || info.Pages[0].Cid != 42 {
		t.Fatalf("aid resolve: query=%q info=%+v", lastQuery, info)
	}

	// Mobile share text wraps the URL in a title; the BV id inside is used.
	info, err = c.Resolve(context.Background(), "【Rick】 https://www.bilibili.com/video/BV1GJ411x7h7/?share_source=copy")
	if err != nil || info.Bvid != "BV1GJ411x7h7" || !strings.HasPrefix(lastQuery, "bvid=BV1GJ411x7h7") {
		t.Fatalf("share text resolve: info=%+v err=%v query=%q", info, err, lastQuery)
	}
}

func TestAPIFallsBackToDirectOnRiskControl(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x/frontend/finger/spi":
			_, _ = w.Write([]byte(`{"code":0,"data":{"b_3":"b3"}}`))
		case "/x/web-interface/view":
			_, _ = w.Write([]byte(`{"code":0,"data":{"bvid":"BV1GJ411x7h7","title":"direct ok","owner":{"name":"up"},"pages":[{"cid":1,"page":1,"part":"p","duration":3}]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.http = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/x/frontend/finger/spi" {
			return srv.Client().Transport.RoundTrip(r)
		}
		return &http.Response{
			StatusCode: http.StatusPreconditionFailed,
			Body:       http.NoBody,
			Header:     make(http.Header),
			Request:    r,
		}, nil
	})}
	c.direct = srv.Client()
	info, err := c.Resolve(context.Background(), "BV1GJ411x7h7")
	if err != nil {
		t.Fatal(err)
	}
	if info.Title != "direct ok" {
		t.Fatalf("unexpected info: %+v", info)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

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
