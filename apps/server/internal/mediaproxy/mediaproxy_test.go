package mediaproxy

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"
	"testing"
)

func TestIsBlockedIP(t *testing.T) {
	blocked := []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "0.0.0.0", "100.64.0.1", "100.127.255.254", "198.18.0.1",
		"224.0.0.1", "::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1",
	}
	for _, s := range blocked {
		if !IsBlockedIP(net.ParseIP(s)) {
			t.Errorf("IsBlockedIP(%s) = false, want true", s)
		}
	}
	allowed := []string{"8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"}
	for _, s := range allowed {
		if IsBlockedIP(net.ParseIP(s)) {
			t.Errorf("IsBlockedIP(%s) = true, want false", s)
		}
	}
	if !IsBlockedIP(nil) {
		t.Error("nil IP should be blocked")
	}
}

func TestValidateURLRejectsUnsafe(t *testing.T) {
	ctx := context.Background()
	bad := []string{
		"", "ftp://example.com/a", "file:///etc/passwd", "javascript:alert(1)",
		"http://127.0.0.1/x", "http://[::1]/", "http://10.0.0.5/x", "http://192.168.0.1/",
		"http://169.254.169.254/latest/meta-data", "http://user:pass@example.com/x",
	}
	for _, raw := range bad {
		if err := ValidateURL(ctx, raw); err == nil {
			t.Errorf("ValidateURL(%q) = nil, want error", raw)
		}
	}
	// Literal public IP needs no DNS and must pass.
	if err := ValidateURL(ctx, "https://8.8.8.8/a.mp4"); err != nil {
		t.Errorf("public literal IP rejected: %v", err)
	}
}

func TestNewRequestForwardsRangeAndRejectsBlocked(t *testing.T) {
	p := New()
	req, err := p.NewRequest(context.Background(), "https://8.8.8.8/movie.mp4", "bytes=100-200")
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if got := req.Header.Get("Range"); got != "bytes=100-200" {
		t.Fatalf("Range header = %q", got)
	}
	if _, err := p.NewRequest(context.Background(), "http://127.0.0.1/secret", ""); err == nil {
		t.Fatal("loopback target should be rejected")
	} else if !errors.Is(err, ErrBlockedTarget) {
		t.Fatalf("err = %v, want ErrBlockedTarget", err)
	}
}

func TestIsPlaylist(t *testing.T) {
	cases := []struct {
		ct, path string
		want     bool
	}{
		{"application/vnd.apple.mpegurl", "/x", true},
		{"application/x-mpegURL", "/x", true},
		{"text/plain", "/live/index.m3u8", true},
		{"text/plain", "/live/index.m3u8?token=1", false}, // path passed without query
		{"video/mp2t", "/seg-1.ts", false},
		{"video/mp4", "/movie.mp4", false},
	}
	for _, tc := range cases {
		if got := IsPlaylist(tc.ct, tc.path); got != tc.want {
			t.Errorf("IsPlaylist(%q, %q) = %v, want %v", tc.ct, tc.path, got, tc.want)
		}
	}
}

func decodeProxyParam(t *testing.T, ref string) (string, bool) {
	t.Helper()
	if !strings.HasPrefix(ref, ProxyPath+"?url=") {
		return ref, false
	}
	u, err := url.Parse(ref)
	if err != nil {
		t.Fatalf("parse proxy ref %q: %v", ref, err)
	}
	return u.Query().Get("url"), true
}

func TestRewritePlaylist(t *testing.T) {
	base, _ := url.Parse("https://cdn.example.com/live/hd/index.m3u8?token=1")
	in := strings.Join([]string{
		"#EXTM3U",
		"#EXT-X-VERSION:3",
		`#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1234`,
		"#EXTINF:6.0,",
		"seg-1.ts",
		"#EXTINF:6.0,",
		"https://other.example.com/seg-2.ts?token=abc",
		`#EXT-X-MAP:URI="/init.mp4"`,
		"#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"audio/index.m3u8\"",
		"data:text/plain;base64,SGVsbG8=",
		"#EXT-X-ENDLIST",
	}, "\r\n")

	out := string(RewritePlaylist([]byte(in), base))
	lines := strings.Split(out, "\n")

	if lines[0] != "#EXTM3U" || lines[1] != "#EXT-X-VERSION:3" {
		t.Fatalf("plain comments changed: %q %q", lines[0], lines[1])
	}

	// Key URI resolved relative to base, inside comment line.
	if !strings.Contains(lines[2], `URI="`+ProxyPath+`?url=`) {
		t.Fatalf("key URI not rewritten: %s", lines[2])
	}
	keyRef := extractFirstProxyRef(t, lines[2])
	if keyRef != "https://cdn.example.com/live/hd/key.bin" {
		t.Fatalf("key target = %q", keyRef)
	}

	// Relative segment.
	if target, ok := decodeProxyParam(t, lines[4]); !ok || target != "https://cdn.example.com/live/hd/seg-1.ts" {
		t.Fatalf("seg-1 rewritten = %q (ok=%v)", target, ok)
	}
	// Absolute segment keeps its own host.
	if target, ok := decodeProxyParam(t, lines[6]); !ok || target != "https://other.example.com/seg-2.ts?token=abc" {
		t.Fatalf("seg-2 rewritten = %q (ok=%v)", target, ok)
	}
	// Root-relative MAP URI inside comment.
	if r := extractFirstProxyRef(t, lines[7]); r != "https://cdn.example.com/init.mp4" {
		t.Fatalf("map target = %q", r)
	}
	// Nested playlist URI attribute.
	if r := extractFirstProxyRef(t, lines[8]); r != "https://cdn.example.com/live/hd/audio/index.m3u8" {
		t.Fatalf("media target = %q", r)
	}
	// data: URI untouched.
	if lines[9] != "data:text/plain;base64,SGVsbG8=" {
		t.Fatalf("data uri changed: %q", lines[9])
	}
	if lines[10] != "#EXT-X-ENDLIST" {
		t.Fatalf("tail changed: %q", lines[10])
	}
}

func extractFirstProxyRef(t *testing.T, line string) string {
	t.Helper()
	idx := strings.Index(line, ProxyPath+"?url=")
	if idx < 0 {
		t.Fatalf("no proxy ref in %q", line)
	}
	rest := line[idx+len(ProxyPath)+len("?url="):]
	end := strings.IndexAny(rest, `"`)
	if end >= 0 {
		rest = rest[:end]
	}
	decoded, err := url.QueryUnescape(rest)
	if err != nil {
		t.Fatalf("unescape: %v", err)
	}
	return decoded
}
