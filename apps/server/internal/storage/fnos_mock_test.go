package storage

import (
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	mockFnosUser = "mock-user"
	mockFnosPass = "mock-pass"
)

type fnosMock struct {
	mu sync.Mutex

	videoToken string
	musicToken string

	videoLoginCount    int
	musicLoginCount    int
	videoBusinessCount int
	musicBusinessCount int
	requests           []string

	videoUnavailable bool
	musicUnavailable bool
	videoRejectAll   bool
	musicRejectAll   bool
	videoBizAuthCode bool
	musicBizAuthCode bool
	videoDelay       time.Duration
	musicDelay       time.Duration
	extraPassword    string
	passwordOverride string
	omit416Range     bool

	sawVideoAuthHeader string
	sawVideoTrim       bool
	sawMusicAuthHeader string
	sawMusicCookie     bool
	sawPlainPassword   bool
	sawSHA256Password  bool
	sawDeviceID        bool

	libraries    []map[string]any
	libraryMap   map[string][]map[string]any
	dirMap       map[string][]map[string]any
	seasonMap    map[string][]map[string]any
	episodeMap   map[string][]map[string]any
	itemDetail   map[string]map[string]any
	playInfo     map[string]map[string]any
	mediaFiles   map[string][]byte
	posters      map[string]mockImage
	streamList   map[string][]map[string]any
	streamCreate map[string]map[string]any

	albums          []map[string]any
	playlists       []map[string]any
	tracks          []map[string]any
	albumMap        map[string]map[string]any
	playlistMap     map[string]map[string]any
	albumTracks     map[string][]map[string]any
	playlistTracks  map[string][]map[string]any
	trackByGUID     map[string]map[string]any
	covers          map[string]mockImage
	audioStreams    map[string][]byte
	videoSearchData []map[string]any
}

type mockImage struct {
	contentType string
	data        []byte
}

func newFnosMock(t *testing.T) (*httptest.Server, *fnosMock) {
	t.Helper()
	m := newFnosMockState()
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	return srv, m
}

func newFnosMockState() *fnosMock {
	m := &fnosMock{
		libraryMap:     make(map[string][]map[string]any),
		dirMap:         make(map[string][]map[string]any),
		seasonMap:      make(map[string][]map[string]any),
		episodeMap:     make(map[string][]map[string]any),
		itemDetail:     make(map[string]map[string]any),
		playInfo:       make(map[string]map[string]any),
		mediaFiles:     make(map[string][]byte),
		posters:        make(map[string]mockImage),
		streamList:     make(map[string][]map[string]any),
		streamCreate:   make(map[string]map[string]any),
		albumMap:       make(map[string]map[string]any),
		playlistMap:    make(map[string]map[string]any),
		albumTracks:    make(map[string][]map[string]any),
		playlistTracks: make(map[string][]map[string]any),
		trackByGUID:    make(map[string]map[string]any),
		covers:         make(map[string]mockImage),
		audioStreams:   make(map[string][]byte),
	}
	m.initFixtures()
	return m
}

