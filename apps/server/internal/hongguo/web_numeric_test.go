package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
)

func TestIsNumericMobileVideoID(t *testing.T) {
	for _, id := range []string{"7710554236886469657", "12345678", "123456789012345678901234"} {
		if !isNumericMobileVideoID(id) {
			t.Errorf("isNumericMobileVideoID(%q) = false", id)
		}
	}
	for _, id := range []string{"", "1234", "v1_7PNRlkzKl6S3sdAhDTgBd_fZwCg", "12345678a", "1234567890123456789012345", "locked-1"} {
		if isNumericMobileVideoID(id) {
			t.Errorf("isNumericMobileVideoID(%q) = true", id)
		}
	}
}

func TestExtractPlayInfoResponse(t *testing.T) {
	// Standard fallback-like response passes through extractPlayResponse.
	standard := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"main_url":"https://cdn.example/v.mp4","duration":12}`)}
	url, duration, err := extractPlayInfoResponse(standard)
	if err != nil || url != "https://cdn.example/v.mp4" || duration != 12 {
		t.Fatalf("standard = %q %v %v", url, duration, err)
	}
	// Nested play-info/player-model shape found by the tolerant URL scan.
	nested := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{
		"code": 0,
		"data": {"video_model": {"video_list": [
			{"backup_url": "https://cdn.example/backup.mp4", "main_url": "https://cdn.example/main.mp4", "duration": 33}
		]}}
	}`)}
	url, duration, err = extractPlayInfoResponse(nested)
	if err != nil || url != "https://cdn.example/main.mp4" || duration != 33 {
		t.Fatalf("nested = %q %v %v", url, duration, err)
	}
	// Nested URL without duration still resolves.
	noDuration := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"data":{"url":"https://cdn.example/n.mp4"}}`)}
	url, duration, err = extractPlayInfoResponse(noDuration)
	if err != nil || url != "https://cdn.example/n.mp4" || duration != 0 {
		t.Fatalf("no duration = %q %v %v", url, duration, err)
	}
	// Non-200 and invalid data retain their mapped errors.
	locked := &pageFetchResult{OK: true, Status: 403, Data: json.RawMessage(`{}`)}
	if _, _, err := extractPlayInfoResponse(locked); !errors.Is(err, ErrLocked) {
		t.Fatalf("403 err = %v, want ErrLocked", err)
	}
	missing := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"data":{"nope":1}}`)}
	if _, _, err := extractPlayInfoResponse(missing); !errors.Is(err, ErrUpstream) {
		t.Fatalf("missing err = %v, want ErrUpstream", err)
	}
	// Non-http URLs are ignored by the deep scan.
	bad := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"data":{"main_url":"javascript:alert(1)"}}`)}
	if _, _, err := extractPlayInfoResponse(bad); !errors.Is(err, ErrUpstream) {
		t.Fatalf("invalid url err = %v, want ErrUpstream", err)
	}
}

func TestMergeNumericPlayErrors(t *testing.T) {
	firstLocked := &pageFetchResult{OK: true, Status: 403}
	firstNotFound := &pageFetchResult{OK: true, Status: 404}
	firstBad := &pageFetchResult{OK: true, Status: 400}
	okRes := &pageFetchResult{OK: true, Status: 200}
	if err := mergeNumericPlayErrors(firstLocked, ErrLocked, okRes, ErrLocked); !errors.Is(err, ErrLocked) {
		t.Fatalf("locked err = %v", err)
	}
	if err := mergeNumericPlayErrors(firstBad, ErrNotFound, okRes, ErrLocked); !errors.Is(err, ErrNotFound) {
		t.Fatalf("notfound err = %v", err)
	}
	if err := mergeNumericPlayErrors(firstLocked, ErrLocked, firstNotFound, ErrLocked); !errors.Is(err, ErrNotFound) {
		t.Fatalf("status 404 err = %v", err)
	}
	if err := mergeNumericPlayErrors(firstLocked, ErrUpstream, okRes, ErrInvalidInput); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid err = %v", err)
	}
	if err := mergeNumericPlayErrors(firstLocked, ErrUpstream, okRes, ErrUpstream); !errors.Is(err, ErrUpstream) {
		t.Fatalf("generic err = %v", err)
	}
	if err := mergeNumericPlayErrors(nil, nil, nil, nil); !errors.Is(err, ErrUpstream) {
		t.Fatalf("empty err = %v", err)
	}
}

func TestFinishNumericPlayDurationCache(t *testing.T) {
	wp := &WebProvider{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	wp.episodeDurations = map[string]map[string]float64{
		"series": {"7710554236886469657": 69.12},
	}
	var info *PlayInfo
	resolved := false
	err := finishNumericPlay(&info, wp, "series", "7710554236886469657", "https://cdn.example/v.mp4", 0, &resolved)
	if err != nil || !resolved || info == nil || info.URL != "https://cdn.example/v.mp4" || info.Duration != 69.12 {
		t.Fatalf("cached duration play = %+v resolved=%v err=%v", info, resolved, err)
	}
	// Response duration takes precedence over the cached one.
	info = nil
	if err := finishNumericPlay(&info, wp, "series", "7710554236886469657", "https://cdn.example/v.mp4", 88, &resolved); err != nil || info.Duration != 88 {
		t.Fatalf("response duration play = %+v err=%v", info, err)
	}
	// Invalid URLs and out-of-range durations are rejected.
	if err := finishNumericPlay(&info, wp, "series", "id", "ftp://bad", 1, &resolved); !errors.Is(err, ErrUpstream) {
		t.Fatalf("invalid url err = %v", err)
	}
	if err := finishNumericPlay(&info, wp, "series", "id", "https://cdn.example/v.mp4", 90000, &resolved); !errors.Is(err, ErrUpstream) {
		t.Fatalf("duration range err = %v", err)
	}
}

func TestWebProviderPlayNumericSkipsUnsupportedLocked(t *testing.T) {
	wp := &WebProvider{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if _, err := wp.Play(t.Context(), "series", "locked-6", ""); !errors.Is(err, ErrLocked) {
		t.Fatalf("locked placeholder err = %v", err)
	}
}

func TestPlayViaAppBridge(t *testing.T) {
	ctx := context.Background()
	fake := &fakeAppBridge{playResult: &AppBridgePlayResult{Tracks: []AppBridgeTrack{
		{MainURL: "https://cdn.example/enc.mp4", Encrypt: true},
		{MainURL: "https://cdn.example/avc.mp4", BackupURLs: []string{"https://cdn.example/backup.mp4"}, CodecType: "avc1", Definition: "720p", Width: 1280, Height: 720},
	}}}
	wp := &WebProvider{bridge: fake, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	wp.episodeDurations = map[string]map[string]float64{"series": {"vid": 42}}
	cred := EncodeCredential("sessionid=abc; passport_csrf_token=csrf", "tt-token")
	info, err := wp.playViaAppBridge(ctx, "series", "vid", cred)
	if err != nil {
		t.Fatalf("playViaAppBridge: %v", err)
	}
	if info.URL != "https://cdn.example/avc.mp4" || info.Duration != 42 {
		t.Fatalf("bridge play info = %+v", info)
	}
	if fake.lastVid != "vid" || fake.lastCookie != "sessionid=abc; passport_csrf_token=csrf" || fake.lastToken != "tt-token" {
		t.Fatalf("bridge args vid=%q cookie=%q token=%q", fake.lastVid, fake.lastCookie, fake.lastToken)
	}

	encrypted := &fakeAppBridge{playResult: &AppBridgePlayResult{Tracks: []AppBridgeTrack{{MainURL: "https://cdn.example/enc.mp4", Encrypt: true, SpadeA: "spade"}}}}
	wp.bridge = encrypted
	if _, err := wp.playViaAppBridge(ctx, "series", "vid", cred); !errors.Is(err, ErrUpstream) || !strings.Contains(err.Error(), "加密播放线路") {
		t.Fatalf("encrypted-only err = %v", err)
	}

	failing := &fakeAppBridge{playErr: errors.New("bridge failed")}
	wp.bridge = failing
	if _, err := wp.playViaAppBridge(ctx, "series", "vid", cred); err == nil {
		t.Fatal("expected bridge failure error")
	}
}

type fakeMediaBridge struct {
	*fakeAppBridge
	prepared     *AppBridgePreparedMedia
	prepareErr   error
	prepareCalls int
	lastPrepare  AppBridgePrepareRequest
}

func (f *fakeMediaBridge) PrepareTrack(_ context.Context, req AppBridgePrepareRequest) (*AppBridgePreparedMedia, error) {
	f.prepareCalls++
	f.lastPrepare = req
	return f.prepared, f.prepareErr
}

func (f *fakeMediaBridge) OpenMedia(_ context.Context, _ string, _ string) (*http.Response, error) {
	return nil, errors.New("not used")
}

func TestPlayViaAppBridgePreparesEncryptedTrack(t *testing.T) {
	mediaToken := strings.Repeat("b", 32)
	base := &fakeAppBridge{playResult: &AppBridgePlayResult{Tracks: []AppBridgeTrack{
		{MainURL: "https://cdn.example/hevc-1080.mp4", Encrypt: true, SpadeA: "spade-hevc", CodecType: "hevc", Definition: "1080p", Width: 1920, Height: 1080},
		{MainURL: "https://cdn.example/avc-720.mp4", BackupURLs: []string{"https://cdn.example/avc-backup.mp4"}, Encrypt: true, SpadeA: "spade-avc", CodecType: "avc1", Definition: "720p", Width: 1280, Height: 720},
	}}}
	fake := &fakeMediaBridge{fakeAppBridge: base, prepared: &AppBridgePreparedMedia{Token: mediaToken, Size: 2048, Duration: 59.5}}
	wp := &WebProvider{bridge: fake, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	wp.episodeDurations = map[string]map[string]float64{"series": {"vid": 42}}
	cred := EncodeCredential("sessionid=abc; passport_csrf_token=csrf", "tt-token")
	info, err := wp.playViaAppBridge(context.Background(), "series", "vid", cred)
	if err != nil {
		t.Fatalf("playViaAppBridge: %v", err)
	}
	if info.URL != "/api/v1/hongguo/media/"+mediaToken || info.Duration != 42 {
		t.Fatalf("prepared info = %+v", info)
	}
	if fake.prepareCalls != 1 || fake.lastPrepare.CodecType != "avc1" || fake.lastPrepare.SpadeA != "spade-avc" {
		t.Fatalf("prepare request = %+v calls=%d", fake.lastPrepare, fake.prepareCalls)
	}
	if len(fake.lastPrepare.URLs) != 2 || fake.lastPrepare.URLs[0] != "https://cdn.example/avc-720.mp4" || fake.lastPrepare.URLs[1] != "https://cdn.example/avc-backup.mp4" {
		t.Fatalf("prepare urls = %#v", fake.lastPrepare.URLs)
	}

	failing := &fakeMediaBridge{fakeAppBridge: base, prepareErr: errors.New("prepare failed")}
	wp.bridge = failing
	if _, err := wp.playViaAppBridge(context.Background(), "series", "vid", cred); !errors.Is(err, ErrUpstream) || !strings.Contains(err.Error(), "播放源处理失败") {
		t.Fatalf("prepare failure err = %v", err)
	}
	badSignature := &fakeMediaBridge{fakeAppBridge: base, prepareErr: fmt.Errorf("%w: bad", ErrInvalidInput)}
	wp.bridge = badSignature
	if _, err := wp.playViaAppBridge(context.Background(), "series", "vid", cred); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("prepare invalid input err = %v", err)
	}
}
