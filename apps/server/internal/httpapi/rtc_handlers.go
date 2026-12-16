package httpapi

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/turn"
)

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
	servers := make([]api.IceServer, 0, len(cfg.IceServers))
	for _, srv := range cfg.IceServers {
		item := api.IceServer{Urls: srv.URLs}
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
