package netease

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSearchSongsAndPlaylists(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/search/get/web":
			if r.URL.Query().Get("type") == "1000" {
				_, _ = w.Write([]byte(`{"code":200,"result":{"playlists":[{"id":99,"name":"测试歌单","coverImgUrl":"http://img.example/pl.jpg","trackCount":12,"creator":{"nickname":"创建者"}}],"playlistCount":6}}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":200,"result":{"songs":[{"id":101},{"id":102}],"songCount":30}}`))
		case "/api/v3/song/detail":
			ids := r.URL.Query().Get("c")
			if !strings.Contains(ids, "101") || !strings.Contains(ids, "102") {
				t.Errorf("detail ids = %q", ids)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 200,
				"songs": []map[string]any{
					{
						"id": 101, "name": "歌曲一", "fee": 1, "dt": 192000,
						"ar": []map[string]string{{"name": "歌手A"}},
						"al": map[string]string{"name": "专辑A", "picUrl": "http://img.example/a.jpg"},
					},
					{
						"id": 102, "name": "歌曲二", "fee": 8, "dt": 243000,
						"ar": []map[string]string{{"name": "歌手B"}},
						"al": map[string]string{"name": "专辑B", "picUrl": "https://img.example/b.jpg"},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.http = srv.Client()

	items, more, err := c.Search(context.Background(), "周杰伦", "song", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || !more {
		t.Fatalf("song items=%d more=%v", len(items), more)
	}
	if items[0].Kind != "song" || items[0].Song == nil || items[0].Song.Name != "歌曲一" ||
		items[0].Song.Artists != "歌手A" || items[0].Song.Duration != 192 || !items[0].Song.Vip ||
		items[0].Song.Cover != "https://img.example/a.jpg" {
		t.Fatalf("first song = %+v", items[0].Song)
	}
	if items[1].Song == nil || items[1].Song.Vip || items[1].Song.Duration != 243 {
		t.Fatalf("second song = %+v", items[1].Song)
	}

	items, more, err = c.Search(context.Background(), "周杰伦", "playlist", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || !more || items[0].Kind != "playlist" || items[0].Playlist == nil {
		t.Fatalf("playlist items = %+v more=%v", items, more)
	}
	pl := items[0].Playlist
	if pl.ID != 99 || pl.Name != "测试歌单" || pl.Creator != "创建者" || pl.TrackCount != 12 || pl.Cover != "https://img.example/pl.jpg" {
		t.Fatalf("playlist = %+v", pl)
	}

	if _, _, err := c.Search(context.Background(), "x", "album", 1); err == nil {
		t.Fatal("expected invalid search type error")
	}
	if _, _, err := c.Search(context.Background(), " ", "song", 1); err == nil {
		t.Fatal("expected blank keyword error")
	}
}
