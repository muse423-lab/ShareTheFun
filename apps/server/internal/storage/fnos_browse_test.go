package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"unicode/utf8"
)

func entryByPath(entries []Entry, path string) (Entry, bool) {
	for _, e := range entries {
		if e.Path == path {
			return e, true
		}
	}
	return Entry{}, false
}

func pathsOf(entries []Entry) map[string]Entry {
	out := make(map[string]Entry, len(entries))
	for _, e := range entries {
		out[e.Path] = e
	}
	return out
}

func TestFnosWatchBrowseAndBreadcrumbs(t *testing.T) {
	srv, _ := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	libs, err := svc.ListCategory(ctx, cfg, "", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(libs) != 5 {
		t.Fatalf("library count = %d, want 5: %+v", len(libs), libs)
	}
	byPath := pathsOf(libs)
	if e, ok := byPath["vlib/lib-movies"]; !ok || e.Name != "电影库" || !e.IsDir || e.ItemType != "library" || !e.HasThumbnail {
		t.Fatalf("lib-movies entry = %+v ok=%v", e, ok)
	}
	if e, ok := byPath["vlib/lib-empty"]; !ok || e.Name != "媒体库" || e.HasThumbnail {
		t.Fatalf("empty library entry = %+v ok=%v", e, ok)
	}

	root, err := svc.ListCategory(ctx, cfg, "vlib/lib-movies", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(root) != 5 {
		t.Fatalf("lib-movies entries = %d (%+v)", len(root), root)
	}
	rootByPath := pathsOf(root)
	movie, ok := rootByPath["vplay/movie1"]
	if !ok || movie.Name != "示例电影" || movie.IsDir || movie.MediaType != "vod" ||
		movie.ItemType != "movie" || movie.Duration != 7200 || !movie.HasThumbnail ||
		movie.Size != 12345 || movie.Container != "mp4" {
		t.Fatalf("movie entry = %+v", movie)
	}
	video, ok := rootByPath["vplay/video1"]
	if !ok || video.ItemType != "video" || video.Duration != 65 || video.Container != "webm" || video.Size != 500 {
		t.Fatalf("video entry = %+v", video)
	}
	if e, ok := rootByPath["vdir/lib-movies/dir1"]; !ok || !e.IsDir || e.ItemType != "folder" || e.Name != "目录A" || !e.HasThumbnail {
		t.Fatalf("dir entry = %+v", e)
	}
	if e, ok := rootByPath["vdir/lib-movies/series-1"]; !ok || !e.IsDir || e.ItemType != "series" || e.Name != "示例剧" {
		t.Fatalf("series entry = %+v", e)
	}
	if _, ok := rootByPath["vdir/lib-movies/series-long"]; !ok {
		t.Fatal("series-long missing")
	}
	if len(rootByPath) != len(root) {
		t.Fatalf("duplicate entry paths: %+v", root)
	}

	seasons, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/series-1", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(seasons) != 2 {
		t.Fatalf("seasons = %+v", seasons)
	}
	seasonByPath := pathsOf(seasons)
	if e, ok := seasonByPath["vdir/lib-movies/series-1/season-1"]; !ok || !e.IsDir || e.ItemType != "season" || e.Name != "第 1 季" || !e.HasThumbnail {
		t.Fatalf("season1 = %+v", e)
	}
	if e, ok := seasonByPath["vdir/lib-movies/series-1/season-2"]; !ok || e.Name != "第2季" {
		t.Fatalf("season2 = %+v", e)
	}

	eps1, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/series-1/season-1", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(eps1) != 4 {
		t.Fatalf("season1 episodes = %+v", eps1)
	}
	ep1, ok := entryByPath(eps1, "vplay/ep-1")
	if !ok || ep1.Name != "示例剧 第1集" || ep1.Duration != 2700 || ep1.ItemType != "episode" ||
		ep1.MediaType != "vod" || !ep1.HasThumbnail || ep1.DisplayPath != "示例剧 · 第 1 季" {
		t.Fatalf("ep-1 = %+v", ep1)
	}
	if e, ok := entryByPath(eps1, "vplay/ep-2"); !ok || e.Name != "示例剧 第2集" {
		t.Fatalf("ep-2 = %+v", e)
	}
	if e, ok := entryByPath(eps1, "vplay/ep-10"); !ok || e.Name != "示例剧 第10集" {
		t.Fatalf("ep-10 = %+v", e)
	}
	if e, ok := entryByPath(eps1, "vplay/ep-noseason"); !ok || e.Name != "示例剧 第3集" {
		t.Fatalf("ep-noseason = %+v", e)
	}

	eps2, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/series-1/season-2", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if e, ok := entryByPath(eps2, "vplay/ep-s2-1"); !ok || e.Name != "示例剧 S02E01" {
		t.Fatalf("season2 episode = %+v", e)
	}

	longSeasons, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/series-long", "watch")
	if err != nil {
		t.Fatal(err)
	}
	longSeason1 := ""
	for _, e := range longSeasons {
		if e.ItemType == "season" && e.Name == "第 1 季" {
			longSeason1 = e.Path
		}
	}
	if longSeason1 == "" {
		t.Fatalf("long series seasons = %+v", longSeasons)
	}
	longEps, err := svc.ListCategory(ctx, cfg, longSeason1, "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(longEps) != 1 {
		t.Fatalf("long episodes = %+v", longEps)
	}
	longName := longEps[0].Name
	if utf8.RuneCountInString(longName) > 80 || !strings.Contains(longName, "第2集") {
		t.Fatalf("long episode name = %q (runes=%d)", longName, utf8.RuneCountInString(longName))
	}
	longSeason2 := ""
	for _, e := range longSeasons {
		if e.ItemType == "season" && e.Name == "第 2 季" {
			longSeason2 = e.Path
		}
	}
	longEps2, err := svc.ListCategory(ctx, cfg, longSeason2, "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(longEps2) != 1 || utf8.RuneCountInString(longEps2[0].Name) > 80 || !strings.Contains(longEps2[0].Name, "S02E01") {
		t.Fatalf("long season2 episode name = %+v", longEps2)
	}

	dirEntries, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/dir1", "watch")
	if err != nil {
		t.Fatal(err)
	}
	dirByPath := pathsOf(dirEntries)
	if len(dirEntries) != 5 {
		t.Fatalf("dir1 entries = %d (%+v)", len(dirEntries), dirEntries)
	}
	if e, ok := dirByPath["vdir/lib-movies/dir1/dir-nested"]; !ok || !e.IsDir || e.ItemType != "folder" || e.Name != "子目录" {
		t.Fatalf("nested dir = %+v", e)
	}
	if e, ok := dirByPath["vplay/nested-movie"]; !ok || e.ItemType != "movie" || e.Duration != 5400 || e.Container != "mkv" {
		t.Fatalf("nested movie = %+v", e)
	}
	if e, ok := dirByPath["vdir/lib-movies/dir1/nested-series"]; !ok || e.ItemType != "series" || e.Name != "目录剧集" {
		t.Fatalf("nested series = %+v", e)
	}
	if e, ok := dirByPath["vplay/nested-video"]; !ok || e.ItemType != "video" || e.Duration != 30 {
		t.Fatalf("nested video = %+v", e)
	}
	if e, ok := dirByPath["vplay/nested-episode"]; !ok || e.ItemType != "episode" || e.Name != "目录剧集 第1集" {
		t.Fatalf("nested episode = %+v", e)
	}
	if _, ok := dirByPath["vdir/lib-movies/dir1/dir-unknown"]; ok {
		t.Fatal("unknown directory child should be ignored")
	}

	deep, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/dir1/dir-nested", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if e, ok := entryByPath(deep, "vplay/deep-movie"); !ok || e.ItemType != "movie" || e.Duration != 3600 {
		t.Fatalf("deep movie = %+v", e)
	}

	nestedSeasons, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/dir1/nested-series", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(nestedSeasons) != 1 || nestedSeasons[0].ItemType != "season" {
		t.Fatalf("nested seasons = %+v", nestedSeasons)
	}
	nestedEps, err := svc.ListCategory(ctx, cfg, nestedSeasons[0].Path, "watch")
	if err != nil {
		t.Fatal(err)
	}
	if e, ok := entryByPath(nestedEps, "vplay/ep-nested-1"); !ok || e.Name != "目录剧集 第1集" {
		t.Fatalf("nested episode fallback series = %+v", e)
	}

	empty, err := svc.ListCategory(ctx, cfg, "vlib/lib-empty", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(empty) != 0 {
		t.Fatalf("empty library entries = %+v", empty)
	}
	big, err := svc.ListCategory(ctx, cfg, "vlib/lib-big", "watch")
	if err != nil {
		t.Fatal(err)
	}
	if len(big) != 55 {
		t.Fatalf("big library entries = %d, want 55", len(big))
	}

	if _, err := svc.ListCategory(ctx, cfg, "vlib/lib-missing", "watch"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing library err = %v, want ErrNotFound", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/missing-item", "watch"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing item err = %v, want ErrNotFound", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/movie1", "watch"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("playable vdir err = %v, want ErrInvalidPath", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "watch"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("cross-category err = %v, want ErrInvalidPath", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vplay/movie1", "watch"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("listing playable path err = %v, want ErrInvalidPath", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vlib/bad$id", "watch"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("bad guid err = %v, want ErrInvalidPath", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "", "other"); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("bad category err = %v, want ErrInvalidConfig", err)
	}

	crumbs, err := svc.Breadcrumbs(ctx, cfg, "")
	if err != nil || len(crumbs) != 0 {
		t.Fatalf("root breadcrumbs = %+v err=%v", crumbs, err)
	}
	crumbs, err = svc.Breadcrumbs(ctx, cfg, "vlib/lib-movies")
	if err != nil || len(crumbs) != 1 || crumbs[0].Name != "电影库" || crumbs[0].Path != "vlib/lib-movies" {
		t.Fatalf("vlib breadcrumbs = %+v err=%v", crumbs, err)
	}
	crumbs, err = svc.Breadcrumbs(ctx, cfg, "vdir/lib-movies/series-1/season-1")
	if err != nil || len(crumbs) != 3 {
		t.Fatalf("vdir breadcrumbs = %+v err=%v", crumbs, err)
	}
	wantCrumbs := []Breadcrumb{
		{Name: "电影库", Path: "vlib/lib-movies"},
		{Name: "示例剧", Path: "vdir/lib-movies/series-1"},
		{Name: "第 1 季", Path: "vdir/lib-movies/series-1/season-1"},
	}
	for i, want := range wantCrumbs {
		if crumbs[i] != want {
			t.Fatalf("crumb[%d] = %+v, want %+v", i, crumbs[i], want)
		}
	}
}

func TestFnosWatchSearch(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	results, hasMore, err := svc.SearchMedia(ctx, cfg, "示例", "watch", 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore {
		t.Fatal("hasMore should be false for 8 results at limit 50")
	}
	if len(results) != 8 {
		t.Fatalf("results = %d (%+v)", len(results), results)
	}
	byPath := pathsOf(results)
	for _, want := range []string{"vplay/movie1", "vplay/video1", "vplay/episode-direct", "vplay/ep-1", "vplay/ep-2", "vplay/ep-10", "vplay/ep-noseason", "vplay/ep-s2-1"} {
		if _, ok := byPath[want]; !ok {
			t.Fatalf("missing search result %s in %+v", want, results)
		}
	}
	for _, e := range results {
		if e.IsDir || e.MediaType != "vod" || !strings.HasPrefix(e.Path, "vplay/") {
			t.Fatalf("non-playable search result: %+v", e)
		}
	}
	if e := byPath["vplay/movie1"]; e.Duration != 7200 || e.ItemType != "movie" {
		t.Fatalf("movie search result = %+v", e)
	}
	if e := byPath["vplay/ep-1"]; e.Name != "示例剧 第1集" {
		t.Fatalf("episode search name = %q", e.Name)
	}
	if e := byPath["vplay/ep-s2-1"]; e.Name != "示例剧 S02E01" {
		t.Fatalf("season2 search name = %q", e.Name)
	}

	page, hasMore, err := svc.SearchMedia(ctx, cfg, "大库", "watch", 1, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 2 || !hasMore {
		t.Fatalf("page len=%d hasMore=%v", len(page), hasMore)
	}
	last, hasMore, err := svc.SearchMedia(ctx, cfg, "大库", "watch", 54, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(last) != 1 || hasMore {
		t.Fatalf("last page len=%d hasMore=%v", len(last), hasMore)
	}
	empty, hasMore, err := svc.SearchMedia(ctx, cfg, "大库", "watch", 200, 2)
	if err != nil || len(empty) != 0 || hasMore {
		t.Fatalf("offset cap result len=%d hasMore=%v err=%v", len(empty), hasMore, err)
	}
	none, hasMore, err := svc.SearchMedia(ctx, cfg, "完全不存在", "watch", 0, 50)
	if err != nil || len(none) != 0 || hasMore {
		t.Fatalf("empty search len=%d hasMore=%v err=%v", len(none), hasMore, err)
	}

	mock.setVideoRejectAll(true)
	if _, _, err := svc.SearchMedia(ctx, cfg, "示例", "watch", 0, 50); !errors.Is(err, ErrPermission) {
		t.Fatalf("auth failure search err = %v, want ErrPermission", err)
	}
	mock.setVideoRejectAll(false)
	if _, _, err := svc.SearchMedia(ctx, cfg, "示例", "badcat", 0, 50); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("bad category err = %v, want ErrInvalidConfig", err)
	}
}

func TestFnosWatchImages(t *testing.T) {
	srv, _ := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	// Populate metadata cache via browsing.
	if _, err := svc.ListCategory(ctx, cfg, "vlib/lib-movies", "watch"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vdir/lib-movies/series-1", "watch"); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		path string
		data string
		ct   string
	}{
		{"vlib/lib-movies", "WEBP-LIB", "image/webp"},
		{"vplay/movie1", "WEBP-MOVIE1", "image/webp"},
		{"vdir/lib-movies/series-1/season-1", "WEBP-SEASON1", "image/webp"},
		{"vdir/lib-movies/dir1", "WEBP-DIR1", "image/webp"},
	}
	for _, tc := range cases {
		img, contentType, err := svc.FetchImage(ctx, cfg, tc.path, 160)
		if err != nil {
			t.Fatalf("FetchImage(%s): %v", tc.path, err)
		}
		if string(img) != tc.data || contentType != tc.ct {
			t.Fatalf("FetchImage(%s) = %q %q, want %q %q", tc.path, img, contentType, tc.data, tc.ct)
		}
	}

	// Missing poster, missing item and non-image responses.
	if _, _, err := svc.FetchImage(ctx, cfg, "vplay/ep-2", 160); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ep-2 poster err = %v, want ErrNotFound", err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "vplay/unknown-item", 160); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown poster err = %v, want ErrNotFound", err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "vplay/movie-text", 160); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-image response err = %v, want ErrNotFound", err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "bogus/x", 160); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("invalid path err = %v, want ErrInvalidConfig", err)
	}
}

func TestFnosWatchStreamAndUnsupportedMedia(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	stream, err := svc.Open(ctx, cfg, "vplay/movie1", "bytes=0-3")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.StatusCode != 206 || string(body) != "0123" ||
		stream.ContentRange != "bytes 0-3/10" || stream.AcceptRanges != "bytes" ||
		stream.ContentType != "video/mp4" || stream.Size != 4 || stream.Name != "movie1.mp4" {
		t.Fatalf("range stream = %+v body=%q", stream, body)
	}

	stream, err = svc.Open(ctx, cfg, "vplay/movie1", "")
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.StatusCode != 200 || string(body) != "0123456789" || stream.ContentType != "video/mp4" || stream.Size != 10 {
		t.Fatalf("full stream = %+v body=%q", stream, body)
	}

	stream, err = svc.Open(ctx, cfg, "vplay/ep-1", "bytes=0-3")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.ContentType != "video/x-matroska" {
		t.Fatalf("mkv content type = %q", stream.ContentType)
	}

	stream, err = svc.Open(ctx, cfg, "vplay/video1", "")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.ContentType != "video/webm" {
		t.Fatalf("webm content type = %q", stream.ContentType)
	}

	stream, err = svc.Open(ctx, cfg, "vplay/movie1", "bytes=100-200")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.StatusCode != 416 || stream.ContentRange != "bytes */10" {
		t.Fatalf("416 stream = %+v", stream)
	}

	if _, err := svc.Open(ctx, cfg, "vplay/movie-404", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing media err = %v, want ErrNotFound", err)
	}
	if _, err := svc.Open(ctx, cfg, "vplay/no-such-item", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing play info err = %v, want ErrNotFound", err)
	}
	if _, err := svc.Open(ctx, cfg, "vdir/lib-movies/dir1", ""); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("invalid stream path err = %v, want ErrInvalidConfig", err)
	}
	beforeLyric := len(mock.requestLog())
	if _, err := svc.FetchLyrics(ctx, cfg, "mtrack/track-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("fnos lyrics err = %v, want ErrNotFound", err)
	}
	afterLyric := mock.requestLog()
	if len(afterLyric) != beforeLyric {
		t.Fatalf("FetchLyrics should not call upstream: %v", afterLyric[beforeLyric:])
	}
	if _, ok := svc.DirectURL(ctx, cfg, "mtrack/track-1"); ok {
		t.Fatal("fnos audio DirectURL must be unavailable")
	}
	if _, err := svc.OpenHLSMaster(ctx, cfg, "vplay/movie1"); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("fnos HLS master err = %v, want ErrInvalidConfig", err)
	}
	if _, err := svc.OpenHLSAsset(ctx, cfg, srv.URL+"/v/api/v1/media/range/media-movie1", ""); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("fnos HLS asset err = %v, want ErrInvalidConfig", err)
	}
}

