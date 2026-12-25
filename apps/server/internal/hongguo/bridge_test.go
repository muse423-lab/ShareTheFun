package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestBridgeClientExternalEpisodes(t *testing.T) {
	var hits atomic.Int32
	var gotAuth, gotSeries string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		gotAuth = r.Header.Get("Authorization")
		gotSeries = r.URL.Query().Get("seriesId")
		if r.URL.Path != "/episodes" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{
			"dramaId": "7710554229961673753",
			"title": "测试短剧",
			"cover": "https://img/cover.jpg",
			"description": "简介",
			"episodes": [
				{"id":"7710554236886469658","number":2,"title":"","duration":88,"cover":"","locked":true},
				{"id":"7710554236886469657","number":1,"title":"第一集","duration":69.12,"cover":"https://img/ep1.jpg","locked":false}
			]
		}`))
	}))
	defer srv.Close()

	bridge := NewAppBridge(AppBridgeOptions{
		ExternalURL:   srv.URL,
		ExternalToken: "bridge-token",
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if bridge == nil {
		t.Fatal("external bridge should be configured")
	}
	res, err := bridge.Episodes(context.Background(), "7710554229961673753")
	if err != nil {
		t.Fatalf("Episodes: %v", err)
	}
	if hits.Load() != 1 || gotAuth != "Bearer bridge-token" || gotSeries != "7710554229961673753" {
		t.Fatalf("request auth=%q series=%q hits=%d", gotAuth, gotSeries, hits.Load())
	}
	if res.DramaID != "7710554229961673753" || res.Title != "测试短剧" || res.Cover != "https://img/cover.jpg" || res.Description != "简介" {
		t.Fatalf("result meta = %+v", res)
	}
	if len(res.Episodes) != 2 {
		t.Fatalf("episodes = %d, want 2", len(res.Episodes))
	}
	first, second := res.Episodes[0], res.Episodes[1]
	if first.Number != 1 || second.Number != 2 {
		t.Fatalf("episodes not sorted: %+v", res.Episodes)
	}
	if first.ID != "7710554236886469657" || first.Title != "第一集" || first.Duration != 69.12 ||
		first.Cover != "https://img/ep1.jpg" || first.Locked {
		t.Fatalf("first episode = %+v", first)
	}
	if second.Title != "第2集" || second.Cover != "https://img/cover.jpg" || second.Locked || second.Duration != 88 {
		t.Fatalf("second episode = %+v", second)
	}
	if err := bridge.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Invalid series id rejected locally.
	before := hits.Load()
	if _, err := bridge.Episodes(context.Background(), "bad id!"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid series err = %v, want ErrInvalidInput", err)
	}
	if hits.Load() != before {
		t.Fatal("invalid series should not call bridge")
	}
}

func TestBridgeClientExternalErrors(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"http 502", http.StatusBadGateway, `{"error":{"code":"upstream"}}`},
		{"malformed", http.StatusOK, `not json`},
		{"empty episodes", http.StatusOK, `{"dramaId":"12345678","episodes":[]}`},
		{"invalid episodes", http.StatusOK, `{"dramaId":"12345678","episodes":[{"id":"bad id!"}]}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			bridge := NewAppBridge(AppBridgeOptions{ExternalURL: srv.URL, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
			if bridge == nil {
				t.Fatal("bridge nil")
			}
			if _, err := bridge.Episodes(context.Background(), "7710554229961673753"); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestNewAppBridgeDiscovery(t *testing.T) {
	if NewAppBridge(AppBridgeOptions{ExternalURL: "ftp://127.0.0.1:1"}) != nil {
		t.Fatal("non-http external URL should be rejected")
	}
	if NewAppBridge(AppBridgeOptions{
		RuntimeDir: filepath.Join(t.TempDir(), "missing-runtime"),
		Logger:     slog.New(slog.NewTextHandler(io.Discard, nil)),
	}) != nil {
		t.Fatal("bridge should be disabled without external URL or valid runtime")
	}

	runtimeDir := t.TempDir()
	write := func(rel string) {
		p := filepath.Join(runtimeDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("python/python.exe")
	write("jre/bin/java.exe")
	write("sign/domestic-sign.jar")
	write("sign/unidbg-sign.jar")
	write("capture/domestic/libmetasec_ml.so")
	write("capture/domestic/libc++_shared.so")
	write("capture/domestic/sdk-metadata.bin")
	if got := ResolveRuntimeDir(runtimeDir); got == "" {
		t.Fatal("valid runtime dir not resolved")
	}
	missing := filepath.Join(t.TempDir(), "missing")
	if got := ResolveRuntimeDir(missing); got != "" {
		t.Fatalf("missing runtime = %q", got)
	}

	scriptDir := t.TempDir()
	script := filepath.Join(scriptDir, "bridge.py")
	if err := os.WriteFile(script, []byte("# stub\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	serviceDir := t.TempDir()
	for _, rel := range []string{
		"device_identity.py", "device_registration.py", "network.py", "rank_metadata.py",
		"search_protocol.py", "vendor/hongguo.py", "vendor/safeguards.py", "vendor/__init__.py",
	} {
		p := filepath.Join(serviceDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if got := FindBridgeScript(runtimeDir, script); got != script {
		t.Fatalf("FindBridgeScript = %q, want %q", got, script)
	}
	if got := ResolveBridgeServiceDir(serviceDir, runtimeDir, script); got != serviceDir {
		t.Fatalf("ResolveBridgeServiceDir = %q, want %q", got, serviceDir)
	}
	if got := ResolveBridgeServiceDir(missing, runtimeDir, script); got != "" {
		t.Fatalf("missing explicit service dir resolved to %q", got)
	}
	disabled := NewAppBridge(AppBridgeOptions{
		RuntimeDir: runtimeDir, ScriptPath: script, ServiceDir: missing,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if disabled != nil {
		t.Fatal("bridge should be disabled when service dir is missing")
	}
	enabled := NewAppBridge(AppBridgeOptions{
		RuntimeDir: runtimeDir, ScriptPath: script, ServiceDir: serviceDir,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if enabled == nil {
		t.Fatal("complete local bridge config should be enabled")
	}
	if enabled.dataDir != filepath.Join(filepath.Dir(runtimeDir), "hongguo-data") {
		// filepath.Dir(runtimeDir) is the temp parent; data dir derived next to it.
		if !strings.HasSuffix(enabled.dataDir, "hongguo-data") {
			t.Fatalf("default dataDir = %q", enabled.dataDir)
		}
	}
	_ = enabled.Close()
}

func TestConvertBridgeEpisodes(t *testing.T) {
	payload := &bridgeEpisodesJSON{
		Title: "T",
		Episodes: []bridgeEpisodeJSON{
			{ID: "1000000000000000001", Number: 2, Title: "ep2", Duration: 10},
			{ID: "1000000000000000000", Number: 1, Title: "", Duration: -1},
			{ID: "bad id", Number: 3},
		},
	}
	res, err := convertBridgeEpisodes("series", payload)
	if err != nil {
		t.Fatalf("convert: %v", err)
	}
	if res.DramaID != "series" || res.Title != "T" || len(res.Episodes) != 2 {
		t.Fatalf("result = %+v", res)
	}
	if res.Episodes[0].ID != "1000000000000000000" || res.Episodes[0].Title != "第1集" || res.Episodes[0].Duration != 0 {
		t.Fatalf("ep1 = %+v", res.Episodes[0])
	}
	if res.Episodes[1].ID != "1000000000000000001" || res.Episodes[1].Number != 2 {
		t.Fatalf("ep2 = %+v", res.Episodes[1])
	}
	if _, err := convertBridgeEpisodes("series", &bridgeEpisodesJSON{}); err == nil {
		t.Fatal("empty payload should fail")
	}
}

type fakeAppBridge struct {
	result *EpisodesResult
	err    error
	calls  int

	playResult *AppBridgePlayResult
	playErr    error
	playCalls  int
	lastVid    string
	lastCookie string
	lastToken  string
}

func (f *fakeAppBridge) Episodes(_ context.Context, seriesID string) (*EpisodesResult, error) {
	f.calls++
	if f.result != nil {
		cp := *f.result
		cp.DramaID = seriesID
		return &cp, nil
	}
	return nil, f.err
}

func (f *fakeAppBridge) Play(_ context.Context, _ string, vid, cookie, token string) (*AppBridgePlayResult, error) {
	f.playCalls++
	f.lastVid = vid
	f.lastCookie = cookie
	f.lastToken = token
	return f.playResult, f.playErr
}

func TestWebProviderEpisodesUsesBridgeFirst(t *testing.T) {
	bridge := &fakeAppBridge{result: &EpisodesResult{
		DramaID: "s",
		Title:   "App 短剧",
		Episodes: []Episode{
			{ID: "7710554236886469657", Number: 1, Title: "第1集", Duration: 69.12},
			{ID: "7710554243119205401", Number: 10, Title: "第10集", Duration: 88.5},
		},
	}}
	wp := &WebProvider{browserPath: "", logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	wp.SetAppBridge(bridge)
	res, err := wp.Episodes(context.Background(), "7710554229961673753", "")
	if err != nil {
		t.Fatalf("Episodes: %v", err)
	}
	if bridge.calls != 1 || len(res.Episodes) != 2 || res.Title != "App 短剧" {
		t.Fatalf("result = %+v calls=%d", res, bridge.calls)
	}
	if res.Episodes[0].ID != "7710554236886469657" || res.Episodes[0].Locked || res.Episodes[1].ID != "7710554243119205401" {
		t.Fatalf("episodes = %+v", res.Episodes)
	}
	if got := wp.lookupEpisodeDuration("7710554229961673753", "7710554236886469657"); got != 69.12 {
		t.Fatalf("cached duration = %v, want 69.12", got)
	}
	_ = wp.Close()
}

func TestWebProviderEpisodesBridgeFallbackWhenBridgeFails(t *testing.T) {
	// A failing bridge with no browser available should fall back to the
	// website path and surface the browser/upstream error instead of the bridge
	// error details.
	bridge := &fakeAppBridge{err: fmt.Errorf("bridge down")}
	wp := &WebProvider{browserPath: filepath.Join(t.TempDir(), "no-such-browser"), logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	wp.SetAppBridge(bridge)
	if _, err := wp.Episodes(context.Background(), "7710554229961673753", ""); err == nil {
		t.Fatal("expected fallback website path to fail without a browser")
	}
	if bridge.calls != 1 {
		t.Fatalf("bridge calls = %d", bridge.calls)
	}
}

func TestBridgeClientReadsLocalReadyHandshakeUnauthorized(t *testing.T) {
	// External bridge bearer token is sent verbatim; bridge errors do not echo
	// the token.
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"code":"unauthorized"}}`))
	}))
	defer srv.Close()
	bridge := NewAppBridge(AppBridgeOptions{ExternalURL: srv.URL, ExternalToken: "secret-token", Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	_, err := bridge.Episodes(context.Background(), "7710554229961673753")
	if err == nil {
		t.Fatal("expected unauthorized error")
	}
	if auth != "Bearer secret-token" {
		t.Fatalf("auth header = %q", auth)
	}
	if strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("error leaked bridge token: %v", err)
	}
}

func TestBridgeClientExternalPlay(t *testing.T) {
	var gotAuth, gotPath string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		_, _ = w.Write([]byte(`{"seriesId":"7710554229961673753","vid":"7710554243119205401","tracks":[
			{"main_url":"https://cdn.example/enc.m3u8","backup_urls":[],"encrypt":true,"spade_a":"spade","codec_type":"hevc","definition":"1080p","width":1920,"height":1080},
			{"main_url":"https://cdn.example/ok.mp4","backup_urls":["https://cdn.example/backup.mp4"],"encrypt":false,"codec_type":"avc1","definition":"720p","width":1280,"height":720}
		]}`))
	}))
	defer srv.Close()
	bridge := NewAppBridge(AppBridgeOptions{ExternalURL: srv.URL, ExternalToken: "bridge-token", Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if bridge == nil {
		t.Fatal("bridge nil")
	}
	res, err := bridge.Play(context.Background(), "7710554229961673753", "7710554243119205401", "sessionid=abc", "tt-token")
	if err != nil {
		t.Fatalf("Play: %v", err)
	}
	if gotPath != "/play" || gotAuth != "Bearer bridge-token" {
		t.Fatalf("path=%q auth=%q", gotPath, gotAuth)
	}
	if gotBody["seriesId"] != "7710554229961673753" || gotBody["vid"] != "7710554243119205401" ||
		gotBody["cookie"] != "sessionid=abc" || gotBody["token"] != "tt-token" {
		t.Fatalf("play request body = %#v", gotBody)
	}
	if len(res.Tracks) != 2 || res.Tracks[1].MainURL != "https://cdn.example/ok.mp4" || res.Tracks[1].Encrypt {
		t.Fatalf("play result = %+v", res)
	}
	info, found, encrypted := selectBridgePlayInfo(res, 69.12)
	if !found || !encrypted || info == nil || info.URL != "https://cdn.example/ok.mp4" || info.Duration != 69.12 {
		t.Fatalf("selected = %+v found=%v encrypted=%v", info, found, encrypted)
	}

	// Bridge errors and token size checks.
	if _, err := bridge.Play(context.Background(), "bad id!", "7710554243119205401", "", ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid input err = %v", err)
	}
	if _, err := bridge.Play(context.Background(), "7710554229961673753", "7710554243119205401", strings.Repeat("a", 16385), ""); err == nil {
		t.Fatal("oversized cookie should be rejected")
	}
}

func TestBridgeClientPrepareAndMedia(t *testing.T) {
	mediaToken := strings.Repeat("a", 32)
	var prepareAuth string
	var prepareBody map[string]any
	var mediaAuth, mediaRange string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/prepare":
			prepareAuth = r.Header.Get("Authorization")
			_ = json.NewDecoder(r.Body).Decode(&prepareBody)
			_, _ = w.Write([]byte(`{"token":"` + mediaToken + `","size":12345}`))
		case r.URL.Path == "/media/"+mediaToken:
			mediaAuth = r.Header.Get("Authorization")
			mediaRange = r.Header.Get("Range")
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Range", "bytes 0-2/3")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write([]byte("abc"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	bridge := NewAppBridge(AppBridgeOptions{ExternalURL: srv.URL, ExternalToken: "bridge-token", Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if bridge == nil {
		t.Fatal("bridge nil")
	}
	prepared, err := bridge.PrepareTrack(context.Background(), AppBridgePrepareRequest{
		SeriesID:   "7710554229961673753",
		Vid:        "7710554243119205401",
		URLs:       []string{"https://cdn.example/a.mp4", "http://insecure.example/b.mp4", "https://cdn.example/a.mp4", "https://cdn.example/b.mp4"},
		Encrypt:    true,
		SpadeA:     "spade",
		CodecType:  "hevc",
		Definition: "1080p",
		Size:       4096,
	})
	if err != nil {
		t.Fatalf("PrepareTrack: %v", err)
	}
	if prepared.Token != mediaToken || prepared.Size != 12345 {
		t.Fatalf("prepared = %+v", prepared)
	}
	if prepareAuth != "Bearer bridge-token" {
		t.Fatalf("prepare auth = %q", prepareAuth)
	}
	urls, _ := prepareBody["urls"].([]any)
	if len(urls) != 2 || urls[0] != "https://cdn.example/a.mp4" || urls[1] != "https://cdn.example/b.mp4" {
		t.Fatalf("prepare urls = %#v", prepareBody["urls"])
	}
	if prepareBody["seriesId"] != "7710554229961673753" || prepareBody["vid"] != "7710554243119205401" ||
		prepareBody["encrypt"] != true || prepareBody["spade_a"] != "spade" || prepareBody["codec_type"] != "hevc" ||
		prepareBody["definition"] != "1080p" {
		t.Fatalf("prepare body = %#v", prepareBody)
	}
	resp, err := bridge.OpenMedia(context.Background(), mediaToken, "bytes=0-2")
	if err != nil {
		t.Fatalf("OpenMedia: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent || string(body) != "abc" || mediaRange != "bytes=0-2" || mediaAuth != "Bearer bridge-token" {
		t.Fatalf("media status=%d body=%q range=%q auth=%q", resp.StatusCode, body, mediaRange, mediaAuth)
	}
	if _, err := bridge.OpenMedia(context.Background(), "bad token", ""); err == nil {
		t.Fatal("invalid media token should be rejected")
	}
	if _, err := bridge.PrepareTrack(context.Background(), AppBridgePrepareRequest{SeriesID: "bad id!", Vid: "7710554243119205401", URLs: []string{"https://cdn.example/a.mp4"}}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid series err = %v", err)
	}
	if _, err := bridge.PrepareTrack(context.Background(), AppBridgePrepareRequest{SeriesID: "7710554229961673753", Vid: "7710554243119205401", URLs: []string{"http://insecure.example/a.mp4"}}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid url err = %v", err)
	}

	badRequest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer badRequest.Close()
	badBridge := NewAppBridge(AppBridgeOptions{ExternalURL: badRequest.URL, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if _, err := badBridge.PrepareTrack(context.Background(), AppBridgePrepareRequest{SeriesID: "7710554229961673753", Vid: "7710554243119205401", URLs: []string{"https://cdn.example/a.mp4"}}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("prepare 400 err = %v", err)
	}
}

func TestSelectBridgePlayInfoPrefersCompatibleAndSkipsEncrypted(t *testing.T) {
	res := &AppBridgePlayResult{Tracks: []AppBridgeTrack{
		{MainURL: "https://cdn.example/enc.mp4", Encrypt: true, CodecType: "avc1", Width: 3840, Height: 2160},
		{MainURL: "https://cdn.example/hevc.mp4", CodecType: "hevc", Width: 1920, Height: 1080},
		{MainURL: "", BackupURLs: []string{"javascript:bad", "https://cdn.example/avc-720.mp4"}, CodecType: "avc1", Definition: "720p", Width: 1280, Height: 720},
	}}
	info, found, encrypted := selectBridgePlayInfo(res, 0)
	if !found || !encrypted || info.URL != "https://cdn.example/avc-720.mp4" {
		// H.264/AVC is preferred over HEVC even at a lower resolution.
		t.Fatalf("selection = %+v found=%v encrypted=%v", info, found, encrypted)
	}

	allEncrypted := &AppBridgePlayResult{Tracks: []AppBridgeTrack{
		{MainURL: "https://cdn.example/enc1.mp4", Encrypt: true},
		{MainURL: "", Encrypt: true},
	}}
	info, found, encrypted = selectBridgePlayInfo(allEncrypted, 10)
	if found || info != nil || !encrypted {
		t.Fatalf("encrypted-only selection = %+v found=%v encrypted=%v", info, found, encrypted)
	}
	if info, found, encrypted := selectBridgePlayInfo(&AppBridgePlayResult{Tracks: []AppBridgeTrack{{MainURL: "ftp://bad"}}}, 0); found || info != nil || encrypted {
		t.Fatalf("invalid-url selection = %+v found=%v encrypted=%v", info, found, encrypted)
	}
}
