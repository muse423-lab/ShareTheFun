package storage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPathAndMediaHelpers(t *testing.T) {
	if got, err := NormalizePath("Music//Album/Song.mp3"); err != nil || got != "Music/Album/Song.mp3" {
		t.Fatalf("NormalizePath = %q, %v", got, err)
	}
	for _, bad := range []string{"../secret.mp3", "Music/../secret.mp3"} {
		if _, err := NormalizePath(bad); err == nil {
			t.Fatalf("expected traversal rejection for %q", bad)
		}
	}
	if got := JoinPath("root", "a/b"); got != "root/a/b" {
		t.Fatalf("JoinPath = %q", got)
	}
	if got := ParentPath("a/b/c.mp3"); got != "a/b" {
		t.Fatalf("ParentPath = %q", got)
	}
	cases := map[string]string{
		"a.mp3": "audio", "a.FLAC": "audio", "a.lrc": "lyric",
		"a.mp4": "vod", "a.flv": "vod", "a.m3u8": "", "a.txt": "",
	}
	for name, want := range cases {
		if got := MediaTypeForPath(name); got != want {
			t.Fatalf("MediaTypeForPath(%q) = %q want %q", name, got, want)
		}
	}
	if !MediaTypeMatches("audio", "x.mp3") || MediaTypeMatches("vod", "x.mp3") {
		t.Fatal("MediaTypeMatches mismatch")
	}
}