func (m *fnosMock) initFixtures() {
	m.libraries = []map[string]any{
		{"guid": "lib-movies", "title": "电影库", "category": "Movie", "poster": "/poster/lib-movies"},
		{"guid": "lib-tv", "title": "剧集库", "category": "TV"},
		{"guid": "lib-mixed", "title": "混合库", "category": "Mix"},
		{"guid": "lib-empty", "title": "", "category": "Others"},
		{"guid": "lib-big", "title": "大库", "category": "Movie"},
	}
	movie1 := map[string]any{
		"guid": "movie1", "type": "Movie", "title": "示例电影", "runtime": 120,
		"poster": "/poster/movie1", "path": "/movies/movie1.mp4", "size": 12345,
	}
	video1 := map[string]any{
		"guid": "video1", "type": "Video", "title": "示例视频", "duration": 65,
		"poster": "/poster/video1", "path": "/videos/video1.webm", "size": 500,
	}
	dir1 := map[string]any{"guid": "dir1", "type": "Directory", "title": "目录A", "poster": "/poster/dir1"}
	series1 := map[string]any{"guid": "series-1", "type": "TV", "title": "示例剧", "poster": "/poster/series1"}
	longSeriesTitle := strings.Repeat("长剧", 50)
	seriesLong := map[string]any{"guid": "series-long", "type": "TV", "title": longSeriesTitle}
	nestedSeries := map[string]any{"guid": "nested-series", "type": "TV", "title": "目录剧集"}
	movie2 := map[string]any{
		"guid": "movie2", "type": "Movie", "title": "混合电影", "runtime": 90,
		"poster": "/poster/movie2", "path": "/movies/movie2.mp4", "size": 800,
	}
	episodeDirect := map[string]any{
		"guid": "episode-direct", "type": "Episode", "title": "直接单集",
		"tv_title": "示例剧", "season_number": 1, "episode_number": 5,
		"duration": 1200, "poster": "/poster/episode-direct", "path": "/tv/ep5.mp4",
	}
	m.libraryMap["lib-movies"] = []map[string]any{
		movie1, video1, dir1, series1, seriesLong,
		{"guid": "ignored-type", "type": "Unknown", "title": "忽略条目"},
	}
	m.libraryMap["lib-tv"] = []map[string]any{series1, seriesLong}
	m.libraryMap["lib-mixed"] = []map[string]any{dir1, movie2, episodeDirect, nestedSeries}
	m.libraryMap["lib-empty"] = []map[string]any{}
	big := make([]map[string]any, 0, 55)
	for i := 1; i <= 55; i++ {
		guid := fmt.Sprintf("big-movie-%02d", i)
		big = append(big, map[string]any{
			"guid": guid, "type": "Movie", "title": fmt.Sprintf("大库影片 %02d", i),
			"runtime": 10, "path": "/big/" + guid + ".mp4",
		})
	}
	m.libraryMap["lib-big"] = big

	m.dirMap["dir1"] = []map[string]any{
		{"guid": "dir-nested", "type": "Directory", "title": "子目录"},
		{"guid": "nested-movie", "type": "Movie", "title": "目录电影", "runtime": 90, "path": "/dir/nested.mkv", "poster": "/poster/nested-movie"},
		{"guid": "nested-series", "type": "TV", "title": "目录剧集"},
		{"guid": "nested-video", "type": "Video", "title": "目录视频", "duration": 30, "path": "/dir/nested-video.mp4"},
		{"guid": "nested-episode", "type": "Episode", "title": "目录单集", "episode_number": 1, "duration": 10, "tv_title": "目录剧集"},
		{"guid": "dir-unknown", "type": "Other", "title": "忽略"},
	}
	m.dirMap["dir-nested"] = []map[string]any{
		{"guid": "deep-movie", "type": "Movie", "title": "深层电影", "runtime": 60, "path": "/deep/deep-movie.mp4", "poster": "/poster/deep-movie"},
	}

	season1 := map[string]any{"guid": "season-1", "title": "第 1 季", "season_number": 1, "poster": "/poster/season1"}
	season2 := map[string]any{"guid": "season-2", "season_number": 2, "poster": "/poster/season2"}
	m.seasonMap["series-1"] = []map[string]any{season1, season2}
	m.seasonMap["series-long"] = []map[string]any{
		{"guid": "long-season-1", "title": "第 1 季", "season_number": 1},
		{"guid": "long-season-2", "title": "第 2 季", "season_number": 2},
	}
	m.seasonMap["nested-series"] = []map[string]any{
		{"guid": "nested-season-1", "title": "第 1 季", "season_number": 1},
	}

	m.episodeMap["season-1"] = []map[string]any{
		{"guid": "ep-1", "title": "试播集", "tv_title": "示例剧", "season_number": 1, "episode_number": 1, "duration": 2700, "poster": "/poster/ep1", "path": "/tv/ep1.mkv"},
		{"guid": "ep-2", "title": "第二集", "tv_title": "示例剧", "season_number": 1, "episode_number": 2, "duration": 2600, "path": "/tv/ep2.mp4"},
		{"guid": "ep-10", "title": "第十集", "tv_title": "示例剧", "season_number": 1, "episode_number": 10, "duration": 2500, "path": "/tv/ep10.mp4"},
		{"guid": "ep-noseason", "title": "无季号单集", "tv_title": "示例剧", "episode_number": 3, "duration": 100, "path": "/tv/ep3.mp4"},
	}
	m.episodeMap["season-2"] = []map[string]any{
		{"guid": "ep-s2-1", "title": "回归", "tv_title": "示例剧", "episode_number": 1, "duration": 2400, "path": "/tv/s2e1.mp4"},
	}
	m.episodeMap["long-season-1"] = []map[string]any{
		{"guid": "ep-long-2", "title": "长集", "episode_number": 2, "duration": 10},
	}
	m.episodeMap["long-season-2"] = []map[string]any{
		{"guid": "ep-long-s2", "title": "长剧回归", "episode_number": 1, "duration": 10},
	}
	m.episodeMap["nested-season-1"] = []map[string]any{
		{"guid": "ep-nested-1", "title": "子目录第一集", "episode_number": 1, "duration": 15},
	}

	m.itemDetail["series-1"] = series1
	m.itemDetail["series-long"] = seriesLong
	m.itemDetail["nested-series"] = nestedSeries
	m.itemDetail["dir1"] = dir1
	m.itemDetail["dir-nested"] = map[string]any{"guid": "dir-nested", "type": "Directory", "title": "子目录"}
	m.itemDetail["season-1"] = season1
	m.itemDetail["season-2"] = season2
	m.itemDetail["movie1"] = movie1
	m.itemDetail["video1"] = video1
	m.itemDetail["movie2"] = movie2
	m.itemDetail["nested-movie"] = map[string]any{"guid": "nested-movie", "type": "Movie", "title": "目录电影", "runtime": 90, "path": "/dir/nested.mkv", "poster": "/poster/nested-movie"}
	m.itemDetail["deep-movie"] = map[string]any{"guid": "deep-movie", "type": "Movie", "title": "深层电影", "runtime": 60, "path": "/deep/deep-movie.mp4", "poster": "/poster/deep-movie"}
	m.itemDetail["ep-1"] = m.episodeMap["season-1"][0]
	m.itemDetail["ep-2"] = m.episodeMap["season-1"][1]
	m.itemDetail["episode-direct"] = episodeDirect
	m.itemDetail["movie-text"] = map[string]any{"guid": "movie-text", "type": "Movie", "title": "文字封面", "runtime": 10, "poster": "/poster/text"}

	m.playInfo["movie1"] = map[string]any{"media_guid": "media-movie1", "file_name": "movie1.mp4"}
	m.playInfo["video1"] = map[string]any{"media_guid": "media-video1", "file_name": "video1.webm"}
	m.playInfo["movie2"] = map[string]any{"media_guid": "media-movie2", "file_name": "movie2.mp4"}
	m.playInfo["nested-movie"] = map[string]any{"media_guid": "media-nested-movie", "file_name": "nested.mkv"}
	m.playInfo["deep-movie"] = map[string]any{"media_guid": "media-deep-movie", "file_name": "deep.mp4"}
	m.playInfo["ep-1"] = map[string]any{"media_guid": "media-ep1", "file_name": "ep1.mkv"}
	m.playInfo["ep-2"] = map[string]any{"media_guid": "media-ep2", "file_name": "ep2.mp4"}
	m.playInfo["ep-10"] = map[string]any{"media_guid": "media-ep10", "file_name": "ep10.mp4"}
	m.playInfo["episode-direct"] = map[string]any{"media_guid": "media-ep5", "file_name": "ep5.mp4"}
	m.playInfo["ep-s2-1"] = map[string]any{"media_guid": "media-s2e1", "file_name": "s2e1.mp4"}
	m.playInfo["ep-noseason"] = map[string]any{"media_guid": "media-ep3", "file_name": "ep3.mp4"}
	m.playInfo["ep-long-2"] = map[string]any{"media_guid": "media-long2", "file_name": "long2.mp4"}
	m.playInfo["ep-long-s2"] = map[string]any{"media_guid": "media-longs2", "file_name": "longs2.mp4"}
	m.playInfo["ep-nested-1"] = map[string]any{"media_guid": "media-nested1", "file_name": "nested1.mp4"}
	m.playInfo["movie-404"] = map[string]any{"media_guid": "media-missing", "file_name": "missing.mp4"}
	m.playInfo["movie-noname"] = map[string]any{"media_guid": "media-noname"}
	m.mediaFiles["media-noname"] = []byte("0123456789")
	m.streamList["movie-noname"] = []map[string]any{
		{"file_name": "real-movie.mp4", "size": len("0123456789")},
	}
	m.playInfo["movie-streamonly"] = map[string]any{"media_guid": "media-streamonly"}
	m.mediaFiles["media-streamonly"] = []byte("MKV-STREAM-DATA")
	m.streamCreate["media-streamonly"] = map[string]any{
		"file_name": "fallback.mkv", "size": len("MKV-STREAM-DATA"),
	}

	m.mediaFiles["media-movie1"] = []byte("0123456789")
	m.mediaFiles["media-video1"] = []byte("abcdefghij")
	m.mediaFiles["media-movie2"] = []byte("MP4-MOVIE2")
	m.mediaFiles["media-nested-movie"] = []byte("MKV-NESTED-123456")
	m.mediaFiles["media-deep-movie"] = []byte("DEEP-MOVIE")
	m.mediaFiles["media-ep1"] = []byte("MKV-EP1-0123456789")
	m.mediaFiles["media-ep2"] = []byte("MP4-EP2-DATA")
	m.mediaFiles["media-ep10"] = []byte("EP10")
	m.mediaFiles["media-ep5"] = []byte("EP5")
	m.mediaFiles["media-s2e1"] = []byte("S2E1")
	m.mediaFiles["media-ep3"] = []byte("EP3")
	m.mediaFiles["media-long2"] = []byte("LONG2")
	m.mediaFiles["media-longs2"] = []byte("LONGS2")
	m.mediaFiles["media-nested1"] = []byte("NESTED1")
	m.mediaFiles["media-noname"] = []byte("0123456789")
	m.mediaFiles["media-streamonly"] = []byte("MKV-STREAM-DATA")

	m.posters["/poster/lib-movies"] = mockImage{"image/webp", []byte("WEBP-LIB")}
	m.posters["/poster/movie1"] = mockImage{"image/webp", []byte("WEBP-MOVIE1")}
	m.posters["/poster/video1"] = mockImage{"image/webp", []byte("WEBP-VIDEO1")}
	m.posters["/poster/dir1"] = mockImage{"image/webp", []byte("WEBP-DIR1")}
	m.posters["/poster/series1"] = mockImage{"image/webp", []byte("WEBP-SERIES1")}
	m.posters["/poster/season1"] = mockImage{"image/webp", []byte("WEBP-SEASON1")}
	m.posters["/poster/ep1"] = mockImage{"image/webp", []byte("WEBP-EP1")}
	m.posters["/poster/movie2"] = mockImage{"image/webp", []byte("WEBP-MOVIE2")}
	m.posters["/poster/nested-movie"] = mockImage{"image/webp", []byte("WEBP-NESTED")}
	m.posters["/poster/deep-movie"] = mockImage{"image/webp", []byte("WEBP-DEEP")}
	m.posters["/poster/episode-direct"] = mockImage{"image/webp", []byte("WEBP-EPISODE-DIRECT")}
	m.posters["/poster/text"] = mockImage{"text/plain; charset=utf-8", []byte("not-an-image")}

	// Search candidates: movies/videos/episodes plus TV containers.
	m.videoSearchData = []map[string]any{movie1, video1, series1, seriesLong, dir1, episodeDirect, movie2}
	for _, it := range big {
		m.videoSearchData = append(m.videoSearchData, it)
	}

	m.albums = []map[string]any{
		{"guid": "album-1", "name": "专辑一", "coverId": "cover-album-1", "artists": []string{"艺人甲"}},
		{"guid": "album-empty", "name": "空专辑"},
		{"guid": "album-2", "name": "专辑二", "coverId": "cover-album-2"},
	}
	m.playlists = []map[string]any{
		{"guid": "playlist-1", "name": "我的歌单", "coverId": "cover-playlist-1"},
		{"guid": "playlist-empty", "name": "空歌单"},
		{"guid": "playlist-2", "name": "重叠歌单", "coverId": "cover-playlist-2"},
	}
	album1 := map[string]any{"guid": "album-1", "name": "专辑一", "coverId": "cover-album-1"}
	album2 := map[string]any{"guid": "album-2", "name": "专辑二", "coverId": "cover-album-2"}
	playlist1 := map[string]any{"guid": "playlist-1", "name": "我的歌单", "coverId": "cover-playlist-1"}
	playlist2 := map[string]any{"guid": "playlist-2", "name": "重叠歌单", "coverId": "cover-playlist-2"}
	m.albumMap["album-1"] = album1
	m.albumMap["album-empty"] = map[string]any{"guid": "album-empty", "name": "空专辑"}
	m.albumMap["album-2"] = album2
	m.playlistMap["playlist-1"] = playlist1
	m.playlistMap["playlist-empty"] = map[string]any{"guid": "playlist-empty", "name": "空歌单"}
	m.playlistMap["playlist-2"] = playlist2

	track1 := map[string]any{
		"guid": "track-1", "title": "歌曲一", "artists": []string{"艺人甲", "艺人乙"},
		"album": album1, "coverId": "cover-track-1", "duration": 210000,
		"path": "/music/track-1.mp3", "size": 1234,
	}
	track2 := map[string]any{
		"guid": "track-2", "title": "", "artist": "单人歌手", "album": "专辑一",
		"duration": 0,
		"audioSpec": map[string]any{
			"size":   len("FLAC-TRACK-2-DATA"),
			"format": "flac",
		},
	}
	track3 := map[string]any{
		"guid": "track-3", "title": strings.Repeat("长歌", 50),
		"artists": []any{map[string]any{"name": "A"}, map[string]any{"name": "B"}},
		"album":   album2, "coverId": "cover-track-3", "duration": 300500, "format": "wav",
	}
	track4 := map[string]any{
		"guid": "track-4", "title": "歌曲四", "artists": []string{"艺人丙"}, "album": "专辑二",
		"duration": 1000, "path": "/music/track-4.m4a",
	}
	track5 := map[string]any{
		"guid": "track-5", "title": "歌曲五", "artists": []string{"艺人甲"}, "album": "专辑一",
		"coverId": "cover-track-5", "duration": 180000, "path": "/music/track-5.ogg",
	}
	for _, tr := range []map[string]any{track1, track2, track3, track4, track5} {
		m.tracks = append(m.tracks, tr)
		m.trackByGUID[tr["guid"].(string)] = tr
	}
	m.albumTracks["album-1"] = []map[string]any{track1, track2, track5}
	m.albumTracks["album-empty"] = []map[string]any{}
	m.albumTracks["album-2"] = []map[string]any{track3, track5}
	m.playlistTracks["playlist-1"] = []map[string]any{track1, track3}
	m.playlistTracks["playlist-empty"] = []map[string]any{}
	m.playlistTracks["playlist-2"] = []map[string]any{track4, track5}

	m.covers["cover-track-1"] = mockImage{"image/jpeg", []byte("JPEG-track-1")}
	m.covers["cover-album-1"] = mockImage{"image/png", []byte("PNG-album-1")}
	m.covers["cover-album-2"] = mockImage{"image/png", []byte("PNG-album-2")}
	m.covers["cover-track-3"] = mockImage{"image/jpeg", []byte("JPEG-track-3")}
	m.covers["cover-track-5"] = mockImage{"image/jpeg", []byte("JPEG-track-5")}
	m.covers["cover-playlist-1"] = mockImage{"image/webp", []byte("WEBP-playlist-1")}
	m.covers["cover-playlist-2"] = mockImage{"image/webp", []byte("WEBP-playlist-2")}
	m.covers["bad-cover"] = mockImage{"text/plain; charset=utf-8", []byte("not-an-image")}

	m.audioStreams["track-1"] = []byte("AUDIO-TRACK-1-0123")
	m.audioStreams["track-2"] = []byte("FLAC-TRACK-2-DATA")
	m.audioStreams["track-3"] = []byte("WAV-TRACK-3-DATA")
	m.audioStreams["track-4"] = []byte("M4A-TRACK-4-DATA")
	m.audioStreams["track-5"] = []byte("OGG-TRACK-5-DATA")
}

func mockJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func mockOK(w http.ResponseWriter, data any) {
	mockJSON(w, http.StatusOK, map[string]any{"code": 0, "data": data})
}

func mockError(w http.ResponseWriter, status, code int, msg string) {
	mockJSON(w, status, map[string]any{"code": code, "msg": msg})
}

func mockParseInt(raw string, def int) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n <= 0 {
		return def
	}
	return n
}

func mockPaginate[T any](items []T, page, size int) []T {
	if page < 1 {
		page = 1
	}
	if size < 1 {
		size = 1
	}
	start := (page - 1) * size
	if start >= len(items) {
		return []T{}
	}
	end := start + size
	if end > len(items) {
		end = len(items)
	}
	return items[start:end]
}

func verifyMockAuthx(r *http.Request, body []byte, apiKey string) bool {
	h := r.Header.Get("authx")
	if h == "" {
		return false
	}
	parts := strings.Split(h, "&")
	vals := map[string]string{}
	for _, p := range parts {
		kv := strings.SplitN(p, "=", 2)
		if len(kv) != 2 {
			return false
		}
		vals[kv[0]] = kv[1]
	}
	nonce, ts, sign := vals["nonce"], vals["timestamp"], vals["sign"]
	if len(nonce) != 6 || ts == "" || len(sign) != 32 {
		return false
	}
	for _, ch := range ts {
		if ch < '0' || ch > '9' {
			return false
		}
	}
	var hash string
	if r.Method == http.MethodGet {
		q := r.URL.Query()
		enc := q.Encode()
		enc = strings.ReplaceAll(enc, "+", "%20")
		if decoded, err := url.QueryUnescape(enc); err == nil {
			enc = decoded
		}
		sum := md5.Sum([]byte(enc))
		hash = hex.EncodeToString(sum[:])
	} else {
		sum := md5.Sum(body)
		hash = hex.EncodeToString(sum[:])
	}
	raw := fnosSignSalt + "_" + r.URL.Path + "_" + nonce + "_" + ts + "_" + hash + "_" + apiKey
	sum := md5.Sum([]byte(raw))
	return sign == hex.EncodeToString(sum[:])
}

