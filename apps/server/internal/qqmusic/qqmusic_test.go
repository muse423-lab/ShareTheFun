package qqmusic

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseInput(t *testing.T) {
	cases := []struct {
		in  string
		mid string
		ok  bool
	}{
		{"002eDlpu4U223F", "002eDlpu4U223F", true},
		{"https://y.qq.com/n/ryqq_v2/songDetail/002eDlpu4U223F", "002eDlpu4U223F", true},
		{"https://y.qq.com/n/ryqq/songDetail/002eDlpu4U223F?foo=1", "002eDlpu4U223F", true},
		{"https://y.qq.com/n/yqq/song/002eDlpu4U223F.html", "002eDlpu4U223F", true},
		{"https://i.y.qq.com/v8/playsong.html?songmid=002eDlpu4U223F", "002eDlpu4U223F", true},
		{"https://music.163.com/song?id=123", "", false},
		{"", "", false},
	}
	for _, tc := range cases {
		mid, err := ParseInput(tc.in)
		if (err == nil) != tc.ok || mid != tc.mid {
			t.Fatalf("ParseInput(%q) = %q,%v want %q ok=%v", tc.in, mid, err, tc.mid, tc.ok)
		}
	}
}

func TestResolvePlayLyric(t *testing.T) {
	var playCalls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v8/fcg-bin/fcg_play_single_song.fcg":
			if r.URL.Query().Get("songmid") != "002eDlpu4U223F" {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write([]byte(`{"code":0,"data":[{"mid":"002eDlpu4U223F","name":"溯 (Reverse)feat. 马吟吟","interval":192,
        "singer":[{"name":"CORSAK胡梦周"},{"name":"马吟吟"}],
        "album":{"mid":"002yOiJ347ly2o","name":"溯 (Reverse)"},
        "pay":{"pay_play":0}}]}`))
		case "/cgi-bin/musicu.fcg":
			playCalls++
			_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"sip":["http://aqqmusic.tc.qq.com/"],
        "midurlinfo":[{"songmid":"002eDlpu4U223F","purl":"C400test.m4a?guid=10000&vkey=abc"}]}}}`))
		case "/lyric/fcgi-bin/fcg_query_lyric_new.fcg":
			_, _ = w.Write([]byte(`{"code":0,"retcode":0,"lyric":"[00:00.00]hello &amp; world"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	c.musicuBase = srv.URL
	ctx := context.Background()

	res, err := c.Resolve(ctx, "https://y.qq.com/n/ryqq_v2/songDetail/002eDlpu4U223F")
	if err != nil {
		t.Fatal(err)
	}
	if res.Kind != "song" || res.Name != "溯 (Reverse)feat. 马吟吟" || len(res.Songs) != 1 {
		t.Fatalf("resolve = %+v", res)
	}
	song := res.Songs[0]
	if song.Mid != "002eDlpu4U223F" || song.Artists != "CORSAK胡梦周 / 马吟吟" || song.Duration != 192 || song.Vip {
		t.Fatalf("song = %+v", song)
	}
	if song.Cover != "https://y.qq.com/music/photo_new/T002R300x300M000002yOiJ347ly2o.jpg" {
		t.Fatalf("cover = %q", song.Cover)
	}

	info, err := c.Play(ctx, "002eDlpu4U223F")
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://aqqmusic.tc.qq.com/C400test.m4a?guid=10000&vkey=abc" {
		t.Fatalf("play url = %q", info.URL)
	}
	if _, err := c.Play(ctx, "002eDlpu4U223F"); err != nil {
		t.Fatal(err)
	}
	if playCalls != 1 {
		t.Fatalf("expected cached play, calls=%d", playCalls)
	}
	if _, err := c.Play(ctx, "bad"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("bad mid err = %v", err)
	}

	lyric, err := c.Lyric(ctx, "002eDlpu4U223F")
	if err != nil {
		t.Fatal(err)
	}
	if lyric != "[00:00.00]hello & world" {
		t.Fatalf("lyric = %q", lyric)
	}
}

