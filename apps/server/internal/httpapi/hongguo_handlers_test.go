package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/hongguo"
)

type stubHongguoProvider struct {
	inner       hongguo.Provider
	searchCalls int
	searchErr   error
	episodesErr error
	playErr     error
}

func (s *stubHongguoProvider) Search(ctx context.Context, q string, page int, credential string) ([]hongguo.Drama, bool, error) {
	s.searchCalls++
	if s.searchErr != nil {
		return nil, false, s.searchErr
	}
	return s.inner.Search(ctx, q, page, credential)
}

func (s *stubHongguoProvider) Episodes(ctx context.Context, dramaID, credential string) (*hongguo.EpisodesResult, error) {
	if s.episodesErr != nil {
		return nil, s.episodesErr
	}
	return s.inner.Episodes(ctx, dramaID, credential)
}

func (s *stubHongguoProvider) Play(ctx context.Context, dramaID, episodeID, credential string) (*hongguo.PlayInfo, error) {
	if s.playErr != nil {
		return nil, s.playErr
	}
	return s.inner.Play(ctx, dramaID, episodeID, credential)
}

func newHongguoTestServer(provider hongguo.Provider) *Server {
	return &Server{
		log:         slog.New(slog.NewTextHandler(io.Discard, nil)),
		hongguo:     provider,
		searchCache: make(map[string]searchCacheEntry),
	}
}

func serveHandler(t *testing.T, handler gin.HandlerFunc, target string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/test", handler)
	req := httptest.NewRequest(http.MethodGet, target, nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func decodeErrorBody(t *testing.T, w *httptest.ResponseRecorder) api.ErrorResponse {
	t.Helper()
	var body api.ErrorResponse
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error body %q: %v", w.Body.String(), err)
	}
	return body
}

func assertErrorResponse(t *testing.T, w *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d, want %d (body %s)", w.Code, status, w.Body.String())
	}
	body := decodeErrorBody(t, w)
	if body.Error.Code != code {
		t.Fatalf("error code = %q, want %q (message %q)", body.Error.Code, code, body.Error.Message)
	}
	if strings.TrimSpace(body.Error.Message) == "" {
		t.Fatal("error message should not be empty")
	}
}

func TestHongguoConfigHandler(t *testing.T) {
	s := newHongguoTestServer(hongguo.NewMockProvider())
	w := serveHandler(t, s.handleHongguoConfig, "/test")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
	var resp api.HongguoConfigResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || !resp.Enabled {
		t.Fatalf("config = %s (%v), want enabled", w.Body.String(), err)
	}

	disabled := newHongguoTestServer(nil)
	w = serveHandler(t, disabled.handleHongguoConfig, "/test")
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || resp.Enabled {
		t.Fatalf("disabled config = %s (%v)", w.Body.String(), err)
	}
}

func TestNewHongguoProviderSelection(t *testing.T) {
	missingBrowser := filepath.Join(t.TempDir(), "missing-browser")
	browserFile := filepath.Join(t.TempDir(), "edge")
	if err := os.WriteFile(browserFile, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}

	if p := newHongguoProvider(config.Config{Env: "production", HongguoBrowserPath: missingBrowser}); p != nil {
		t.Fatalf("production without base/browser should be disabled, got %T", p)
	}
	if p := newHongguoProvider(config.Config{Env: "production", HongguoAPIBase: "https://api.example.com"}); p == nil {
		t.Fatal("production with base should be enabled")
	} else if _, ok := p.(*hongguo.HTTPProvider); !ok {
		t.Fatalf("production with base provider = %T, want HTTPProvider", p)
	}
	// Development without a browser must not silently fall back to the mock.
	if p := newHongguoProvider(config.Config{Env: "development", HongguoBrowserPath: missingBrowser}); p != nil {
		t.Fatalf("development without base/browser provider = %T, want disabled", p)
	}
	if p := newHongguoProvider(config.Config{Env: "production", HongguoProvider: "mock", HongguoBrowserPath: missingBrowser}); p == nil {
		t.Fatal("explicit mock provider should be enabled")
	} else if _, ok := p.(*hongguo.MockProvider); !ok {
		t.Fatalf("explicit mock provider = %T, want MockProvider", p)
	}
	if p := newHongguoProvider(config.Config{Env: "development", HongguoAPIBase: "https://api.example.com"}); p == nil {
		t.Fatal("development with base should use HTTP provider")
	} else if _, ok := p.(*hongguo.HTTPProvider); !ok {
		t.Fatalf("development with base provider = %T, want HTTPProvider", p)
	}
	if p := newHongguoProvider(config.Config{Env: "production", HongguoBrowserPath: browserFile}); p == nil {
		t.Fatal("existing browser path should create the web provider")
	} else if wp, ok := p.(*hongguo.WebProvider); !ok {
		t.Fatalf("browser provider = %T, want WebProvider", p)
	} else {
		_ = wp.Close()
	}
}