func mockServeBytes(w http.ResponseWriter, r *http.Request, contentType string, data []byte, omit416Range bool) {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Content-Type", contentType)
	rangeHeader := r.Header.Get("Range")
	if rangeHeader == "" {
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(data)
		}
		return
	}
	start, end, ok := parseMockRange(rangeHeader, len(data))
	if !ok {
		if !omit416Range {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", len(data)))
		}
		w.Header().Set("Content-Length", "0")
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	chunk := data[start : end+1]
	w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(data)))
	w.Header().Set("Content-Length", strconv.Itoa(len(chunk)))
	w.WriteHeader(http.StatusPartialContent)
	if r.Method != http.MethodHead {
		_, _ = w.Write(chunk)
	}
}

func parseMockRange(header string, total int) (int, int, bool) {
	if !strings.HasPrefix(header, "bytes=") {
		return 0, 0, false
	}
	spec := strings.TrimPrefix(header, "bytes=")
	parts := strings.SplitN(spec, "-", 2)
	if len(parts) != 2 || total <= 0 {
		return 0, 0, false
	}
	var start, end int
	var err error
	if parts[0] == "" {
		suffix, convErr := strconv.Atoi(parts[1])
		if convErr != nil || suffix <= 0 {
			return 0, 0, false
		}
		start = total - suffix
		if start < 0 {
			start = 0
		}
		end = total - 1
	} else {
		start, err = strconv.Atoi(parts[0])
		if err != nil {
			return 0, 0, false
		}
		if parts[1] == "" {
			end = total - 1
		} else {
			end, err = strconv.Atoi(parts[1])
			if err != nil {
				return 0, 0, false
			}
		}
	}
	if start < 0 || start >= total || end < start {
		return 0, 0, false
	}
	if end >= total {
		end = total - 1
	}
	return start, end, true
}

