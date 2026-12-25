package hongguo

import (
	"strings"
	"testing"
)

func TestCredentialEncodingRoundTrip(t *testing.T) {
	legacy := "sessionid=abc; sessionid_ss=def"
	if got := EncodeCredential(legacy, ""); got != legacy {
		t.Fatalf("legacy encode = %q", got)
	}
	cookie, token := ParseCredential(legacy)
	if cookie != legacy || token != "" {
		t.Fatalf("legacy parse = (%q, %q)", cookie, token)
	}

	encoded := EncodeCredential(" sessionid=abc; passport_csrf_token=csrf ", " tt-token-value ")
	cookie, token = ParseCredential(encoded)
	if cookie != "sessionid=abc; passport_csrf_token=csrf" || token != "tt-token-value" {
		t.Fatalf("encoded parse = (%q, %q) from %q", cookie, token, encoded)
	}
	if !ValidCredentialCookie(cookie) {
		t.Fatal("parsed cookie should be valid")
	}

	// Malformed JSON-shaped cookie values fall back to plain cookie parsing.
	cookie, token = ParseCredential("{not json")
	if cookie != "{not json" || token != "" {
		t.Fatalf("malformed parse = (%q, %q)", cookie, token)
	}
	if cookie, token := ParseCredential(""); cookie != "" || token != "" {
		t.Fatalf("empty parse = (%q, %q)", cookie, token)
	}
}

func TestPrepareCredentialInjection(t *testing.T) {
	// Legacy plain cookie with passport CSRF.
	cookies, headers := prepareCredentialInjection("sessionid=abc; passport_csrf_token=csrf1")
	if cookies["sessionid"] != "abc" || cookies["passport_csrf_token"] != "csrf1" {
		t.Fatalf("legacy cookies = %v", cookies)
	}
	if headers["x-tt-token"] != "" || headers["x-tt-passport-csrf-token"] != "csrf1" {
		t.Fatalf("legacy headers = %v", headers)
	}
	// New JSON credential includes x-tt-token.
	cookies, headers = prepareCredentialInjection(EncodeCredential("sessionid=abc; passport_csrf_token=csrf2", "tt-token-xyz"))
	if cookies["sessionid"] != "abc" || headers["x-tt-token"] != "tt-token-xyz" || headers["x-tt-passport-csrf-token"] != "csrf2" {
		t.Fatalf("json cookies=%v headers=%v", cookies, headers)
	}
	// Unsafe header values are dropped rather than injected into fetch.
	unsafe := EncodeCredential("sessionid=abc; passport_csrf_token=bad\nvalue", "bad\r\ntoken")
	_, headers = prepareCredentialInjection(unsafe)
	if headers["x-tt-token"] != "" || headers["x-tt-passport-csrf-token"] != "" {
		t.Fatalf("unsafe headers leaked: %v", headers)
	}
}

func TestHeadersForPageFetch(t *testing.T) {
	extra := map[string]string{
		"x-tt-token":               "tok",
		"x-tt-passport-csrf-token": "csrf",
	}
	playHeaders := headersForPageFetch("https://hongguoduanju.com/api/video/protected/play-info?aid=8662", extra)
	if playHeaders["x-xs-from-web"] != "1" || playHeaders["x-tt-token"] != "tok" || playHeaders["x-tt-passport-csrf-token"] != "csrf" {
		t.Fatalf("play headers = %v", playHeaders)
	}
	searchHeaders := headersForPageFetch("https://hongguoduanju.com/api/search/result?aid=8662&query=x", extra)
	if searchHeaders["x-xs-from-web"] != "1" || searchHeaders["x-tt-token"] != "" || searchHeaders["x-tt-passport-csrf-token"] != "" {
		t.Fatalf("search headers = %v", searchHeaders)
	}
	episodeHeaders := headersForPageFetch("https://hongguoduanju.com/api/player/episode-summaries?series_id=1", extra)
	if episodeHeaders["x-tt-token"] != "" {
		t.Fatalf("episode headers = %v", episodeHeaders)
	}
}

func TestNormalizeXTTToken(t *testing.T) {
	if got := normalizeXTTToken("  abc.DEF-123  "); got != "abc.DEF-123" {
		t.Fatalf("normalize = %q", got)
	}
	for _, bad := range []string{"", "has space", "line\nbreak", string([]byte{0x7f}), strings.Repeat("a", 8193)} {
		if got := normalizeXTTToken(bad); got != "" {
			t.Fatalf("normalizeXTTToken(%q) = %q, want empty", bad, got)
		}
	}
}
