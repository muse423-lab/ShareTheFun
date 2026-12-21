package bilibili

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExtractBangumi(t *testing.T) {
	cases := []struct {
		in   string
		kind string
		id   int64
		ok   bool
	}{
		{"ep321808", "ep", 321808, true},
		{"SS47750", "ss", 47750, true},
		{"https://www.bilibili.com/bangumi/play/ep321808?from=search", "ep", 321808, true},
		{"https://m.bilibili.com/bangumi/play/ss47750", "ss", 47750, true},
		{"BV1tqsa6eEPs", "", 0, false},
		{"sleep123", "", 0, false},
		{"https://www.bilibili.com/video/BV1wWJa61EYv", "", 0, false},
		{"", "", 0, false},
	}
	for _, tc := range cases {
		kind, id, ok := ExtractBangumi(tc.in)
		if kind != tc.kind || id != tc.id || ok != tc.ok {
			t.Fatalf("ExtractBangumi(%q) = %q,%d,%v want %q,%d,%v", tc.in, kind, id, ok, tc.kind, tc.id, tc.ok)
		}
	}
}

func TestResolveBangumi(t *testing.T) {
	seasonPayload := `{
      "code": 0, "message": "success",
      "result": {
        "season_id": 33378,
        "title": "名侦探柯南",
        "cover": "http://cover-season",
        "up_info": {"uname": "哔哩哔哩番剧"},
        "episodes": [
          {"id": 321808, "ep_id": 321808, "bvid": "BV1PQ4y1N7V8", "cid": 26835486927,
           "title": "1", "long_title": "云霄飞车杀人事件", "show_title": "第1话 云霄飞车杀人事件", "duration": 1493033,
           "badge": "会员", "badge_info": {"text": "会员"}},
          {"id": 321809, "ep_id": 321809, "bvid": "BV1jeYq6nEaP", "cid": 41868394918,
           "title": "2", "long_title": "董事长千金绑架事件", "show_title": "第2话 董事长千金绑架事件", "duration": 1460000}
        ]
      }
    }`
	var lastQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/pgc/view/web/season" {
			http.NotFound(w, r)
			return
		}
		lastQuery = r.URL.RawQuery
		_, _ = w.Write([]byte(seasonPayload))
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	info, err := c.Resolve(ctx, "ep321809")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(lastQuery, "ep_id=321809") {
		t.Fatalf("query = %q", lastQuery)
	}
	if !info.Bangumi || info.Bvid != "BV1jeYq6nEaP" || info.Title != "名侦探柯南" || info.Owner != "哔哩哔哩番剧" || info.Cover != "http://cover-season" {
		t.Fatalf("unexpected info: %+v", info)
	}
	if info.Duration != 1460 || len(info.Pages) != 1 || info.Pages[0].Cid != 41868394918 || info.Pages[0].Title != "第2话 董事长千金绑架事件" {
		t.Fatalf("pages: %+v duration=%v", info.Pages, info.Duration)
	}
	if info.Season == nil || info.Season.ID != 33378 || info.Season.Total != 2 || len(info.Season.Episodes) != 2 {
		t.Fatalf("season: %+v", info.Season)
	}
	if info.Season.Episodes[0].Duration != 1493.033 {
		t.Fatalf("episode duration: %v", info.Season.Episodes[0].Duration)
	}
	if !info.Season.Episodes[0].Vip || info.Season.Episodes[1].Vip {
		t.Fatalf("vip flags: %+v %+v", info.Season.Episodes[0], info.Season.Episodes[1])
	}

	// ss input uses season_id and defaults to the first episode.
	info, err = c.Resolve(ctx, "ss47750")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(lastQuery, "season_id=47750") {
		t.Fatalf("query = %q", lastQuery)
	}
	if info.Bvid != "BV1PQ4y1N7V8" || info.Pages[0].Cid != 26835486927 {
		t.Fatalf("ss primary: %+v", info)
	}
}

func TestResolveBangumiUnknownEpisode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":0,"result":{"season_id":1,"title":"t","episodes":[{"ep_id":1,"bvid":"BV1PQ4y1N7V8","cid":2,"title":"1","duration":1000}]}}`))
	}))
	defer srv.Close()
	c := NewClient()
	c.apiBase = srv.URL
	if _, err := c.Resolve(context.Background(), "ep999"); err == nil {
		t.Fatal("expected error for episode missing from season")
	}
}

func TestPlayBangumiFallsBackToPGC(t *testing.T) {
	var pgcCalls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x/player/playurl":
			_, _ = w.Write([]byte(`{"code":-404,"message":"啥都木有"}`))
		case "/pgc/player/web/playurl":
			pgcCalls++
			_, _ = w.Write([]byte(`{"code":0,"result":{"quality":64,"timelength":1493182,"durl":[{"url":"https://cdn.example/ep.mp4"}]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	info, err := c.Play(context.Background(), "BV1PQ4y1N7V8", 26835486927)
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://cdn.example/ep.mp4" || info.Quality != 64 || info.Duration != 1493.182 {
		t.Fatalf("unexpected play info: %+v", info)
	}
	if pgcCalls != 1 {
		t.Fatalf("pgc calls = %d", pgcCalls)
	}
}