func decodeMockBody(body []byte) map[string]any {
	var m map[string]any
	_ = json.Unmarshal(body, &m)
	return m
}

func mockBodyInt(m map[string]any, key string, def int) int {
	v, ok := m[key]
	if !ok {
		return def
	}
	switch x := v.(type) {
	case float64:
		return int(x)
	case json.Number:
		if n, err := x.Int64(); err == nil {
			return int(n)
		}
	case string:
		return mockParseInt(x, def)
	}
	return def
}

func mockBodyString(m map[string]any, key string) string {
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func (m *fnosMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	path := r.URL.Path
	isMusic := strings.HasPrefix(path, "/music/")
	apiKey := fnosVideoAPIKey
	if isMusic {
		apiKey = fnosMusicAPIKey
	}
	if !verifyMockAuthx(r, body, apiKey) {
		mockError(w, http.StatusUnauthorized, 401, "invalid authx")
		return
	}
	if !isMusic {
		if r.Header.Get("X-Trim-Client") != "web" || r.Header.Get("X-Trim-Client-Version") != "640" {
			mockError(w, http.StatusBadRequest, 400, "missing trim headers")
			return
		}
	}

	m.mu.Lock()
	m.requests = append(m.requests, r.Method+" "+path)
	if !isMusic {
		m.sawVideoAuthHeader = r.Header.Get("Authorization")
		m.sawVideoTrim = r.Header.Get("X-Trim-Client") == "web" && r.Header.Get("X-Trim-Client-Version") == "640"
	} else if r.Header.Get("Authorization") != "" {
		m.sawMusicAuthHeader = r.Header.Get("Authorization")
		m.sawMusicCookie = strings.Contains(r.Header.Get("Cookie"), "music-token=")
	}
	delay := m.videoDelay
	if isMusic {
		delay = m.musicDelay
	}
	m.mu.Unlock()

	if delay > 0 {
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			return
		}
	}

	if !isMusic {
		m.serveVideo(w, r, body, path)
		return
	}
	m.serveMusic(w, r, body, path)
}

func (m *fnosMock) checkVideoToken(r *http.Request) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.videoRejectAll {
		return false
	}
	tok := r.Header.Get("Authorization")
	return tok != "" && m.videoToken != "" && tok == m.videoToken
}

func (m *fnosMock) checkMusicToken(r *http.Request) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.musicRejectAll {
		return false
	}
	tok := r.Header.Get("Authorization")
	cookie := r.Header.Get("Cookie")
	if strings.TrimSpace(tok) == "" && strings.Contains(cookie, "music-token=") {
		start := strings.Index(cookie, "music-token=")
		tok = cookie[start+len("music-token="):]
		if i := strings.IndexAny(tok, "; "); i >= 0 {
			tok = tok[:i]
		}
	}
	return tok != "" && m.musicToken != "" && tok == m.musicToken
}

