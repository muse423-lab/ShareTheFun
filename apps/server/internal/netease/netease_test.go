package netease

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestParseInput(t *testing.T) {
	cases := []struct {
		in   string
		kind string
		id   int64
		ok   bool
	}{
		{"3454672066", "song", 3454672066, true},
		{"https://music.163.com/song?id=3454672066", "song", 3454672066, true},
		{"https://music.163.com/#/song?id=3454672066&userid=1", "song", 3454672066, true},
		{"song?id=3454672066", "song", 3454672066, true},
		{"https://music.163.com/playlist?id=652762973", "playlist", 652762973, true},
		{"https://music.163.com/#/playlist?id=652762973", "playlist", 652762973, true},
		{"playlist?id=652762973", "playlist", 652762973, true},
		{"https://y.music.163.com/m/playlist?id=652762973", "playlist", 652762973, true},
		{"https://music.163.com/playlist/652762973", "playlist", 652762973, true},
		{"https://music.163.com/song/3454672066", "song", 3454672066, true},
		{"https://example.com/foo", "", 0, false},
		{"", "", 0, false},
	}
	for _, tc := range cases {
		kind, id, err := ParseInput(tc.in)
		if (err == nil) != tc.ok || kind != tc.kind || id != tc.id {
			t.Fatalf("ParseInput(%q) = %q,%d,%v want %q,%d ok=%v", tc.in, kind, id, err, tc.kind, tc.id, tc.ok)
		}
	}
}

func TestResolveSongAndPlaylist(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v3/song/detail":
			c := r.URL.Query().Get("c")
			if strings.Contains(c, "3454672066") {
				_, _ = w.Write([]byte(`{"code":200,"songs":[{"id":3454672066,"name":"沙尘式的拥抱","fee":8,"dt":253660,"ar":[{"name":"KIAH"}],"al":{"name":"沙尘式的拥抱","picUrl":"http://img/a.jpg"}}]}`))
			} else if strings.Contains(c, "652762973") {
				// No song with this id: bare-id resolution should fall back to the playlist.
				_, _ = w.Write([]byte(`{"code":200,"songs":[]}`))
			} else {
				_, _ = w.Write([]byte(`{"code":200,"songs":[
                  {"id":101,"name":"Song A","fee":8,"dt":200000,"ar":[{"name":"A1"},{"name":"A2"}],"al":{"name":"Alb","picUrl":"http://img/a.jpg"}},
                  {"id":102,"name":"VIP B","fee":1,"dt":180000,"ar":[{"name":"B"}],"al":{"name":"Alb2","picUrl":"http://img/b.jpg"}}
                ]}`))
			}
		case "/api/v6/playlist/detail":
			_, _ = w.Write([]byte(`{"code":200,"playlist":{"id":652762973,"name":"测试歌单","coverImgUrl":"http://img/p.jpg","trackCount":2,"creator":{"nickname":"mayuko"},"trackIds":[{"id":101},{"id":102}],"tracks":[]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()

	song, err := c.Resolve(ctx, "3454672066")
	if err != nil {
		t.Fatal(err)
	}
	if song.Kind != "song" || song.Name != "沙尘式的拥抱" || len(song.Songs) != 1 {
		t.Fatalf("song resolve: %+v", song)
	}
	s := song.Songs[0]
	if s.Artists != "KIAH" || s.Duration != 253.66 || !s.Playable || s.Vip || s.Cover != "https://img/a.jpg" {
		t.Fatalf("song fields: %+v", s)
	}

	pl, err := c.Resolve(ctx, "https://music.163.com/playlist?id=652762973")
	if err != nil {
		t.Fatal(err)
	}
	if pl.Kind != "playlist" || pl.Name != "测试歌单" || pl.Total != 2 || len(pl.Songs) != 2 {
		t.Fatalf("playlist resolve: %+v", pl)
	}
	if pl.Songs[0].Artists != "A1 / A2" || !pl.Songs[0].Playable || pl.Songs[0].Vip {
		t.Fatalf("playlist song 0: %+v", pl.Songs[0])
	}
	if pl.Songs[1].Playable || !pl.Songs[1].Vip {
		t.Fatalf("VIP song must be vip and unplayable: %+v", pl.Songs[1])
	}

	// Bare playlist id falls back to playlist resolution when no song matches.
	byID, err := c.Resolve(ctx, "652762973")
	if err != nil {
		t.Fatalf("bare playlist id: %v", err)
	}
	if byID.Kind != "playlist" || byID.Name != "测试歌单" || len(byID.Songs) != 2 {
		t.Fatalf("bare playlist id resolved wrong: %+v", byID)
	}
}

func TestPlayCachingAndFallbackAndLyric(t *testing.T) {
	var enhanceCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/song/enhance/player/url":
			enhanceCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			if strings.Contains(r.URL.Query().Get("ids"), "999") {
				_, _ = w.Write([]byte(`{"code":200,"data":[{"id":999,"url":null,"code":-110,"br":0}]}`))
			} else {
				_, _ = w.Write([]byte(`{"code":200,"data":[{"id":111,"url":"https://cdn.example/song.mp3","code":200,"br":320000,"type":"mp3"}]}`))
			}
		case "/song/media/outer/url":
			http.Redirect(w, r, "https://cdn.example/128.mp3", http.StatusFound)
		case "/api/song/lyric":
			_, _ = w.Write([]byte(`{"code":200,"lrc":{"lyric":"[00:01.00]hello &amp; world"},"tlyric":{"lyric":"[00:01.00]你好"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	ctx := context.Background()
	info, err := c.Play(ctx, 111)
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://cdn.example/song.mp3" || info.Bitrate != 320000 {
		t.Fatalf("play info: %+v", info)
	}
	if _, err := c.Play(ctx, 111); err != nil {
		t.Fatal(err)
	}
	if enhanceCalls.Load() != 1 {
		t.Fatalf("expected cached play result, calls=%d", enhanceCalls.Load())
	}
	// No URL from the enhanced endpoint -> outer 128kbps fallback.
	fallback, err := c.Play(ctx, 999)
	if err != nil {
		t.Fatal(err)
	}
	if fallback.URL != "https://cdn.example/128.mp3" || fallback.Bitrate != 128000 {
		t.Fatalf("fallback info: %+v", fallback)
	}
	lyric, err := c.Lyric(ctx, 111)
	if err != nil || lyric != "[00:01.00]hello &amp; world" {
		t.Fatalf("lyric = %q, err=%v", lyric, err)
	}
	orig, trans, err := c.LyricWithTranslation(ctx, 111)
	if err != nil || orig != "[00:01.00]hello &amp; world" || trans != "[00:01.00]你好" {
		t.Fatalf("lyric translation = %q / %q, err=%v", orig, trans, err)
	}
}
