package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestValidID(t *testing.T) {
	valid := []string{"hg-1001", "hg-1001-ep-1", "ABC_123", strings.Repeat("a", 64)}
	for _, id := range valid {
		if !ValidID(id) {
			t.Errorf("ValidID(%q) = false, want true", id)
		}
	}
	invalid := []string{"", "a b", "id/1", "中文", strings.Repeat("a", 65), "../x"}
	for _, id := range invalid {
		if ValidID(id) {
			t.Errorf("ValidID(%q) = true, want false", id)
		}
	}
}

func TestDramaURL(t *testing.T) {
	got := DramaURL("hg-1001", "hg-1001-ep-2")
	want := "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-2"
	if got != want {
		t.Fatalf("DramaURL = %q, want %q", got, want)
	}
}

func TestValidateSearchQuery(t *testing.T) {
	if q, err := ValidateSearchQuery("  霸总  ", 1); err != nil || q != "霸总" {
		t.Fatalf("ValidateSearchQuery valid = (%q, %v)", q, err)
	}
	cases := []struct {
		name string
		q    string
		page int
	}{
		{"empty", "", 1},
		{"too long", strings.Repeat("字", 81), 1},
		{"http link", "http://example.com/a", 1},
		{"https link", "看看 https://foo.bar", 1},
		{"page zero", "霸总", 0},
		{"page too high", "霸总", MaxPage + 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ValidateSearchQuery(tc.q, tc.page); !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("err = %v, want ErrInvalidInput", err)
			}
		})
	}
}

func TestMockSearchPaginationAndDeterminism(t *testing.T) {
	ctx := context.Background()
	p := NewMockProvider()

	page1, hasMore, err := p.Search(ctx, "霸总", 1, "")
	if err != nil {
		t.Fatalf("search page 1: %v", err)
	}
	if len(page1) != PageSize || !hasMore {
		t.Fatalf("page1 len=%d hasMore=%v, want %d/true", len(page1), hasMore, PageSize)
	}
	page2, hasMore, err := p.Search(ctx, "霸总", 2, "")
	if err != nil {
		t.Fatalf("search page 2: %v", err)
	}
	if len(page2) != mockBroadCount-PageSize || hasMore {
		t.Fatalf("page2 len=%d hasMore=%v, want %d/false", len(page2), hasMore, mockBroadCount-PageSize)
	}
	page3, hasMore, err := p.Search(ctx, "霸总", 3, "")
	if err != nil {
		t.Fatalf("search page 3: %v", err)
	}
	if len(page3) != 0 || hasMore {
		t.Fatalf("page3 len=%d hasMore=%v, want 0/false", len(page3), hasMore)
	}
	// Deterministic ordering and IDs; Chinese titles present.
	again, _, err := p.Search(ctx, "霸总", 1, "")
	if err != nil {
		t.Fatal(err)
	}
	for i := range page1 {
		if page1[i].ID != again[i].ID || page1[i].Title != again[i].Title {
			t.Fatalf("non-deterministic at %d: %+v vs %+v", i, page1[i], again[i])
		}
		if page1[i].Title == "" || page1[i].TotalEpisodes <= 0 || len(page1[i].Tags) == 0 {
			t.Fatalf("incomplete mock item %+v", page1[i])
		}
	}
	// Specific keyword match.
	items, hasMore, err := p.Search(ctx, "神医", 1, "")
	if err != nil || len(items) != 1 || items[0].ID != "hg-1001" || hasMore {
		t.Fatalf("search 神医 = %+v hasMore=%v err=%v", items, hasMore, err)
	}
	// No match.
	items, hasMore, err = p.Search(ctx, "不存在的关键词", 1, "")
	if err != nil || len(items) != 0 || hasMore {
		t.Fatalf("search no-match = %+v hasMore=%v err=%v", items, hasMore, err)
	}
	// Validation errors.
	if _, _, err := p.Search(ctx, "https://www.hongguo.com/drama/1", 1, ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("link search err = %v", err)
	}
	if _, _, err := p.Search(ctx, "霸总", 0, ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("page 0 err = %v", err)
	}
}

