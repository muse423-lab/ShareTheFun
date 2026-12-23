//go:build !windows

package netproxy

import (
	"net/http"
	"net/url"
)

// ProxyFunc returns the standard environment proxy resolver on non-Windows
// platforms.
func ProxyFunc() func(*http.Request) (*url.URL, error) {
	return http.ProxyFromEnvironment
}
