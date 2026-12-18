// Package mediaproxy implements a streaming HTTP proxy for remote media
// (direct video/audio, HLS playlists + segments, FLV live streams) with SSRF
// protection. It never caches or writes to disk; HLS playlists are rewritten
// on the fly so every nested request also flows through the proxy.
package mediaproxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	ProxyPath    = "/api/v1/proxy/media"
	MaxRedirects = 5
)

var (
	ErrBadURL        = errors.New("invalid media url")
	ErrBlockedTarget = errors.New("target address is not allowed")
)

// ProxyURL builds a same-origin proxy URL for an absolute media URL.
func ProxyURL(abs string) string {
	return ProxyPath + "?url=" + url.QueryEscape(abs)
}

// Proxy streams remote media through a guarded HTTP client.
type Proxy struct {
	client *http.Client
}

// New returns a Proxy whose dialer only connects to public unicast addresses
// (re-checked at dial time to prevent DNS rebinding) and validates redirects.
func New() *Proxy {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			if len(ips) == 0 {
				return nil, ErrBlockedTarget
			}
			for _, ip := range ips {
				if IsBlockedIP(ip.IP) {
					return nil, ErrBlockedTarget
				}
			}
			// Dial the vetted IP directly so a second DNS answer cannot rebind.
			var lastErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
			}
			return nil, lastErr
		},
		TLSHandshakeTimeout:   8 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		IdleConnTimeout:       60 * time.Second,
		MaxIdleConnsPerHost:   8,
	}

	return &Proxy{
		client: &http.Client{
			Transport: transport,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= MaxRedirects {
					return errors.New("too many redirects")
				}
				return ValidateURL(req.Context(), req.URL.String())
			},
		},
	}
}

var (
	cgnatRange = mustCIDR("100.64.0.0/10")
	benchRange = mustCIDR("198.18.0.0/15")
)

func mustCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic(err)
	}
	return n
}

// IsBlockedIP reports whether ip is not a public unicast address.
func IsBlockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 0 || v4[0] == 127 {
			return true
		}
		if cgnatRange.Contains(v4) || benchRange.Contains(v4) {
			return true
		}
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast()
}

// ValidateURL checks scheme, credentials and resolves the host, rejecting any
// private/loopback/link-local address.
func ValidateURL(ctx context.Context, raw string) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ErrBadURL
	}
	_, err = validateParsed(ctx, parsed)
	return err
}

func validateParsed(ctx context.Context, u *url.URL) (*url.URL, error) {
	if u == nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return nil, ErrBadURL
	}
	host := u.Hostname()
	if host == "" {
		return nil, ErrBadURL
	}
	if ip := net.ParseIP(host); ip != nil {
		if IsBlockedIP(ip) {
			return nil, ErrBlockedTarget
		}
		return u, nil
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(lookupCtx, host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("%w: cannot resolve host", ErrBlockedTarget)
	}
	for _, ip := range ips {
		if IsBlockedIP(ip.IP) {
			return nil, ErrBlockedTarget
		}
	}
	return u, nil
}

// NewRequest validates rawURL and builds the upstream GET request, forwarding
// the client's Range header when present.
func (p *Proxy) NewRequest(ctx context.Context, rawURL, rangeHeader string) (*http.Request, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, ErrBadURL
	}
	if _, err := validateParsed(ctx, parsed); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, ErrBadURL
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "*/*")
	// Bilibili live CDN primary nodes require the live site Referer.
	if strings.HasSuffix(strings.ToLower(parsed.Hostname()), "bilivideo.com") && strings.Contains(parsed.Path, "/live-bvc/") {
		req.Header.Set("Referer", "https://live.bilibili.com/")
	}
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	return req, nil
}

// Do performs the upstream request.
func (p *Proxy) Do(req *http.Request) (*http.Response, error) {
	return p.client.Do(req)
}

// IsPlaylist reports whether a response should be treated as an HLS/M3U playlist.
func IsPlaylist(contentType, path string) bool {
	ct := strings.ToLower(contentType)
	if strings.Contains(ct, "mpegurl") || strings.Contains(ct, "m3u8") {
		return true
	}
	lp := strings.ToLower(path)
	return strings.HasSuffix(lp, ".m3u8") || strings.HasSuffix(lp, ".m3u")
}

var uriAttrRe = regexp.MustCompile(`URI="([^"]+)"`)

// RewritePlaylist rewrites every segment/key/variant URI in a playlist so it
// points back through the proxy, resolving relative references against base.
func RewritePlaylist(body []byte, base *url.URL) []byte {
	normalized := strings.ReplaceAll(string(body), "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	for i, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			lines[i] = ""
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			lines[i] = uriAttrRe.ReplaceAllStringFunc(line, func(match string) string {
				sub := uriAttrRe.FindStringSubmatch(match)
				if len(sub) != 2 {
					return match
				}
				return `URI="` + rewriteRef(sub[1], base) + `"`
			})
			continue
		}
		lines[i] = rewriteRef(trimmed, base)
	}
	return []byte(strings.Join(lines, "\n"))
}

func rewriteRef(ref string, base *url.URL) string {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return ref
	}
	u, err := url.Parse(ref)
	if err != nil {
		return ref
	}
	// Leave non-HTTP schemes (data:, skd:, etc.) untouched.
	if u.Scheme != "" && u.Scheme != "http" && u.Scheme != "https" {
		return ref
	}
	abs := u
	if base != nil {
		abs = base.ResolveReference(u)
	}
	if abs.Scheme != "http" && abs.Scheme != "https" {
		return ref
	}
	return ProxyURL(abs.String())
}