func TestHongguoSearchHandler(t *testing.T) {
	stub := &stubHongguoProvider{inner: hongguo.NewMockProvider()}
	s := newHongguoTestServer(stub)

	w := serveHandler(t, s.handleHongguoSearch, "/test?q=%E9%9C%B8%E6%80%BB&page=1")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
	}
	var resp api.HongguoSearchResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Items) != 20 || resp.Page != 1 || !resp.HasMore {
		t.Fatalf("page1 = len %d page %d hasMore %v", len(resp.Items), resp.Page, resp.HasMore)
	}
	first := resp.Items[0]
	if first.Id == "" || first.Title == "" || first.TotalEpisodes <= 0 || first.Cover == nil || first.Tags == nil || len(*first.Tags) == 0 {
		t.Fatalf("incomplete drama: %+v", first)
	}

	// Cached repeat does not call the provider again.
	w = serveHandler(t, s.handleHongguoSearch, "/test?q=%E9%9C%B8%E6%80%BB&page=1")
	if w.Code != http.StatusOK {
		t.Fatalf("cached status = %d", w.Code)
	}
	if stub.searchCalls != 1 {
		t.Fatalf("provider search calls = %d, want 1 (cached)", stub.searchCalls)
	}

	// Second page.
	w = serveHandler(t, s.handleHongguoSearch, "/test?q=%E9%9C%B8%E6%80%BB&page=2")
	if w.Code != http.StatusOK {
		t.Fatalf("page2 status = %d", w.Code)
	}
	resp = api.HongguoSearchResponse{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Items) != 5 || resp.Page != 2 || resp.HasMore {
		t.Fatalf("page2 = len %d page %d hasMore %v", len(resp.Items), resp.Page, resp.HasMore)
	}
	if stub.searchCalls != 2 {
		t.Fatalf("provider search calls after page2 = %d, want 2", stub.searchCalls)
	}
	// page=50 is valid (empty results for the mock catalog).
	w = serveHandler(t, s.handleHongguoSearch, "/test?q=%E9%9C%B8%E6%80%BB&page=50")
	if w.Code != http.StatusOK {
		t.Fatalf("page50 status = %d body=%s", w.Code, w.Body.String())
	}

	// Input validation.
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q=http%3A%2F%2Fexample.com%2Fa"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q=abc+HTTPS%3A%2F%2Fexample.com"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q=abc&page=0"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q=abc&page=51"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q=abc&page=abc"), http.StatusBadRequest, "invalid_input")
	long := strings.Repeat("a", 81)
	assertErrorResponse(t, serveHandler(t, s.handleHongguoSearch, "/test?q="+long), http.StatusBadRequest, "invalid_input")

	// Provider errors (not cached: retrying calls the provider again).
	upstreamStub := &stubHongguoProvider{inner: hongguo.NewMockProvider(), searchErr: fmt.Errorf("%w: boom", hongguo.ErrUpstream)}
	upstream := newHongguoTestServer(upstreamStub)
	assertErrorResponse(t, serveHandler(t, upstream.handleHongguoSearch, "/test?q=abc"), http.StatusBadGateway, "hongguo_upstream")
	assertErrorResponse(t, serveHandler(t, upstream.handleHongguoSearch, "/test?q=abc"), http.StatusBadGateway, "hongguo_upstream")
	if upstreamStub.searchCalls != 2 {
		t.Fatalf("failed search calls = %d, want 2 (must not cache errors)", upstreamStub.searchCalls)
	}
	invalid := newHongguoTestServer(&stubHongguoProvider{inner: hongguo.NewMockProvider(), searchErr: fmt.Errorf("%w: bad", hongguo.ErrInvalidInput)})
	assertErrorResponse(t, serveHandler(t, invalid.handleHongguoSearch, "/test?q=abc"), http.StatusBadRequest, "invalid_input")

	// Disabled feature.
	disabled := newHongguoTestServer(nil)
	assertErrorResponse(t, serveHandler(t, disabled.handleHongguoSearch, "/test?q=abc"), http.StatusServiceUnavailable, "hongguo_disabled")
}