func (m *fnosMock) rejectVideoAuth(w http.ResponseWriter) {
	m.mu.Lock()
	biz := m.videoBizAuthCode
	m.mu.Unlock()
	if biz {
		mockJSON(w, http.StatusOK, map[string]any{"code": 401, "msg": "token expired"})
		return
	}
	mockError(w, http.StatusUnauthorized, 401, "unauthorized")
}

func (m *fnosMock) rejectMusicAuth(w http.ResponseWriter) {
	m.mu.Lock()
	biz := m.musicBizAuthCode
	m.mu.Unlock()
	if biz {
		mockJSON(w, http.StatusOK, map[string]any{"code": 401, "msg": "token expired"})
		return
	}
	mockError(w, http.StatusUnauthorized, 401, "unauthorized")
}

func (m *fnosMock) serveVideo(w http.ResponseWriter, r *http.Request, body []byte, path string) {
	switch path {
	case "/v/api/v2/user/loginByPassword":
		if r.Method != http.MethodPost {
			mockError(w, http.StatusMethodNotAllowed, 405, "method")
			return
		}
		m.mu.Lock()
		m.sawPlainPassword = strings.Contains(string(body), mockFnosPass)
		m.mu.Unlock()
		payload := decodeMockBody(body)
		username := mockBodyString(payload, "username")
		pass := mockBodyString(payload, "password")
		app := mockBodyString(payload, "app_name")
		accepted := m.passwordAccepted(pass)
		if accepted {
			m.mu.Lock()
			m.sawSHA256Password = true
			m.mu.Unlock()
		}
		if username != mockFnosUser || !accepted || app != "trimemedia-web" {
			mockError(w, http.StatusUnauthorized, 401, "invalid username or password")
			return
		}
		m.mu.Lock()
		m.videoLoginCount++
		m.videoToken = fmt.Sprintf("v-token-%d", m.videoLoginCount)
		token := m.videoToken
		m.mu.Unlock()
		mockOK(w, map[string]any{"token": token})
		return
	case "/v/api/v1/mediadb/list":
		m.mu.Lock()
		m.videoBusinessCount++
		unavailable := m.videoUnavailable
		libs := append([]map[string]any(nil), m.libraries...)
		m.mu.Unlock()
		if !m.checkVideoToken(r) {
			m.rejectVideoAuth(w)
			return
		}
		if unavailable {
			mockError(w, http.StatusInternalServerError, 500, "video disabled token SECRET-TOKEN")
			return
		}
		mockOK(w, libs)
		return
	}

	m.mu.Lock()
	m.videoBusinessCount++
	m.mu.Unlock()
	if !m.checkVideoToken(r) {
		m.rejectVideoAuth(w)
		return
	}

	switch {
	case path == "/v/api/v1/item/list" && r.Method == http.MethodPost:
		payload := decodeMockBody(body)
		page := mockBodyInt(payload, "page", 1)
		size := mockBodyInt(payload, "page_size", 50)
		if size <= 0 || size > 50 {
			size = 50
		}
		ancestor := mockBodyString(payload, "ancestor_guid")
		parent := mockBodyString(payload, "parent_guid")
		m.mu.Lock()
		var items []map[string]any
		found := false
		if ancestor != "" {
			if list, ok := m.libraryMap[ancestor]; ok {
				items = append([]map[string]any(nil), list...)
				found = true
			} else {
				for _, lib := range m.libraries {
					if lib["guid"] == ancestor {
						items = []map[string]any{}
						found = true
						break
					}
				}
			}
		} else if parent != "" {
			if list, ok := m.dirMap[parent]; ok {
				items = append([]map[string]any(nil), list...)
				found = true
			}
		}
		m.mu.Unlock()
		if !found {
			mockError(w, http.StatusNotFound, 404, "container not found")
			return
		}
		pageItems := mockPaginate(items, page, size)
		mockOK(w, map[string]any{"list": pageItems, "total": len(items)})
		return
	case strings.HasPrefix(path, "/v/api/v1/season/list/"):
		guid := strings.TrimPrefix(path, "/v/api/v1/season/list/")
		m.mu.Lock()
		items, ok := m.seasonMap[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "series not found")
			return
		}
		mockOK(w, items)
		return
	case strings.HasPrefix(path, "/v/api/v1/episode/list/"):
		guid := strings.TrimPrefix(path, "/v/api/v1/episode/list/")
		m.mu.Lock()
		items, ok := m.episodeMap[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "season not found")
			return
		}
		mockOK(w, items)
		return
	case strings.HasPrefix(path, "/v/api/v1/item/") && r.Method == http.MethodGet:
		guid := strings.TrimPrefix(path, "/v/api/v1/item/")
		m.mu.Lock()
		item, ok := m.itemDetail[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "item not found")
			return
		}
		mockOK(w, item)
		return
	case path == "/v/api/v1/search/list":
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		m.mu.Lock()
		candidates := append([]map[string]any(nil), m.videoSearchData...)
		m.mu.Unlock()
		out := []map[string]any{}
		needle := strings.ToLower(query)
		for _, item := range candidates {
			title := strings.ToLower(mockBodyString(item, "title"))
			tvTitle := strings.ToLower(mockBodyString(item, "tv_title"))
			if needle != "" && (strings.Contains(title, needle) || strings.Contains(tvTitle, needle)) {
				out = append(out, item)
			}
		}
		mockOK(w, out)
		return
	case path == "/v/api/v1/play/info" && r.Method == http.MethodPost:
		payload := decodeMockBody(body)
		guid := mockBodyString(payload, "item_guid")
		m.mu.Lock()
		info, ok := m.playInfo[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "play info not found")
			return
		}
		mockOK(w, info)
		return
	case strings.HasPrefix(path, "/v/api/v1/stream/list/"):
		itemGUID := strings.TrimPrefix(path, "/v/api/v1/stream/list/")
		m.mu.Lock()
		files, ok := m.streamList[itemGUID]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "stream list not found")
			return
		}
		mockOK(w, map[string]any{"files": files})
		return
	case path == "/v/api/v1/stream" && r.Method == http.MethodPost:
		payload := decodeMockBody(body)
		mediaGUID := mockBodyString(payload, "media_guid")
		header, _ := payload["header"].(map[string]any)
		ua, _ := header["User-Agent"].([]any)
		if mockBodyString(payload, "ip") != "127.0.0.1" || len(ua) == 0 || ua[0] != "Mozilla/5.0" {
			mockError(w, http.StatusBadRequest, 400, "invalid stream request body")
			return
		}
		m.mu.Lock()
		info, ok := m.streamCreate[mediaGUID]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "stream create not found")
			return
		}
		mockOK(w, map[string]any{"file_stream": info})
		return
	case strings.HasPrefix(path, "/v/api/v1/media/range/"):
		mediaGUID := strings.TrimPrefix(path, "/v/api/v1/media/range/")
		m.mu.Lock()
		data, ok := m.mediaFiles[mediaGUID]
		omit := m.omit416Range
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "media not found")
			return
		}
		mockServeBytes(w, r, "application/octet-stream", data, omit)
		return
	case strings.HasPrefix(path, "/v/api/v1/sys/img"):
		posterPath := strings.TrimPrefix(path, "/v/api/v1/sys/img")
		m.mu.Lock()
		img, ok := m.posters[posterPath]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "poster not found")
			return
		}
		if !strings.HasPrefix(img.contentType, "image/") {
			w.Header().Set("Content-Type", img.contentType)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(img.data)
			return
		}
		w.Header().Set("Content-Type", img.contentType)
		w.Header().Set("Cache-Control", "private, max-age=3600")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(img.data)
		return
	default:
		mockError(w, http.StatusNotFound, 404, "not found")
		return
	}
}