func TestMockEpisodesAndPlay(t *testing.T) {
	ctx := context.Background()
	p := NewMockProvider()

	res, err := p.Episodes(ctx, "hg-1001", "")
	if err != nil {
		t.Fatalf("episodes: %v", err)
	}
	if res.DramaID != "hg-1001" || res.Title != "重生之都市神医" || len(res.Episodes) != 10 {
		t.Fatalf("episodes result = %+v", res)
	}
	var lockedCount, freeCount int
	for i, ep := range res.Episodes {
		if ep.ID == "" || ep.Number != i+1 || ep.Duration <= 0 || ep.Title == "" {
			t.Fatalf("bad episode %d: %+v", i, ep)
		}
		if ep.Locked {
			lockedCount++
		} else {
			freeCount++
		}
	}
	if lockedCount == 0 || freeCount == 0 {
		t.Fatalf("hg-1001 locked=%d free=%d, want both", lockedCount, freeCount)
	}
	if !res.Episodes[2].Locked || res.Episodes[0].Locked {
		t.Fatalf("unexpected locked flags: %+v", res.Episodes[:3])
	}

	// Free episode plays with a deterministic URL/duration.
	info, err := p.Play(ctx, "hg-1001", res.Episodes[0].ID, "")
	if err != nil {
		t.Fatalf("play free: %v", err)
	}
	if info.URL == "" || info.Duration != res.Episodes[0].Duration {
		t.Fatalf("play info = %+v", info)
	}
	// Locked episode is rejected with ErrLocked.
	if _, err := p.Play(ctx, "hg-1001", res.Episodes[2].ID, ""); !errors.Is(err, ErrLocked) {
		t.Fatalf("locked play err = %v, want ErrLocked", err)
	}
	// Unknown drama/episode.
	if _, err := p.Episodes(ctx, "hg-nope", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown drama episodes err = %v", err)
	}
	if _, err := p.Play(ctx, "hg-1001", "hg-1001-ep-999", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown episode err = %v", err)
	}
	if _, err := p.Episodes(ctx, "bad id!", ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("invalid id err = %v", err)
	}
}

func TestHTTPProviderSuccess(t *testing.T) {
	var authSeen string
	var searchHits, episodeHits, playHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authSeen = r.Header.Get("Authorization")
		switch {
		case r.URL.Path == "/search":
			searchHits.Add(1)
			if r.URL.Query().Get("q") != "霸总" || r.URL.Query().Get("page") != "2" {
				t.Errorf("search query = %q", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items": []map[string]any{{
					"id": "hg-1", "title": "测试短剧", "cover": "https://img/x.jpg",
					"description": "简介", "tags": []string{"甜宠"}, "totalEpisodes": 12,
				}},
				"hasMore": true,
			})
		case r.URL.Path == "/dramas/hg-1/episodes":
			episodeHits.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"title": "测试短剧", "cover": "https://img/x.jpg", "description": "简介",
				"episodes": []map[string]any{
					{"id": "ep-1", "number": 1, "title": "第1集", "duration": 90.5, "cover": "c", "locked": false},
					{"id": "ep-2", "number": 2, "title": "第2集", "duration": 91, "cover": "c", "locked": true},
				},
			})
		case r.URL.Path == "/play":
			playHits.Add(1)
			if r.URL.Query().Get("dramaId") != "hg-1" || r.URL.Query().Get("episodeId") != "ep-1" {
				t.Errorf("play query = %q", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"url": "https://cdn/x.m3u8", "duration": 90.5})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	p := NewHTTPProvider(srv.URL+"/", "secret-key")
	ctx := context.Background()

	items, hasMore, err := p.Search(ctx, " 霸总 ", 2, "")
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(items) != 1 || items[0].ID != "hg-1" || items[0].TotalEpisodes != 12 || !hasMore {
		t.Fatalf("search result = %+v hasMore=%v", items, hasMore)
	}
	if authSeen != "Bearer secret-key" {
		t.Fatalf("authorization = %q", authSeen)
	}

	eps, err := p.Episodes(ctx, "hg-1", "")
	if err != nil {
		t.Fatalf("episodes: %v", err)
	}
	if eps.DramaID != "hg-1" || len(eps.Episodes) != 2 || !eps.Episodes[1].Locked {
		t.Fatalf("episodes = %+v", eps)
	}

	info, err := p.Play(ctx, "hg-1", "ep-1", "")
	if err != nil {
		t.Fatalf("play: %v", err)
	}
	if info.URL != "https://cdn/x.m3u8" || info.Duration != 90.5 {
		t.Fatalf("play info = %+v", info)
	}
	if searchHits.Load() != 1 || episodeHits.Load() != 1 || playHits.Load() != 1 {
		t.Fatalf("unexpected hit counts: %d %d %d", searchHits.Load(), episodeHits.Load(), playHits.Load())
	}
}