func TestFnosMusicBrowseImagesAndSearch(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	root, err := svc.ListCategory(ctx, cfg, "", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(root) != 3 {
		t.Fatalf("music root = %+v", root)
	}
	rootByPath := pathsOf(root)
	for path, name := range map[string]string{"mroot/songs": "歌曲", "mroot/albums": "专辑", "mroot/playlists": "歌单"} {
		e, ok := rootByPath[path]
		if !ok || e.Name != name || !e.IsDir || e.ItemType != "folder" {
			t.Fatalf("root child %s = %+v ok=%v", path, e, ok)
		}
	}

	tracks, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(tracks) != 5 {
		t.Fatalf("tracks = %d (%+v)", len(tracks), tracks)
	}
	trackByPath := pathsOf(tracks)
	t1, ok := trackByPath["mtrack/track-1"]
	if !ok || t1.Name != "歌曲一" || t1.IsDir || t1.MediaType != "audio" || t1.ItemType != "audio" ||
		t1.Artist != "艺人甲 / 艺人乙" || t1.Album != "专辑一" || t1.Duration != 210 ||
		!t1.HasThumbnail || t1.DisplayPath != "艺人甲 / 艺人乙 · 专辑一" ||
		t1.Container != "mp3" || t1.Size != 1234 {
		t.Fatalf("track-1 = %+v", t1)
	}
	t2, ok := trackByPath["mtrack/track-2"]
	if !ok || t2.Name != "未命名歌曲" || t2.Artist != "单人歌手" || t2.Album != "专辑一" ||
		t2.Duration != 0 || t2.HasThumbnail || t2.Container != "flac" {
		t.Fatalf("track-2 = %+v", t2)
	}
	t3, ok := trackByPath["mtrack/track-3"]
	if !ok || utf8.RuneCountInString(t3.Name) != 80 || t3.Artist != "A / B" || t3.Album != "专辑二" ||
		t3.Duration != 300.5 || !t3.HasThumbnail || t3.Container != "wav" {
		t.Fatalf("track-3 = %+v", t3)
	}

	albums, err := svc.ListCategory(ctx, cfg, "mroot/albums", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(albums) != 3 {
		t.Fatalf("albums = %+v", albums)
	}
	albumByPath := pathsOf(albums)
	if e, ok := albumByPath["malbum/album-1"]; !ok || !e.IsDir || e.ItemType != "musicAlbum" || e.Name != "专辑一" || !e.HasThumbnail {
		t.Fatalf("album-1 = %+v", e)
	}
	if e, ok := albumByPath["malbum/album-empty"]; !ok || e.Name != "空专辑" || e.HasThumbnail {
		t.Fatalf("album-empty = %+v", e)
	}

	playlists, err := svc.ListCategory(ctx, cfg, "mroot/playlists", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(playlists) != 3 {
		t.Fatalf("playlists = %+v", playlists)
	}
	playlistByPath := pathsOf(playlists)
	if e, ok := playlistByPath["mplaylist/playlist-1"]; !ok || !e.IsDir || e.ItemType != "musicPlaylist" || e.Name != "我的歌单" || !e.HasThumbnail {
		t.Fatalf("playlist-1 = %+v", e)
	}
	if e, ok := playlistByPath["mplaylist/playlist-empty"]; !ok || e.Name != "空歌单" || e.HasThumbnail {
		t.Fatalf("playlist-empty = %+v", e)
	}

	albumSongs, err := svc.ListCategory(ctx, cfg, "malbum/album-1", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(albumSongs) != 3 {
		t.Fatalf("album-1 songs = %+v", albumSongs)
	}
	albumSongByPath := pathsOf(albumSongs)
	if _, ok := albumSongByPath["mtrack/track-5"]; !ok {
		t.Fatalf("album-1 missing track-5: %+v", albumSongs)
	}
	album2Songs, err := svc.ListCategory(ctx, cfg, "malbum/album-2", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := pathsOf(album2Songs)["mtrack/track-5"]; !ok {
		t.Fatalf("album-2 should overlap track-5 for scan dedup: %+v", album2Songs)
	}
	emptyAlbum, err := svc.ListCategory(ctx, cfg, "malbum/album-empty", "listen")
	if err != nil || len(emptyAlbum) != 0 {
		t.Fatalf("empty album = %+v err=%v", emptyAlbum, err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "malbum/missing-album", "listen"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing album err = %v", err)
	}

	playlistSongs, err := svc.ListCategory(ctx, cfg, "mplaylist/playlist-1", "listen")
	if err != nil {
		t.Fatal(err)
	}
	if len(playlistSongs) != 2 {
		t.Fatalf("playlist-1 songs = %+v", playlistSongs)
	}
	emptyPlaylist, err := svc.ListCategory(ctx, cfg, "mplaylist/playlist-empty", "listen")
	if err != nil || len(emptyPlaylist) != 0 {
		t.Fatalf("empty playlist = %+v err=%v", emptyPlaylist, err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "mplaylist/missing-playlist", "listen"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing playlist err = %v", err)
	}

	// Invalid / cross-category music paths.
	if _, err := svc.ListCategory(ctx, cfg, "mroot/unknown", "listen"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("bad mroot err = %v", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "mtrack/track-1", "listen"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("list mtrack err = %v", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "vlib/lib-movies", "listen"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("cross category err = %v", err)
	}
	if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "watch"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("cross category watch err = %v", err)
	}

	crumbs, err := svc.Breadcrumbs(ctx, cfg, "mroot/songs")
	if err != nil || len(crumbs) != 1 || crumbs[0] != (Breadcrumb{Name: "歌曲", Path: "mroot/songs"}) {
		t.Fatalf("mroot breadcrumbs = %+v err=%v", crumbs, err)
	}
	crumbs, err = svc.Breadcrumbs(ctx, cfg, "malbum/album-1")
	if err != nil || len(crumbs) != 2 || crumbs[0] != (Breadcrumb{Name: "专辑", Path: "mroot/albums"}) ||
		crumbs[1] != (Breadcrumb{Name: "专辑一", Path: "malbum/album-1"}) {
		t.Fatalf("album breadcrumbs = %+v err=%v", crumbs, err)
	}
	crumbs, err = svc.Breadcrumbs(ctx, cfg, "mplaylist/playlist-1")
	if err != nil || len(crumbs) != 2 || crumbs[0] != (Breadcrumb{Name: "歌单", Path: "mroot/playlists"}) ||
		crumbs[1] != (Breadcrumb{Name: "我的歌单", Path: "mplaylist/playlist-1"}) {
		t.Fatalf("playlist breadcrumbs = %+v err=%v", crumbs, err)
	}

	// Music images from cache and fresh lookup.
	img, ct, err := svc.FetchImage(ctx, cfg, "malbum/album-1", 160)
	if err != nil || string(img) != "PNG-album-1" || ct != "image/png" {
		t.Fatalf("album image = %q %q err=%v", img, ct, err)
	}
	img, ct, err = svc.FetchImage(ctx, cfg, "mplaylist/playlist-1", 160)
	if err != nil || string(img) != "WEBP-playlist-1" || ct != "image/webp" {
		t.Fatalf("playlist image = %q %q err=%v", img, ct, err)
	}
	img, ct, err = svc.FetchImage(ctx, cfg, "mtrack/track-1", 160)
	if err != nil || string(img) != "JPEG-track-1" || ct != "image/jpeg" {
		t.Fatalf("track image = %q %q err=%v", img, ct, err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "mtrack/track-2", 160); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing track cover err = %v, want ErrNotFound", err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "mroot/songs", 160); !errors.Is(err, ErrNotFound) {
		t.Fatalf("virtual dir cover err = %v, want ErrNotFound", err)
	}

	fresh := New()
	img, ct, err = fresh.FetchImage(ctx, cfg, "malbum/album-2", 160)
	if err != nil || string(img) != "PNG-album-2" || ct != "image/png" {
		t.Fatalf("fresh album image = %q %q err=%v", img, ct, err)
	}
	img, ct, err = fresh.FetchImage(ctx, cfg, "mplaylist/playlist-2", 160)
	if err != nil || string(img) != "WEBP-playlist-2" || ct != "image/webp" {
		t.Fatalf("fresh playlist image = %q %q err=%v", img, ct, err)
	}
	img, ct, err = fresh.FetchImage(ctx, cfg, "mtrack/track-3", 160)
	if err != nil || string(img) != "JPEG-track-3" || ct != "image/jpeg" {
		t.Fatalf("fresh track image = %q %q err=%v", img, ct, err)
	}
	if _, _, err := fresh.fnosFetchImageBytes(ctx, cfg, fnosSideMusic, "/music/api/v1/static/cover",
		url.Values{"coverId": {"bad-cover"}, "size": {"400"}}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-image cover err = %v, want ErrNotFound", err)
	}

	// Music search.
	results, hasMore, err := svc.SearchMedia(ctx, cfg, "歌曲", "listen", 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(results) != 3 {
		t.Fatalf("music search = %d hasMore=%v", len(results), hasMore)
	}
	resultByPath := pathsOf(results)
	if e, ok := resultByPath["mtrack/track-1"]; !ok || e.Name != "歌曲一" || e.Artist != "艺人甲 / 艺人乙" ||
		e.Album != "专辑一" || e.Duration != 210 || !e.HasThumbnail || e.MediaType != "audio" || e.IsDir {
		t.Fatalf("search track-1 = %+v", e)
	}
	for _, e := range results {
		if e.IsDir || e.MediaType != "audio" || !strings.HasPrefix(e.Path, "mtrack/") {
			t.Fatalf("non-audio music search result: %+v", e)
		}
	}
	longResults, _, err := svc.SearchMedia(ctx, cfg, "长歌", "listen", 0, 50)
	if err != nil || len(longResults) != 1 || utf8.RuneCountInString(longResults[0].Name) != 80 {
		t.Fatalf("long track search = %+v err=%v", longResults, err)
	}
	none, hasMore, err := svc.SearchMedia(ctx, cfg, "没有此歌", "listen", 0, 50)
	if err != nil || len(none) != 0 || hasMore {
		t.Fatalf("empty music search = %+v hasMore=%v err=%v", none, hasMore, err)
	}
	page, hasMore, err := svc.SearchMedia(ctx, cfg, "全部", "listen", 1, 2)
	if err != nil || len(page) != 2 || !hasMore {
		t.Fatalf("music search page = %d hasMore=%v err=%v", len(page), hasMore, err)
	}
	last, hasMore, err := svc.SearchMedia(ctx, cfg, "全部", "listen", 4, 2)
	if err != nil || len(last) != 1 || hasMore {
		t.Fatalf("music search last = %d hasMore=%v err=%v", len(last), hasMore, err)
	}

	mock.setMusicRejectAll(true)
	if _, _, err := svc.SearchMedia(ctx, cfg, "歌曲", "listen", 0, 50); !errors.Is(err, ErrPermission) {
		t.Fatalf("music search auth err = %v, want ErrPermission", err)
	}
}

func TestFnosMusicStreamAndTranscodeFallback(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen"); err != nil {
		t.Fatal(err)
	}

	type streamCase struct {
		path        string
		rangeHeader string
		wantStatus  int
		wantBody    string
		wantType    string
	}
	cases := []streamCase{
		{"mtrack/track-1", "bytes=0-3", 206, "AUDI", "audio/mpeg"},
		{"mtrack/track-1", "", 200, "AUDIO-TRACK-1-0123", "audio/mpeg"},
		{"mtrack/track-2", "", 200, "FLAC-TRACK-2-DATA", "audio/flac"},
		{"mtrack/track-3", "", 200, "WAV-TRACK-3-DATA", "audio/wav"},
		{"mtrack/track-4", "", 200, "M4A-TRACK-4-DATA", "audio/mp4"},
		{"mtrack/track-5", "", 200, "OGG-TRACK-5-DATA", "audio/ogg"},
	}
	for _, tc := range cases {
		stream, err := svc.Open(ctx, cfg, tc.path, tc.rangeHeader)
		if err != nil {
			t.Fatalf("Open(%s): %v", tc.path, err)
		}
		body, _ := io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		if stream.StatusCode != tc.wantStatus || string(body) != tc.wantBody || stream.ContentType != tc.wantType {
			t.Fatalf("Open(%s,%q) = status=%d type=%q body=%q", tc.path, tc.rangeHeader, stream.StatusCode, stream.ContentType, body)
		}
	}

	trackLen := len("AUDIO-TRACK-1-0123")
	stream, err := svc.Open(ctx, cfg, "mtrack/track-1", "bytes=999-1000")
	if err != nil {
		t.Fatal(err)
	}
	_ = stream.Body.Close()
	if stream.StatusCode != 416 || stream.ContentRange != fmt.Sprintf("bytes */%d", trackLen) {
		t.Fatalf("track 416 stream = %+v", stream)
	}

	if _, err := svc.Open(ctx, cfg, "mtrack/missing-track", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing track stream err = %v, want ErrNotFound", err)
	}
	if _, err := svc.Open(ctx, cfg, "malbum/album-1", ""); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("invalid audio stream path err = %v, want ErrInvalidConfig", err)
	}

	transcoded, err := svc.OpenMediaAudioTranscode(ctx, cfg, "mtrack/track-1", "bytes=0-3")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(transcoded.Body)
	_ = transcoded.Body.Close()
	if transcoded.StatusCode != 206 || string(body) != "AUDI" || transcoded.ContentType != "audio/mpeg" {
		t.Fatalf("audio transcode fallback = %+v body=%q", transcoded, body)
	}

	// Stream auth failures trigger one relogin, then map to ErrPermission.
	mock.expireMusicToken()
	if _, err := svc.Open(ctx, cfg, "mtrack/track-1", "bytes=0-1"); err != nil {
		t.Fatalf("stream after token expiry: %v", err)
	}
	mock.setMusicRejectAll(true)
	if _, err := svc.Open(ctx, cfg, "mtrack/track-1", "bytes=0-1"); !errors.Is(err, ErrPermission) {
		t.Fatalf("stream persistent auth err = %v, want ErrPermission", err)
	}
	_, ml, _, _ := mock.counts()
	if ml != 3 {
		t.Fatalf("music login count = %d, want 3 (initial + expiry + reject-all relogin)", ml)
	}

	// Video stream auth failure mapping as well.
	mock.setVideoRejectAll(true)
	if _, err := svc.Open(ctx, cfg, "vplay/movie1", "bytes=0-1"); !errors.Is(err, ErrPermission) {
		t.Fatalf("video stream auth err = %v, want ErrPermission", err)
	}
	mock.setVideoRejectAll(false)
	if _, err := svc.Open(ctx, cfg, "vplay/movie1", "bytes=0-1"); err != nil {
		t.Fatalf("video stream after auth restored: %v", err)
	}
	if _, _, err := svc.FetchImage(ctx, cfg, "vplay/movie1", 160); err != nil {
		t.Fatalf("video image after auth restored: %v", err)
	}
	mock.setVideoRejectAll(true)
	if _, _, err := svc.FetchImage(ctx, cfg, "vplay/movie1", 160); !errors.Is(err, ErrPermission) {
		t.Fatalf("image persistent auth err = %v, want ErrPermission", err)
	}
}

func TestFnosVideoStreamMetadataFallback(t *testing.T) {
	t.Run("stream list provides file name and size", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()

		stream, err := svc.Open(ctx, cfg, "vplay/movie-noname", "")
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		if stream.StatusCode != 200 || string(body) != "0123456789" ||
			stream.ContentType != "video/mp4" || stream.Name != "real-movie.mp4" || stream.Size != 10 {
			t.Fatalf("noname stream = %+v body=%q", stream, body)
		}
		found := false
		for _, req := range mock.requestLog() {
			if req == "GET /v/api/v1/stream/list/movie-noname" {
				found = true
			}
		}
		if !found {
			t.Fatalf("expected stream/list fallback request, log=%v", mock.requestLog())
		}
	})

	t.Run("stream creation provides file name and size", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()
		const mediaData = "MKV-STREAM-DATA"

		stream, err := svc.Open(ctx, cfg, "vplay/movie-streamonly", "")
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		if stream.StatusCode != 200 || string(body) != mediaData ||
			stream.ContentType != "video/x-matroska" || stream.Name != "fallback.mkv" || stream.Size != int64(len(mediaData)) {
			t.Fatalf("streamonly stream = %+v body=%q", stream, body)
		}
		found := false
		for _, req := range mock.requestLog() {
			if req == "POST /v/api/v1/stream" {
				found = true
			}
		}
		if !found {
			t.Fatalf("expected POST /v/api/v1/stream fallback request, log=%v", mock.requestLog())
		}
	})
}

func TestFnosVideo416ContentRangeSynthesis(t *testing.T) {
	t.Run("synthesized from stream list metadata when upstream omits header", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setOmit416ContentRange(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()

		stream, err := svc.Open(ctx, cfg, "vplay/movie-noname", "bytes=100-200")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		if stream.StatusCode != http.StatusRequestedRangeNotSatisfiable || stream.ContentRange != "bytes */10" {
			t.Fatalf("416 stream = %+v", stream)
		}
	})

	t.Run("synthesized from prior range response when metadata endpoint is absent", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setOmit416ContentRange(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()

		first, err := svc.Open(ctx, cfg, "vplay/movie1", "bytes=0-3")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(first.Body)
		_ = first.Body.Close()
		if first.StatusCode != 206 || first.ContentRange != "bytes 0-3/10" {
			t.Fatalf("first range stream = %+v", first)
		}

		stream, err := svc.Open(ctx, cfg, "vplay/movie1", "bytes=100-200")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		if stream.StatusCode != http.StatusRequestedRangeNotSatisfiable || stream.ContentRange != "bytes */10" {
			t.Fatalf("416 stream = %+v", stream)
		}
	})
}

func TestFnosAudio416ContentRangeSynthesis(t *testing.T) {
	audioLen := int64(len("FLAC-TRACK-2-DATA"))

	t.Run("synthesized from audioSpec after fresh track detail lookup", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setOmit416ContentRange(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()

		stream, err := svc.Open(ctx, cfg, "mtrack/track-2", "bytes=999-1000")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		wantRange := fmt.Sprintf("bytes */%d", audioLen)
		if stream.StatusCode != http.StatusRequestedRangeNotSatisfiable || stream.ContentRange != wantRange {
			t.Fatalf("audio 416 stream = %+v, want ContentRange %q", stream, wantRange)
		}
		if stream.ContentType != "audio/flac" {
			t.Fatalf("audio 416 content type = %q", stream.ContentType)
		}

		full, err := svc.Open(ctx, cfg, "mtrack/track-2", "")
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(full.Body)
		_ = full.Body.Close()
		if full.StatusCode != 200 || string(body) != "FLAC-TRACK-2-DATA" || full.ContentType != "audio/flac" {
			t.Fatalf("audio stream = %+v body=%q", full, body)
		}
	})

	t.Run("synthesized from audioSpec cached by track list", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setOmit416ContentRange(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()

		if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen"); err != nil {
			t.Fatal(err)
		}
		stream, err := svc.Open(ctx, cfg, "mtrack/track-2", "bytes=999-1000")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(stream.Body)
		_ = stream.Body.Close()
		wantRange := fmt.Sprintf("bytes */%d", audioLen)
		if stream.StatusCode != http.StatusRequestedRangeNotSatisfiable || stream.ContentRange != wantRange {
			t.Fatalf("audio 416 stream = %+v, want ContentRange %q", stream, wantRange)
		}
	})
}

func TestFnosDirectURL(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	direct, ok := svc.DirectURL(ctx, cfg, "vplay/movie1")
	if !ok {
		t.Fatal("fnos video DirectURL unavailable")
	}
	u, err := url.Parse(direct)
	if err != nil {
		t.Fatal(err)
	}
	if u.Scheme != "http" || u.Host == "" ||
		u.Path != "/v/api/v1/media/range/media-movie1" {
		t.Fatalf("direct URL = %q", direct)
	}
	q := u.Query()
	if len(q) != 1 || q.Get("authorization") != "v-token-1" {
		t.Fatalf("direct URL query = %v, url=%q", q, direct)
	}
	for _, leak := range []string{"mock-pass", "authx", "X-Trim-Client"} {
		if strings.Contains(direct, leak) {
			t.Fatalf("direct URL contains %q: %q", leak, direct)
		}
	}

	// Music and invalid paths must never expose a direct URL.
	before := len(mock.requestLog())
	if _, ok := svc.DirectURL(ctx, cfg, "mtrack/track-1"); ok {
		t.Fatal("fnos audio DirectURL should be false")
	}
	for _, bad := range []string{
		"", "vlib/lib-movies", "vdir/lib-movies/dir1", "malbum/album-1",
		"mroot/songs", "vplay/bad$id", "vplay/../escape", "vplay/no-such-item",
	} {
		if u, ok := svc.DirectURL(ctx, cfg, bad); ok || u != "" {
			t.Fatalf("DirectURL(%q) = %q, %v; want false", bad, u, ok)
		}
	}
	if len(mock.requestLog()) < before {
		t.Fatal("unexpected request log")
	}

	// Auth failures and play info failures map to ok=false without leaking.
	srv2, mock2 := newFnosMock(t)
	mock2.setVideoRejectAll(true)
	cfg2 := mockFnosConfig(srv2.URL)
	if u, ok := New().DirectURL(ctx, cfg2, "vplay/movie1"); ok || u != "" {
		t.Fatalf("rejected DirectURL = %q, %v; want false", u, ok)
	}
	srv3, _ := newFnosMock(t)
	cfg3 := mockFnosConfig(srv3.URL)
	if u, ok := New().DirectURL(ctx, cfg3, "vplay/no-such-item"); ok || u != "" {
		t.Fatalf("missing DirectURL = %q, %v; want false", u, ok)
	}
}