func (m *fnosMock) serveMusic(w http.ResponseWriter, r *http.Request, body []byte, path string) {
	switch path {
	case "/music/api/v1/user/password-login":
		if r.Method != http.MethodPost {
			mockError(w, http.StatusMethodNotAllowed, 405, "method")
			return
		}
		m.mu.Lock()
		m.sawPlainPassword = strings.Contains(string(body), mockFnosPass)
		m.mu.Unlock()
		payload := decodeMockBody(body)
		username := mockBodyString(payload, "username")
		pass := mockBodyString(payload, "password")
		deviceID := mockBodyString(payload, "deviceId")
		accepted := m.passwordAccepted(pass)
		if accepted {
			m.mu.Lock()
			m.sawSHA256Password = true
			if deviceID != "" {
				m.sawDeviceID = true
			}
			m.mu.Unlock()
		}
		if username != mockFnosUser || !accepted || deviceID == "" {
			mockError(w, http.StatusUnauthorized, 401, "invalid username or password")
			return
		}
		m.mu.Lock()
		m.musicLoginCount++
		m.musicToken = fmt.Sprintf("m-token-%d", m.musicLoginCount)
		token := m.musicToken
		m.mu.Unlock()
		mockOK(w, map[string]any{"userToken": token, "user": map[string]any{"id": "user-1", "name": mockFnosUser}})
		return
	case "/music/api/v1/track/list":
		m.mu.Lock()
		m.musicBusinessCount++
		unavailable := m.musicUnavailable
		items := append([]map[string]any(nil), m.tracks...)
		m.mu.Unlock()
		if !m.checkMusicToken(r) {
			m.rejectMusicAuth(w)
			return
		}
		if unavailable {
			mockError(w, http.StatusInternalServerError, 500, "music disabled token SECRET-TOKEN")
			return
		}
		m.servePagedMusicList(w, r, items)
		return
	}

	m.mu.Lock()
	m.musicBusinessCount++
	m.mu.Unlock()
	if !m.checkMusicToken(r) {
		m.rejectMusicAuth(w)
		return
	}

	switch {
	case path == "/music/api/v1/album/list":
		m.mu.Lock()
		items := append([]map[string]any(nil), m.albums...)
		m.mu.Unlock()
		m.servePagedMusicList(w, r, items)
		return
	case path == "/music/api/v1/album/detail":
		guid := r.URL.Query().Get("guid")
		m.mu.Lock()
		item, ok := m.albumMap[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "album not found")
			return
		}
		mockOK(w, item)
		return
	case path == "/music/api/v1/track/album-detail/list":
		guid := r.URL.Query().Get("albumGUID")
		m.mu.Lock()
		items, ok := m.albumTracks[guid]
		copied := append([]map[string]any(nil), items...)
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "album tracks not found")
			return
		}
		m.servePagedMusicList(w, r, copied)
		return
	case path == "/music/api/v1/playlist/list":
		m.mu.Lock()
		items := append([]map[string]any(nil), m.playlists...)
		m.mu.Unlock()
		m.servePagedMusicList(w, r, items)
		return
	case path == "/music/api/v1/playlist/detail":
		guid := r.URL.Query().Get("guid")
		m.mu.Lock()
		item, ok := m.playlistMap[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "playlist not found")
			return
		}
		mockOK(w, item)
		return
	case path == "/music/api/v1/track/playlist-detail/list":
		guid := r.URL.Query().Get("playlistGUID")
		m.mu.Lock()
		items, ok := m.playlistTracks[guid]
		copied := append([]map[string]any(nil), items...)
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "playlist tracks not found")
			return
		}
		m.servePagedMusicList(w, r, copied)
		return
	case path == "/music/api/v1/track/detail":
		guid := r.URL.Query().Get("guid")
		m.mu.Lock()
		track, ok := m.trackByGUID[guid]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "track not found")
			return
		}
		mockOK(w, track)
		return
	case path == "/music/api/v1/search/track":
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		m.mu.Lock()
		tracks := append([]map[string]any(nil), m.tracks...)
		m.mu.Unlock()
		needle := strings.ToLower(query)
		out := []map[string]any{}
		for _, tr := range tracks {
			title := strings.ToLower(mockBodyString(tr, "title"))
			if query == "*" || query == "全部" || (needle != "" && strings.Contains(title, needle)) {
				out = append(out, tr)
			}
		}
		mockOK(w, map[string]any{"list": out, "total": len(out)})
		return
	case path == "/music/api/v1/static/cover":
		coverID := r.URL.Query().Get("coverId")
		m.mu.Lock()
		img, ok := m.covers[coverID]
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "cover not found")
			return
		}
		w.Header().Set("Content-Type", img.contentType)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(img.data)
		return
	case path == "/music/api/v1/track/stream":
		guid := r.URL.Query().Get("guid")
		m.mu.Lock()
		data, ok := m.audioStreams[guid]
		omit := m.omit416Range
		m.mu.Unlock()
		if !ok {
			mockError(w, http.StatusNotFound, 404, "track stream not found")
			return
		}
		mockServeBytes(w, r, "application/octet-stream", data, omit)
		return
	default:
		mockError(w, http.StatusNotFound, 404, "not found")
		return
	}
}

