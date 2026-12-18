package httpapi

import (
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/turn"
)

// iceRequestHost derives the hostname clients used to reach this server so
// loopback TURN/STUN defaults (turn:localhost:3478) can be rewritten to an
// address that phones/other LAN devices can actually reach.
func iceRequestHost(c *gin.Context) string {
	host := strings.TrimSpace(c.Request.Host)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	} else {
		host = strings.Trim(host, "[]")
	}
	if isLoopbackHost(host) {
		if origin := strings.TrimSpace(c.GetHeader("Origin")); origin != "" {
			if u, err := url.Parse(origin); err == nil && u.Hostname() != "" && !isLoopbackHost(u.Hostname()) {
				host = u.Hostname()
			}
		}
	}
	if host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return host
}

func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "" || h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]"
}

// rewriteLocalICEURLs swaps a loopback host in ICE URLs with requestHost so
// dev TURN defaults work from other devices on the LAN.
func rewriteLocalICEURLs(urls []string, requestHost string) []string {
	if requestHost == "" || isLoopbackHost(requestHost) {
		return urls
	}
	out := make([]string, len(urls))
	for i, raw := range urls {
		replaced := raw
		for _, local := range []string{"localhost", "127.0.0.1", "[::1]"} {
			if strings.Contains(raw, ":"+local+":") || strings.Contains(raw, "://"+local+":") {
				replaced = strings.Replace(raw, local, requestHost, 1)
				break
			}
		}
		out[i] = replaced
	}
	return out
}

// handleRTCIce returns STUN/TURN servers for the WebRTC mesh. TURN uses
// time-limited coturn REST API credentials bound to the current user.
func (s *Server) handleRTCIce(c *gin.Context) {
	user, _ := currentUser(c)
	cfg := turn.BuildConfig(
		s.cfg.StunURLs,
		s.cfg.TurnURLs,
		s.cfg.TurnSecret,
		user.ID.String(),
		s.cfg.TurnTTL,
		time.Now(),
	)
	host := iceRequestHost(c)
	servers := make([]api.IceServer, 0, len(cfg.IceServers))
	for _, srv := range cfg.IceServers {
		item := api.IceServer{Urls: rewriteLocalICEURLs(srv.URLs, host)}
		if srv.Username != "" {
			username := srv.Username
			item.Username = &username
		}
		if srv.Credential != "" {
			credential := srv.Credential
			item.Credential = &credential
		}
		servers = append(servers, item)
	}
	c.JSON(http.StatusOK, api.IceConfigResponse{IceServers: servers})
}
