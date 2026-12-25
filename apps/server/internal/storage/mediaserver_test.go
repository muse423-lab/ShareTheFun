package storage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

func mediaTestServer(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var logins atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		token := r.Header.Get("X-Emby-Token")
		authed := token == "tok1" || token == "api-key-1"
		if !authed && r.URL.Path != "/Users/AuthenticateByName" {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/Users/AuthenticateByName" && r.Method == http.MethodPost:
			logins.Add(1)
			if !strings.Contains(r.Header.Get("X-Emby-Authorization"), `Client="ShareTheFun"`) {
				http.Error(w, "missing client header", http.StatusBadRequest)
				return
			}
			if token == "" && r.Header.Get("Authorization") == "" {
				http.Error(w, "missing auth header", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"AccessToken":"tok1","User":{"Id":"user1","Name":"alice"}}`))
		case r.URL.Path == "/Users/Me":
			if r.Header.Get("X-Emby-Token") == "api-key-1" {
				http.Error(w, "api key has no user", http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"Id":"user1","Name":"alice"}`))
		case r.URL.Path == "/Users":
			if r.Header.Get("X-Emby-Token") != "api-key-1" {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			_, _ = w.Write([]byte(`[{"Id":"user2","Name":"media","Policy":{"IsAdministrator":true}}]`))
		case r.URL.Path == "/UserViews":
			if r.Header.Get("X-Emby-Token") != "api-key-1" && r.Header.Get("X-Emby-Token") != "tok1" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			if r.URL.Query().Get("userId") == "" {
				http.Error(w, "missing userId", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"Items":[
				{"Id":"libMovies","Name":"电影","CollectionType":"movies"},
				{"Id":"libLive","Name":"Live TV","CollectionType":"livetv"},
				{"Id":"libMusic","Name":"音乐","CollectionType":"music"}
			]}`))
		case r.URL.Path == "/Users/user1/Views" || r.URL.Path == "/Users/user2/Views":
			_, _ = w.Write([]byte(`{"Items":[
				{"Id":"libMovies","Name":"电影","CollectionType":"movies"},
				{"Id":"libLive","Name":"Live TV","CollectionType":"livetv"},
				{"Id":"libMusic","Name":"音乐","CollectionType":"music"}
			]}`))
		case r.URL.Path == "/Users/user1/Items" || r.URL.Path == "/Users/user2/Items" || r.URL.Path == "/Items":
			parent := r.URL.Query().Get("ParentId")
			if parent == "" {
				parent = r.URL.Query().Get("parentId")
			}
			searchTerm := r.URL.Query().Get("SearchTerm")
			if searchTerm == "" {
				searchTerm = r.URL.Query().Get("searchTerm")
			}
			if searchTerm != "" {
				include := r.URL.Query().Get("IncludeItemTypes")
				if include == "" {
					include = r.URL.Query().Get("includeItemTypes")
				}
				if strings.Contains(include, "MusicAlbum") && !strings.Contains(include, "Audio") {
					_, _ = w.Write([]byte(`{"Items":[],"TotalRecordCount":0}`))
					return
				}
				_, _ = w.Write([]byte(`{"Items":[` + searchItemJSON(searchTerm) + `],"TotalRecordCount":1}`))
				return
			}
			switch parent {
			case "libMovies":
				_, _ = w.Write([]byte(`{"Items":[
					{"Id":"movie1","Name":"The Matrix","Type":"Movie","RunTimeTicks":6000000000,
					 "ImageTags":{"Primary":"tag1"},
					 "MediaSources":[{"Id":"src1","Container":"mp4","Size":1000000,"MediaStreams":[{"Type":"Video","Height":1080}]}]},
					{"Id":"series1","Name":"My Show","Type":"Series","IsFolder":true},
					{"Id":"movie2","Name":"Dune","Type":"Movie","MediaSources":[
						{"Id":"s1","Container":"mkv","Size":4000000000,"MediaStreams":[{"Type":"Video","Height":1080}]},
						{"Id":"s2","Container":"mkv","Size":8000000000,"MediaStreams":[{"Type":"Video","Height":2160}]}
					]}
				]}`))
			case "series1":
				_, _ = w.Write([]byte(`{"Items":[{"Id":"season1","Name":"Season 1","Type":"Season","IsFolder":true}]}`))
			case "season1":
				_, _ = w.Write([]byte(`{"Items":[
					{"Id":"ep1","Name":"Pilot","Type":"Episode","SeriesName":"My Show","ParentIndexNumber":1,"IndexNumber":2,
					 "RunTimeTicks":3000000000,"MediaSources":[{"Id":"esrc","Container":"mkv","Size":500000000}]}
				]}`))
			case "libMusic":
				_, _ = w.Write([]byte(`{"Items":[{"Id":"album1","Name":"Album One","Type":"MusicAlbum","IsFolder":true}]}`))
			case "album1":
				_, _ = w.Write([]byte(`{"Items":[
					{"Id":"audio1","Name":"Song One","Type":"Audio","Album":"Album One","AlbumId":"album1",
					 "Artists":["Artist A"],"AlbumPrimaryImageTag":"atag","RunTimeTicks":1200000000,
					 "MediaSources":[{"Id":"asrc","Container":"flac","Size":20000000}]}
				]}`))
			default:
				http.NotFound(w, r)
			}
		case strings.HasPrefix(r.URL.Path, "/Users/user1/Items/"):
			id := strings.TrimPrefix(r.URL.Path, "/Users/user1/Items/")
			writeMediaTestItem(w, id)
		case strings.HasPrefix(r.URL.Path, "/Items/") && strings.HasSuffix(r.URL.Path, "/PlaybackInfo"):
			if r.Method != http.MethodPost {
				http.Error(w, "method", http.StatusMethodNotAllowed)
				return
			}
			body, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(body), `"EnableDirectPlay":false`) {
				http.Error(w, "missing playback body", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"MediaSources":[{"Id":"src1","TranscodingUrl":"/videos/movie1/master.m3u8?MediaSourceId=src1&VideoCodec=h264&AudioCodec=aac&api_key=SECRET"}],"PlaySessionId":"ps1"}`))
		case strings.HasPrefix(strings.ToLower(r.URL.Path), "/videos/") && strings.HasSuffix(strings.ToLower(r.URL.Path), "/master.m3u8"):
			if r.Header.Get("X-Emby-Token") == "" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nmain.m3u8?api_key=SECRET&PlaySessionId=ps1\n"))
		case strings.HasPrefix(strings.ToLower(r.URL.Path), "/videos/") && strings.HasSuffix(strings.ToLower(r.URL.Path), "/stream"):
			if r.Header.Get("Range") != "bytes=10-12" {
				http.Error(w, "missing range", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Range", "bytes 10-12/100")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("abc"))
		case strings.HasPrefix(r.URL.Path, "/Audio/") && strings.HasSuffix(r.URL.Path, "/Lyrics"):
			_, _ = w.Write([]byte(`{"Lyrics":[{"Text":"Hello","Start":10000000},{"Text":"World","Start":15000000}]}`))
		case strings.HasPrefix(r.URL.Path, "/Audio/") && strings.HasSuffix(r.URL.Path, "/stream.mp3"):
			if r.URL.Query().Get("static") != "false" || r.URL.Query().Get("AudioCodec") != "mp3" {
				http.Error(w, "missing transcode params", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write([]byte("MP3DATA"))
		case strings.HasPrefix(r.URL.Path, "/Items/") && strings.HasSuffix(r.URL.Path, "/Images/Primary"):
			if strings.Contains(r.URL.Path, "/missing/") {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("JPEGDATA"))
		case r.URL.Path == "/videos/movie1/main.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts?api_key=SECRET\n"))
		case r.URL.Path == "/videos/movie1/seg0.ts":
			if r.Header.Get("X-Emby-Token") == "" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "video/mp2t")
			_, _ = w.Write([]byte("SEGMENT"))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &logins
}

func searchItemJSON(term string) string {
	if strings.Contains(strings.ToLower(term), "song") || strings.Contains(strings.ToLower(term), "artist") {
		return `{"Id":"audio1","Name":"Song One","Type":"Audio","Album":"Album One","AlbumId":"album1","Artists":["Artist A"],"MediaSources":[{"Id":"asrc","Container":"flac","Size":20000000}]}`
	}
	return `{"Id":"movie1","Name":"The Matrix","Type":"Movie","MediaSources":[{"Id":"src1","Container":"mp4","Size":1000000,"MediaStreams":[{"Type":"Video","Height":1080}]}]}`
}

func writeMediaTestItem(w http.ResponseWriter, id string) {
	switch id {
	case "libMovies":
		_, _ = w.Write([]byte(`{"Id":"libMovies","Name":"电影","Type":"CollectionFolder"}`))
	case "series1":
		_, _ = w.Write([]byte(`{"Id":"series1","Name":"My Show","Type":"Series"}`))
	case "season1":
		_, _ = w.Write([]byte(`{"Id":"season1","Name":"Season 1","Type":"Season"}`))
	case "audio1":
		_, _ = w.Write([]byte(`{"Id":"audio1","Name":"Song One","Type":"Audio","Album":"Album One","AlbumId":"album1"}`))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func TestMediaServerListSearchAndHelpers(t *testing.T) {
	srv, logins := mediaTestServer(t)
	cfg := Config{
		Kind:        KindEmby,
		Endpoint:    srv.URL,
		Credentials: Credentials{Username: "alice", Password: "pw"},
	}
	s := New()
	ctx := context.Background()

	libraries, err := s.List(ctx, cfg, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(libraries) != 2 || libraries[0].Name != "电影" || libraries[1].Name != "音乐" {
		t.Fatalf("libraries = %+v", libraries)
	}
	if libraries[0].ItemType != "library" || !libraries[0].IsDir {
		t.Fatalf("library metadata = %+v", libraries[0])
	}

	entries, err := s.List(ctx, cfg, "libMovies")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 4 {
		t.Fatalf("movies entries = %+v", entries)
	}
	var matrix, dune []Entry
	var series *Entry
	for i := range entries {
		e := entries[i]
		switch {
		case strings.HasPrefix(e.Name, "The Matrix"):
			matrix = append(matrix, e)
		case strings.HasPrefix(e.Name, "Dune"):
			dune = append(dune, e)
		case e.Name == "My Show":
			series = &entries[i]
		}
	}
	if len(matrix) != 1 || matrix[0].Name != "The Matrix" || matrix[0].ItemType != "movie" || !matrix[0].HasThumbnail {
		t.Fatalf("matrix = %+v", matrix)
	}
	if _, mt, _, ok := ParseMediaServerPath(matrix[0].Path); !ok || mt != "vod" {
		t.Fatalf("matrix path invalid: %s", matrix[0].Path)
	}
	if len(dune) != 2 || !strings.Contains(dune[0].Name, "1080p") || !strings.Contains(dune[1].Name, "4K") {
		t.Fatalf("dune versions = %+v", dune)
	}
	if dune[0].Path == dune[1].Path {
		t.Fatalf("multi versions share path: %s", dune[0].Path)
	}
	if series == nil || !series.IsDir || series.ItemType != "series" {
		t.Fatalf("series = %+v", series)
	}

	seasons, err := s.List(ctx, cfg, series.Path)
	if err != nil || len(seasons) != 1 || seasons[0].Name != "Season 1" || !seasons[0].IsDir {
		t.Fatalf("seasons = %+v err=%v", seasons, err)
	}
	episodes, err := s.List(ctx, cfg, seasons[0].Path)
	if err != nil || len(episodes) != 1 || episodes[0].Name != "My Show S01E02 Pilot" || episodes[0].MediaType != "vod" {
		t.Fatalf("episodes = %+v err=%v", episodes, err)
	}
	if episodes[0].DisplayPath != "My Show · " && !strings.HasPrefix(episodes[0].DisplayPath, "My Show") {
		t.Fatalf("episode display path = %q", episodes[0].DisplayPath)
	}

	music, err := s.List(ctx, cfg, "libMusic")
	if err != nil || len(music) != 1 || music[0].Name != "Album One" || !music[0].IsDir {
		t.Fatalf("music = %+v err=%v", music, err)
	}
	songs, err := s.List(ctx, cfg, music[0].Path)
	if err != nil || len(songs) != 1 || songs[0].Name != "Song One" || songs[0].MediaType != "audio" ||
		songs[0].Artist != "Artist A" || songs[0].Album != "Album One" || songs[0].Duration != 120 {
		t.Fatalf("songs = %+v err=%v", songs, err)
	}

	searchWatch, hasMore, err := s.SearchMedia(ctx, cfg, "matrix", "watch", 0, 50)
	if err != nil || hasMore || len(searchWatch) != 1 || searchWatch[0].ItemType != "movie" {
		t.Fatalf("watch search = %+v hasMore=%v err=%v", searchWatch, hasMore, err)
	}
	searchListen, _, err := s.SearchMedia(ctx, cfg, "song", "listen", 0, 50)
	if err != nil || len(searchListen) != 1 || searchListen[0].MediaType != "audio" {
		t.Fatalf("listen search = %+v err=%v", searchListen, err)
	}

	crumbs, err := s.Breadcrumbs(ctx, cfg, "libMovies/series1")
	if err != nil || len(crumbs) != 2 || crumbs[0].Name != "电影" || crumbs[1].Name != "My Show" {
		t.Fatalf("breadcrumbs = %+v err=%v", crumbs, err)
	}

	stream, err := s.Open(ctx, cfg, episodes[0].Path, "bytes=10-12")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if stream.StatusCode != http.StatusPartialContent || string(body) != "abc" {
		t.Fatalf("stream status=%d body=%q", stream.StatusCode, body)
	}

	img, ct, err := s.FetchImage(ctx, cfg, matrix[0].Path, 160)
	if err != nil || ct != "image/jpeg" || string(img) != "JPEGDATA" {
		t.Fatalf("image ct=%q body=%q err=%v", ct, img, err)
	}
	if _, _, err := s.FetchImage(ctx, cfg, songs[0].Path, 160); err != nil {
		t.Fatalf("audio album fallback image err=%v", err)
	}

	lyrics, err := s.FetchLyrics(ctx, cfg, songs[0].Path)
	if err != nil || !strings.Contains(lyrics, "[00:01.00]Hello") || !strings.Contains(lyrics, "[00:01.50]World") {
		t.Fatalf("lyrics = %q err=%v", lyrics, err)
	}
	transcoded, err := s.OpenMediaAudioTranscode(ctx, cfg, songs[0].Path, "")
	if err != nil {
		t.Fatalf("audio transcode err=%v", err)
	}
	mp3, _ := io.ReadAll(transcoded.Body)
	_ = transcoded.Body.Close()
	if string(mp3) != "MP3DATA" {
		t.Fatalf("transcoded audio = %q", mp3)
	}

	if logins.Load() != 1 {
		t.Fatalf("login calls = %d, want 1 (cached session)", logins.Load())
	}
}

func TestMediaServerAPIKeyHLSAndJellyfinPaths(t *testing.T) {
	srv, logins := mediaTestServer(t)
	s := New()
	ctx := context.Background()

	apiCfg := Config{Kind: KindEmby, Endpoint: srv.URL, Credentials: Credentials{Token: "api-key-1"}}
	libs, err := s.List(ctx, apiCfg, "")
	if err != nil || len(libs) != 2 {
		t.Fatalf("api key list = %+v err=%v", libs, err)
	}
	if logins.Load() != 0 {
		t.Fatalf("api key should not login, got %d", logins.Load())
	}

	// Jellyfin uses /UserViews?userId= and /Items?userId=.
	jfCfg := Config{Kind: KindJellyfin, Endpoint: srv.URL, Credentials: Credentials{Token: "api-key-1"}}
	libs, err = s.List(ctx, jfCfg, "")
	if err != nil || len(libs) != 2 {
		t.Fatalf("jellyfin views = %+v err=%v", libs, err)
	}
	entries, err := s.List(ctx, jfCfg, "libMovies")
	if err != nil || len(entries) != 4 {
		t.Fatalf("jellyfin items = %+v err=%v", entries, err)
	}

	pl, err := s.OpenHLSMaster(ctx, apiCfg, "movie1~v~c3JjMQ")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(pl.Body), "main.m3u8") {
		t.Fatalf("master playlist = %q", pl.Body)
	}
	target, err := url.Parse("main.m3u8?api_key=SECRET&PlaySessionId=ps1")
	if err != nil {
		t.Fatal(err)
	}
	abs := pl.BaseURL.ResolveReference(target)
	upstream, ok := MediaTargetURL(apiCfg, abs.String())
	if !ok || strings.Contains(strings.ToLower(upstream), "api_key") {
		t.Fatalf("media target = %q ok=%v", upstream, ok)
	}
	cleaned := CleanMediaTargetURL(abs)
	if strings.Contains(strings.ToLower(cleaned), "api_key") {
		t.Fatalf("cleaned URL leaks api_key: %s", cleaned)
	}
	if _, err := ValidateMediaHLSAssetURL(apiCfg, "https://evil.example/seg.ts"); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("external target err = %v", err)
	}

	mainURL := srv.URL + "/videos/movie1/main.m3u8?PlaySessionId=ps1"
	asset, err := s.OpenHLSAsset(ctx, apiCfg, mainURL, "")
	if err != nil || asset.Playlist == nil || !strings.Contains(string(asset.Playlist.Body), "seg0.ts") {
		t.Fatalf("hls asset = %+v err=%v", asset, err)
	}
	segAsset, err := s.OpenHLSAsset(ctx, apiCfg, srv.URL+"/videos/movie1/seg0.ts", "")
	if err != nil || segAsset.Stream == nil {
		t.Fatalf("segment asset = %+v err=%v", segAsset, err)
	}
	segBody, _ := io.ReadAll(segAsset.Stream.Body)
	_ = segAsset.Stream.Body.Close()
	if string(segBody) != "SEGMENT" {
		t.Fatalf("segment body = %q", segBody)
	}
}

func TestRewriteMediaPlaylist(t *testing.T) {
	base, _ := url.Parse("http://media.local/videos/1/master.m3u8")
	body := []byte("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4,\nseg0.ts?x=1\n")
	out := string(RewriteMediaPlaylist(body, base, func(u *url.URL) string {
		return "proxy?u=" + url.QueryEscape(u.String())
	}))
	if !strings.Contains(out, `URI="proxy?u=http%3A%2F%2Fmedia.local%2Fvideos%2F1%2Fkey.bin"`) ||
		!strings.Contains(out, "proxy?u=http%3A%2F%2Fmedia.local%2Fvideos%2F1%2Fseg0.ts%3Fx%3D1") {
		t.Fatalf("rewritten playlist = %s", out)
	}
}