func (m *fnosMock) servePagedMusicList(w http.ResponseWriter, r *http.Request, items []map[string]any) {
	page := mockParseInt(r.URL.Query().Get("page"), 1)
	// Intentionally cap the page size at 2 so client aggregation across pages is exercised.
	size := mockParseInt(r.URL.Query().Get("size"), 2)
	if size > 2 {
		size = 2
	}
	pageItems := mockPaginate(items, page, size)
	mockOK(w, map[string]any{"list": pageItems, "total": len(items)})
}

func (m *fnosMock) passwordAccepted(hash string) bool {
	m.mu.Lock()
	override := m.passwordOverride
	extra := m.extraPassword
	m.mu.Unlock()
	if override != "" {
		sum := sha256.Sum256([]byte(override))
		return hash == hex.EncodeToString(sum[:])
	}
	sum := sha256.Sum256([]byte(mockFnosPass))
	if hash == hex.EncodeToString(sum[:]) {
		return true
	}
	if extra != "" {
		sum2 := sha256.Sum256([]byte(extra))
		if hash == hex.EncodeToString(sum2[:]) {
			return true
		}
	}
	return false
}

func (m *fnosMock) rotatePassword(newPassword string) {
	m.mu.Lock()
	m.passwordOverride = newPassword
	m.videoToken = ""
	m.musicToken = ""
	m.mu.Unlock()
}

func (m *fnosMock) setExtraPassword(p string) {
	m.mu.Lock()
	m.extraPassword = p
	m.mu.Unlock()
}

func (m *fnosMock) setVideoUnavailable(v bool) {
	m.mu.Lock()
	m.videoUnavailable = v
	m.mu.Unlock()
}

func (m *fnosMock) setMusicUnavailable(v bool) {
	m.mu.Lock()
	m.musicUnavailable = v
	m.mu.Unlock()
}

func (m *fnosMock) setVideoRejectAll(v bool) {
	m.mu.Lock()
	m.videoRejectAll = v
	m.mu.Unlock()
}

func (m *fnosMock) setMusicRejectAll(v bool) {
	m.mu.Lock()
	m.musicRejectAll = v
	m.mu.Unlock()
}

func (m *fnosMock) setVideoBizAuthCode(v bool) {
	m.mu.Lock()
	m.videoBizAuthCode = v
	m.mu.Unlock()
}

func (m *fnosMock) setMusicBizAuthCode(v bool) {
	m.mu.Lock()
	m.musicBizAuthCode = v
	m.mu.Unlock()
}

func (m *fnosMock) setOmit416ContentRange(v bool) {
	m.mu.Lock()
	m.omit416Range = v
	m.mu.Unlock()
}

func (m *fnosMock) setVideoDelay(d time.Duration) {
	m.mu.Lock()
	m.videoDelay = d
	m.mu.Unlock()
}

func (m *fnosMock) setMusicDelay(d time.Duration) {
	m.mu.Lock()
	m.musicDelay = d
	m.mu.Unlock()
}

func (m *fnosMock) expireVideoToken() {
	m.mu.Lock()
	m.videoToken = ""
	m.mu.Unlock()
}

func (m *fnosMock) expireMusicToken() {
	m.mu.Lock()
	m.musicToken = ""
	m.mu.Unlock()
}

func (m *fnosMock) counts() (videoLogins, musicLogins, videoBusiness, musicBusiness int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.videoLoginCount, m.musicLoginCount, m.videoBusinessCount, m.musicBusinessCount
}

func (m *fnosMock) resetCounts() {
	m.mu.Lock()
	m.videoLoginCount = 0
	m.musicLoginCount = 0
	m.videoBusinessCount = 0
	m.musicBusinessCount = 0
	m.mu.Unlock()
}

func (m *fnosMock) requestLog() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.requests...)
}
