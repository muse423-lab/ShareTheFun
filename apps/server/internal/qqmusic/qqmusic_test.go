package qqmusic

import (
	"context"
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
