package httpapi

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/session"
)

// Server wires HTTP handlers to their dependencies.
type Server struct {
	cfg      config.Config
	log      *slog.Logger
	queries  *db.Queries
	sessions *session.Manager
	rdb      *redis.Client
}

func NewServer(cfg config.Config, log *slog.Logger, queries *db.Queries, sessions *session.Manager, rdb *redis.Client) *Server {
	return &Server{cfg: cfg, log: log, queries: queries, sessions: sessions, rdb: rdb}
}

// Router builds the Gin engine with all routes registered.
func (s *Server) Router() *gin.Engine {
	if s.cfg.IsProduction() {
		gin.SetMode(gin.ReleaseMode)
	}
	r := gin.New()
	r.Use(gin.Recovery())
	// No reverse-proxy trust by default; Caddy terminates TLS on the same host
	// in production, so ClientIP resolves to the loopback address there.
	_ = r.SetTrustedProxies(nil)
	r.Use(s.requestLogger())
	r.Use(s.cors())

	v1 := r.Group("/api/v1")
	{
		v1.GET("/health", s.handleHealth)

		auth := v1.Group("/auth")
		auth.Use(s.rateLimit("auth", 30, time.Minute))
		{
			auth.POST("/register", s.handleRegister)
			auth.POST("/login", s.handleLogin)
			auth.POST("/logout", s.handleLogout)
			auth.GET("/me", s.authRequired(), s.handleMe)
		}
	}
	return r
}

func (s *Server) handleHealth(c *gin.Context) {
	c.JSON(http.StatusOK, api.HealthResponse{Status: "ok"})
}