func TestHongguoEpisodesHandler(t *testing.T) {
	s := newHongguoTestServer(hongguo.NewMockProvider())
	w := serveHandler(t, s.handleHongguoEpisodes, "/test?dramaId=hg-1001")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
	}
	var resp api.HongguoEpisodesResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.DramaId != "hg-1001" || resp.Title == "" || len(resp.Episodes) != 10 {
		t.Fatalf("episodes response = %+v", resp)
	}
	if resp.Episodes[0].Id == "" || resp.Episodes[0].Number != 1 || resp.Episodes[0].Locked || resp.Episodes[0].Duration <= 0 {
		t.Fatalf("episode 1 = %+v", resp.Episodes[0])
	}
	if !resp.Episodes[2].Locked {
		t.Fatalf("episode 3 should be locked: %+v", resp.Episodes[2])
	}

	assertErrorResponse(t, serveHandler(t, s.handleHongguoEpisodes, "/test"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoEpisodes, "/test?dramaId=bad%20id"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoEpisodes, "/test?dramaId=hg-missing"), http.StatusNotFound, "hongguo_not_found")

	upstream := newHongguoTestServer(&stubHongguoProvider{inner: hongguo.NewMockProvider(), episodesErr: fmt.Errorf("%w: timeout", hongguo.ErrUpstream)})
	assertErrorResponse(t, serveHandler(t, upstream.handleHongguoEpisodes, "/test?dramaId=hg-1001"), http.StatusBadGateway, "hongguo_upstream")
	disabled := newHongguoTestServer(nil)
	assertErrorResponse(t, serveHandler(t, disabled.handleHongguoEpisodes, "/test?dramaId=hg-1001"), http.StatusServiceUnavailable, "hongguo_disabled")
}

func TestHongguoPlayHandler(t *testing.T) {
	s := newHongguoTestServer(hongguo.NewMockProvider())

	w := serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-1&room=ABC123")
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
	}
	if cc := w.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	// room is optional and does not change the response shape.
	noRoom := serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-1")
	if noRoom.Code != http.StatusOK {
		t.Fatalf("no-room status = %d", noRoom.Code)
	}
	var resp api.HongguoPlayResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(resp.Url, "https://") || resp.Duration <= 0 {
		t.Fatalf("play response = %+v", resp)
	}

	// Locked episode -> 400 hongguo_locked.
	assertErrorResponse(t, serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-3"), http.StatusBadRequest, "hongguo_locked")
	// Unknown drama / episode -> 404.
	assertErrorResponse(t, serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-missing&episodeId=ep-1"), http.StatusNotFound, "hongguo_not_found")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-999"), http.StatusNotFound, "hongguo_not_found")
	// Invalid ids.
	assertErrorResponse(t, serveHandler(t, s.handleHongguoPlay, "/test?dramaId=hg-1001"), http.StatusBadRequest, "invalid_input")
	assertErrorResponse(t, serveHandler(t, s.handleHongguoPlay, "/test?dramaId=..%2Fetc&episodeId=ep-1"), http.StatusBadRequest, "invalid_input")

	upstream := newHongguoTestServer(&stubHongguoProvider{inner: hongguo.NewMockProvider(), playErr: fmt.Errorf("%w: boom", hongguo.ErrUpstream)})
	assertErrorResponse(t, serveHandler(t, upstream.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-1"), http.StatusBadGateway, "hongguo_upstream")
	disabled := newHongguoTestServer(nil)
	assertErrorResponse(t, serveHandler(t, disabled.handleHongguoPlay, "/test?dramaId=hg-1001&episodeId=hg-1001-ep-1"), http.StatusServiceUnavailable, "hongguo_disabled")
}

func TestNewHongguoAppBridgeExternal(t *testing.T) {
	bridge := newHongguoAppBridge(config.Config{
		HongguoAppBridgeURL:   "http://127.0.0.1:12345/",
		HongguoAppBridgeToken: "tok",
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if bridge == nil {
		t.Fatal("external bridge URL should create a bridge")
	}
	if closer, ok := bridge.(interface{ Close() error }); ok {
		_ = closer.Close()
	}
	if got := newHongguoAppBridge(config.Config{HongguoAppBridgeURL: "ftp://127.0.0.1"}, nil); got != nil {
		t.Fatalf("invalid bridge URL should be disabled, got %T", got)
	}
}