func TestHTTPProviderStatusMapping(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"bad request", http.StatusBadRequest, `{"message":"bad q"}`, ErrInvalidInput},
		{"not found", http.StatusNotFound, `{}`, ErrNotFound},
		{"locked", http.StatusLocked, `{}`, ErrLocked},
		{"forbidden", http.StatusForbidden, `{}`, ErrLocked},
		{"error body locked", http.StatusBadRequest, `{"code":"locked","message":"locked"}`, ErrLocked},
		{"server error", http.StatusInternalServerError, `{}`, ErrUpstream},
		{"rate limited", http.StatusTooManyRequests, `{}`, ErrUpstream},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			p := NewHTTPProvider(srv.URL, "")
			if _, _, err := p.Search(context.Background(), "霸总", 1, ""); !errors.Is(err, tc.want) {
				t.Fatalf("search err = %v, want %v", err, tc.want)
			}
			if _, err := p.Episodes(context.Background(), "hg-1", ""); !errors.Is(err, tc.want) {
				t.Fatalf("episodes err = %v, want %v", err, tc.want)
			}
			if _, err := p.Play(context.Background(), "hg-1", "ep-1", ""); !errors.Is(err, tc.want) {
				t.Fatalf("play err = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestHTTPProviderFailures(t *testing.T) {
	ctx := context.Background()

	// Invalid JSON body maps to ErrUpstream.
	badJSON := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("not json"))
	}))
	defer badJSON.Close()
	p := NewHTTPProvider(badJSON.URL, "")
	if _, _, err := p.Search(ctx, "霸总", 1, ""); !errors.Is(err, ErrUpstream) {
		t.Fatalf("invalid json err = %v", err)
	}

	// Invalid play URL from upstream maps to ErrUpstream.
	badURL := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"url": "ftp://x/y", "duration": 10})
	}))
	defer badURL.Close()
	p = NewHTTPProvider(badURL.URL, "")
	if _, err := p.Play(ctx, "hg-1", "ep-1", ""); !errors.Is(err, ErrUpstream) {
		t.Fatalf("bad play url err = %v", err)
	}

	// Play duration out of range maps to ErrUpstream.
	badDuration := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"url": "https://cdn/x.m3u8", "duration": 90000})
	}))
	defer badDuration.Close()
	p = NewHTTPProvider(badDuration.URL, "")
	if _, err := p.Play(ctx, "hg-1", "ep-1", ""); !errors.Is(err, ErrUpstream) {
		t.Fatalf("bad play duration err = %v", err)
	}

	// Unconfigured or malformed base URLs fail as ErrUpstream.
	for _, base := range []string{"", "not a url", "ftp://example.com"} {
		p = NewHTTPProvider(base, "")
		if _, _, err := p.Search(ctx, "霸总", 1, ""); !errors.Is(err, ErrUpstream) {
			t.Fatalf("base %q search err = %v, want ErrUpstream", base, err)
		}
	}

	// Slow upstream times out -> ErrUpstream.
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(200 * time.Millisecond)
		_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{}, "hasMore": false})
	}))
	defer slow.Close()
	p = NewHTTPProvider(slow.URL, "")
	p.client = &http.Client{Timeout: 20 * time.Millisecond}
	if _, _, err := p.Search(ctx, "霸总", 1, ""); !errors.Is(err, ErrUpstream) {
		t.Fatalf("timeout err = %v", err)
	}

	// Input validation happens before hitting the network.
	called := false
	guard := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
	}))
	defer guard.Close()
	p = NewHTTPProvider(guard.URL, "")
	if _, _, err := p.Search(ctx, "https://example.com", 1, ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("link search err = %v", err)
	}
	if _, err := p.Episodes(ctx, "../etc", ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("bad drama id err = %v", err)
	}
	if _, err := p.Play(ctx, "hg-1", "bad id", ""); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("bad episode id err = %v", err)
	}
	if called {
		t.Fatal("invalid inputs must not call upstream")
	}
}
