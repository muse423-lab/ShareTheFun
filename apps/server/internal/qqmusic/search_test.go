package qqmusic

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSearchMusicuAndSmartboxFallback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/cgi-bin/musicu.fcg":
			var payload struct {
				Req0 struct {
					Param struct {
						SearchType int `json:"search_type"`
					} `json:"param"`
				} `json:"req_0"`
			}
			_ = json.NewDecoder(r.Body).Decode(&payload)
			if payload.Req0.Param.SearchType == 3 {
				_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"body":{"item_songlist":[{"dissid":9770306231,"dissname":"测试歌单","logo":"http://img.example/pl.jpg","songnum":88,"nickname":"创建者"}]}}}}`))
				return
			}
			// Empty song result triggers the smartbox fallback.
			_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"body":{"item_song":[]}}}}`))
		case "/splcloud/fcgi-bin/smartbox_new.fcg":
			_, _ = w.Write([]byte(`{"code":0,"data":{"song":{"itemlist":[{"mid":"0027oMO61wWi55","name":"歌曲A","singer":"歌手A"},{"mid":"0039MnYb0qxYhV","name":"歌曲B","singer":"歌手B"}]}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.musicuBase = srv.URL
	c.http = srv.Client()

	items, more, err := c.Search(context.Background(), "周杰伦", "song", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || more {
		t.Fatalf("fallback items=%d more=%v", len(items), more)
	}
	if items[0].Kind != "song" || items[0].Song == nil || items[0].Song.Mid != "0027oMO61wWi55" ||
		items[0].Song.Name != "歌曲A" || items[0].Song.Artists != "歌手A" {
		t.Fatalf("first song = %+v", items[0].Song)
	}

	items, more, err = c.Search(context.Background(), "歌单", "playlist", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || more || items[0].Kind != "playlist" || items[0].Playlist == nil {
		t.Fatalf("playlist items=%+v more=%v", items, more)
	}
	pl := items[0].Playlist
	if pl.ID != "9770306231" || pl.Name != "测试歌单" || pl.Cover != "https://img.example/pl.jpg" ||
		pl.Creator != "创建者" || pl.SongCount != 88 {
		t.Fatalf("playlist = %+v", pl)
	}

	if _, _, err := c.Search(context.Background(), "x", "album", 1); err == nil {
		t.Fatal("expected invalid type error")
	}
}
