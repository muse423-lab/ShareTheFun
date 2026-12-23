//go:build windows

// Package netproxy exposes the operating system HTTP proxy configuration as a
// net/http Proxy function. On Windows, Go only reads environment variables,
// while browsers/Python also honour the Internet Settings registry values.
package netproxy

import (
	"net/http"
	"net/url"
	"os"
	"strings"

	"golang.org/x/sys/windows/registry"
)

func envProxyConfigured() bool {
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"} {
		if strings.TrimSpace(os.Getenv(key)) != "" {
			return true
		}
	}
	return false
}

func systemProxyURL(scheme string) *url.URL {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Internet Settings`, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer key.Close()
	enabled, _, err := key.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return nil
	}
	server, _, err := key.GetStringValue("ProxyServer")
	if err != nil {
		return nil
	}
	server = strings.TrimSpace(server)
	if server == "" {
		return nil
	}
	raw := server
	if strings.Contains(server, "=") {
		raw = ""
		for _, part := range strings.Split(server, ";") {
			kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
			if len(kv) != 2 {
				continue
			}
			p := strings.TrimSpace(kv[0])
			if p == scheme || (p == "http" && scheme == "https") {
				raw = strings.TrimSpace(kv[1])
				break
			}
		}
		if raw == "" {
			// Some configs only provide "http=..." for both schemes.
			for _, part := range strings.Split(server, ";") {
				kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
				if len(kv) == 2 && strings.TrimSpace(kv[0]) == "http" {
					raw = strings.TrimSpace(kv[1])
					break
				}
			}
		}
	}
	if raw == "" {
		return nil
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil
	}
	return u
}

// ProxyFunc returns a proxy resolver that prefers environment variables and
// falls back to Windows Internet Settings.
func ProxyFunc() func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		if envProxyConfigured() {
			return http.ProxyFromEnvironment(req)
		}
		if req == nil || req.URL == nil {
			return nil, nil
		}
		host := strings.ToLower(req.URL.Hostname())
		if host == "localhost" || host == "127.0.0.1" || host == "::1" {
			return nil, nil
		}
		return systemProxyURL(strings.ToLower(req.URL.Scheme)), nil
	}
}