func TestParsePlaylistAndResolve(t *testing.T) {
	cases := []struct {
		in string
		id string
		ok bool
	}{
		{"9770306231", "9770306231", true},
		{"https://y.qq.com/n/ryqq_v2/playlist/9770306231", "9770306231", true},
		{"https://y.qq.com/n/ryqq/playlist/9770306231?foo=1", "9770306231", true},
		{"https://y.qq.com/portal/playlist.html?id=9770306231", "9770306231", true},
		{"https://i.y.qq.com/n2/m/share/details/taoge.html?disstid=9770306231", "9770306231", true},
		{"002eDlpu4U223F", "", false},
		{"https://y.qq.com/n/ryqq_v2/songDetail/002eDlpu4U223F", "", false},
		{"", "", false},
	}
	for _, tc := range cases {
		id, ok := ParsePlaylistID(tc.in)
		if ok != tc.ok || id != tc.id {
			t.Fatalf("ParsePlaylistID(%q) = %q,%v want %q ok=%v", tc.in, id, ok, tc.id, tc.ok)
		}
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v8/fcg-bin/fcg_v8_playlist_cp.fcg" || r.URL.Query().Get("id") != "9770306231" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{"cdlist":[{"disstid":"9770306231","dissname":"测试 QQ 歌单","logo":"http://img.example/pl.jpg","nickname":"创建者","songnum":2,
			"songlist":[
				{"mid":"002eDlpu4U223F","name":"歌曲一","interval":192,"singer":[{"name":"歌手A"},{"name":"歌手B"}],"album":{"mid":"002yOiJ347ly2o","name":"专辑一"},"pay":{"pay_play":1}},
				{"mid":"001Qu4I30eVFYb","name":"歌曲二","interval":240,"singer":[{"name":"歌手C"}],"album":{"mid":"","name":"专辑二"},"pay":{"pay_play":0}},
				{"mid":"","name":"无效歌曲","interval":0,"singer":[],"album":{"mid":"","name":""},"pay":{"pay_play":0}}
			]}]}}`))
	}))
	defer srv.Close()

	c := NewClient()
	c.apiBase = srv.URL
	res, err := c.Resolve(context.Background(), "https://y.qq.com/n/ryqq_v2/playlist/9770306231")
	if err != nil {
		t.Fatal(err)
	}
	if res.Kind != "playlist" || res.Name != "测试 QQ 歌单" || res.Creator != "创建者" || res.Total != 2 || len(res.Songs) != 2 {
		t.Fatalf("playlist resolve = %+v", res)
	}
	if res.Cover != "https://img.example/pl.jpg" {
		t.Fatalf("cover = %q", res.Cover)
	}
	first := res.Songs[0]
	if first.Mid != "002eDlpu4U223F" || first.Artists != "歌手A / 歌手B" || !first.Vip || first.Duration != 192 {
		t.Fatalf("first song = %+v", first)
	}
	if first.Cover != "https://y.qq.com/music/photo_new/T002R300x300M000002yOiJ347ly2o.jpg" {
		t.Fatalf("first cover = %q", first.Cover)
	}
	if res.Songs[1].Vip || res.Songs[1].Cover != "" {
		t.Fatalf("second song = %+v", res.Songs[1])
	}

	// A bare numeric playlist id resolves as a playlist too.
	byID, err := c.Resolve(context.Background(), "9770306231")
	if err != nil || byID.Kind != "playlist" || len(byID.Songs) != 2 {
		t.Fatalf("bare playlist id = %+v, %v", byID, err)
	}
}

func TestPlayUnplayable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/cgi-bin/musicu.fcg") {
			_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"sip":["http://aqqmusic.tc.qq.com/"],"midurlinfo":[{"songmid":"002eDlpu4U223F","purl":""}]}}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	c := NewClient()
	c.musicuBase = srv.URL
	if _, err := c.Play(context.Background(), "002eDlpu4U223F"); !errors.Is(err, ErrUnplayable) {
		t.Fatalf("err = %v", err)
	}
}

func TestLyricWithTranslation(t *testing.T) {
	lyricLRC := "[00:01.00]Hello &amp; world"
	transLRC := "[00:01.00]你好，世界"
	// QQ PlayLyricInfo with crypt=0 returns base64-encoded LRC text.
	encLyric := base64.StdEncoding.EncodeToString([]byte(lyricLRC))
	encTrans := base64.StdEncoding.EncodeToString([]byte(transLRC))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cgi-bin/musicu.fcg" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"lyric":"` + encLyric + `","trans":"` + encTrans + `"}}}`))
	}))
	defer srv.Close()
	c := NewClient()
	c.musicuBase = srv.URL
	orig, trans, err := c.LyricWithTranslation(context.Background(), "0041gObR2QG98x")
	if err != nil {
		t.Fatal(err)
	}
	if orig != "[00:01.00]Hello & world" || trans != "[00:01.00]你好，世界" {
		t.Fatalf("lyric = %q / %q", orig, trans)
	}
}
