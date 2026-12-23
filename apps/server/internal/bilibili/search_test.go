package bilibili

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestSearchParsesProviders(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/x/web-interface/nav":
			_, _ = w.Write([]byte(`{"code":-101,"data":{"wbi_img":{"img_url":"https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png","sub_url":"https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"}}}`))
		case "/x/web-interface/wbi/search/type":
			if r.URL.Query().Get("w_rid") == "" || r.URL.Query().Get("wts") == "" {
				http.Error(w, "missing wbi signature", http.StatusBadRequest)
				return
			}
			switch r.URL.Query().Get("search_type") {
			case "video":
				_, _ = w.Write([]byte(`{"code":0,"data":{"page":1,"numPages":2,"result":[{"bvid":"BV1xx411c7mD","title":"<em class=\"keyword\">测试</em>视频","pic":"//i0.hdslb.com/a.jpg","author":"UP主","duration":"12:34"}]}}`))
			case "media_bangumi":
				_, _ = w.Write([]byte(`{"code":0,"data":{"page":1,"numPages":1,"result":[{"season_id":44779,"title":"进击的<em class=\"keyword\">巨人</em>","cover":"https://i0.hdslb.com/b.jpg","areas":"日本","index_show":"全25话"}]}}`))
			case "live_room":
				_, _ = w.Write([]byte(`{"code":0,"data":{"page":1,"numPages":1,"result":[{"roomid":12345,"title":"直播测试","cover":"https://i0.hdslb.com/l.jpg","uname":"主播","online":99}]}}`))
			default:
				http.Error(w, "bad search type", http.StatusBadRequest)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.http = srv.Client()

	items, more, err := c.Search(context.Background(), "测试", "all", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 || !more {
		t.Fatalf("got %d items more=%v", len(items), more)
	}
	if items[0].Kind != "video" || items[0].Title != "测试视频" || items[0].Cover != "https://i0.hdslb.com/a.jpg" ||
		items[0].Bvid != "BV1xx411c7mD" || items[0].Author != "UP主" || items[0].Duration != 12*60+34 {
		t.Fatalf("video item = %+v", items[0])
	}
	if items[1].Kind != "bangumi" || items[1].SeasonID != 44779 || items[1].Title != "进击的巨人" ||
		items[1].IndexShow != "全25话" || items[1].Author != "日本" {
		t.Fatalf("bangumi item = %+v", items[1])
	}
	if items[2].Kind != "live" || items[2].LiveRoom != 12345 || items[2].Online != 99 || items[2].Author != "主播" {
		t.Fatalf("live item = %+v", items[2])
	}

	// Video-only query propagates upstream hasMore.
	items, more, err = c.Search(context.Background(), "测试", "video", 1)
	if err != nil || len(items) != 1 || !more {
		t.Fatalf("video search = %+v more=%v err=%v", items, more, err)
	}

	if _, _, err := c.Search(context.Background(), "   ", "video", 1); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("blank keyword err = %v", err)
	}
	if _, _, err := c.Search(context.Background(), "x", "unknown", 1); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("unknown kind err = %v", err)
	}
	if _, _, err := c.searchType(context.Background(), "x", "video", 1); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestWBISignedQueryStripsForbiddenChars(t *testing.T) {
	c := NewClient()
	c.wbiKey = "ea1db124af3c7062474693fa704f4ff8"
	c.wbiExpires = time.Now().Add(time.Hour)
	params := url.Values{}
	params.Set("keyword", "a!'()*b")
	q, err := c.wbiSignedQuery(context.Background(), params)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(q, "keyword=ab") || !strings.Contains(q, "w_rid=") {
		t.Fatalf("signed query = %q", q)
	}
}