func TestWebDAVListAndOpen(t *testing.T) {
	var sawAuth bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "alice" || pass != "secret" {
			http.Error(w, "auth", http.StatusUnauthorized)
			return
		}
		sawAuth = true
		switch {
		case r.Method == "PROPFIND" && strings.HasPrefix(r.URL.Path, "/dav/root"):
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusMultiStatus)
			_, _ = w.Write([]byte(`<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response><d:href>/dav/root/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
  <d:response><d:href>/dav/root/Album/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
  <d:response><d:href>/dav/root/Song%20A.mp3</d:href><d:propstat><d:prop><d:getcontentlength>1234</d:getcontentlength><d:getlastmodified>Mon, 02 Jan 2006 15:04:05 GMT</d:getlastmodified><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
</d:multistatus>`))
		case r.Method == http.MethodGet && r.URL.Path == "/dav/root/Song A.mp3":
			if r.Header.Get("Range") != "bytes=0-3" {
				http.Error(w, "missing range", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Header().Set("Content-Range", "bytes 0-3/1234")
			w.Header().Set("Accept-Ranges", "bytes")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("ID3x"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	s := New()
	cfg := Config{
		Kind: KindWebDAV, Endpoint: srv.URL + "/dav", RootPath: "root",
		Credentials: Credentials{Username: "alice", Password: "secret"},
	}
	entries, err := s.List(context.Background(), cfg, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("entries = %+v", entries)
	}
	if entries[0].Name != "Album" || !entries[0].IsDir || entries[0].Path != "Album" {
		t.Fatalf("dir entry = %+v", entries[0])
	}
	if entries[1].Name != "Song A.mp3" || entries[1].IsDir || entries[1].Size != 1234 || entries[1].Path != "Song A.mp3" {
		t.Fatalf("file entry = %+v", entries[1])
	}
	stream, err := s.Open(context.Background(), cfg, "Song A.mp3", "bytes=0-3")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	body, _ := io.ReadAll(stream.Body)
	if stream.StatusCode != http.StatusPartialContent || string(body) != "ID3x" || stream.ContentRange != "bytes 0-3/1234" {
		t.Fatalf("stream = %+v body=%q", stream, body)
	}
	if !sawAuth {
		t.Fatal("basic auth not sent")
	}
	for _, errCase := range []struct {
		redirect bool
		want     error
	}{
		{false, nil},
	} {
		_ = errCase
	}
}

func TestWebDAVErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch strings.TrimSuffix(r.URL.Path, "/") {
		case "/missing":
			http.NotFound(w, r)
		case "/forbidden":
			http.Error(w, "no", http.StatusForbidden)
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer srv.Close()
	s := New()
	for path, want := range map[string]error{
		"missing":   ErrNotFound,
		"forbidden": ErrPermission,
		"broken":    ErrUpstream,
	} {
		_, err := s.List(context.Background(), Config{Kind: KindWebDAV, Endpoint: srv.URL}, path)
		if !errors.Is(err, want) {
			t.Fatalf("path %s err = %v want %v", path, err, want)
		}
	}
}

func TestOpenListLoginListAndOpen(t *testing.T) {
	var loginCalls int
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/auth/login":
			loginCalls++
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["username"] != "bob" || body["password"] != "pw" {
				_, _ = w.Write([]byte(`{"code":403,"message":"bad credentials"}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":200,"message":"success","data":{"token":"TOKEN1"}}`))
		case "/api/fs/list":
			if r.Header.Get("Authorization") != "TOKEN1" {
				_, _ = w.Write([]byte(`{"code":401,"message":"unauthorized"}`))
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["path"] != "/Music/Album" {
				_, _ = w.Write([]byte(`{"code":500,"message":"object not found"}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":200,"data":{"content":[{"name":"Movie.mp4","size":99,"is_dir":false,"modified":"2024-05-01T10:00:00Z"},{"name":"Sub","size":0,"is_dir":true,"modified":""}]}}`))
		case "/api/fs/get":
			if r.Header.Get("Authorization") != "TOKEN1" {
				_, _ = w.Write([]byte(`{"code":401,"message":"unauthorized"}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":200,"data":{"name":"Movie.mp4","is_dir":false,"raw_url":"` + srv.URL + `/d/Music/Album/Movie.mp4?sign=x"}}`))
		case "/d/Music/Album/Movie.mp4":
			if r.Header.Get("Range") != "bytes=10-12" || r.Header.Get("Authorization") != "TOKEN1" {
				http.Error(w, "bad headers", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", "3")
			w.Header().Set("Content-Range", "bytes 10-12/99")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("abc"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	s := New()
	cfg := Config{
		Kind: KindOpenList, Endpoint: srv.URL, RootPath: "/Music",
		Credentials: Credentials{Username: "bob", Password: "pw"},
	}
	entries, err := s.List(context.Background(), cfg, "Album")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 || entries[0].Name != "Movie.mp4" || entries[0].Size != 99 || entries[0].Path != "Album/Movie.mp4" ||
		!entries[1].IsDir || entries[1].Path != "Album/Sub" {
		t.Fatalf("entries = %+v", entries)
	}
	// Token is cached across calls.
	stream, err := s.Open(context.Background(), cfg, "Album/Movie.mp4", "bytes=10-12")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if string(body) != "abc" || stream.StatusCode != http.StatusPartialContent {
		t.Fatalf("stream = %+v body=%q", stream, body)
	}
	if loginCalls != 1 {
		t.Fatalf("loginCalls = %d", loginCalls)
	}
	if _, err := s.List(context.Background(), cfg, "Missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing err = %v", err)
	}
}

func TestMinIOConfigValidationAndDirectURL(t *testing.T) {
	s := New()
	if _, err := s.List(context.Background(), Config{Kind: KindMinIO}, ""); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("missing config err = %v", err)
	}
	url, ok := s.DirectURL(context.Background(), Config{
		Kind: KindWebDAV, PublicBaseURL: "https://cdn.example/files", RootPath: "root",
	}, "Album/Song A.mp3")
	if !ok || url != "https://cdn.example/files/root/Album/Song%20A.mp3" {
		t.Fatalf("direct url = %q ok=%v", url, ok)
	}
	if _, ok := s.DirectURL(context.Background(), Config{Kind: KindOpenList}, "a.mp3"); ok {
		t.Fatal("openlist without public base must not be direct")
	}
}
