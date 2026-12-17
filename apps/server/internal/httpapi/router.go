package httpapi

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/api"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/mediaproxy"
	"sharethefun/server/internal/realtime"
	"sharethefun/server/internal/relay"
	"sharethefun/server/internal/session"
)

// Server wires HTTP handlers to their dependencies.
type Server struct {
	cfg      config.Config
	log      *slog.Logger
	pool     *pgxpool.Pool
	queries  *db.Queries
	sessions *session.Manager
	rdb      *redis.Client
	hub      *realtime.Hub
	activity *activity.Service
	relay    *relay.Service
	proxy    *mediaproxy.Proxy
}

func NewServer(
	cfg config.Config,
	log *slog.Logger,
	pool *pgxpool.Pool,
	queries *db.Queries,
	sessions *session.Manager,
	rdb *redis.Client,
	hub *realtime.Hub,
	activitySvc *activity.Service,
	relaySvc *relay.Service,
) *Server {
	return &Server{
		cfg: cfg, log: log, pool: pool, queries: queries, sessions: sessions, rdb: rdb,
		hub: hub, activity: activitySvc, relay: relaySvc, proxy: mediaproxy.New(),
	}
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

		authed := v1.Group("")
		authed.Use(s.authRequired())
		{
			authed.GET("/ws", s.handleWS)
			authed.GET("/proxy/media", s.handleMediaProxy)
			authed.GET("/rtc/ice", s.handleRTCIce)
			authed.GET("/relay/:file", s.handleRelayGet)
			authed.HEAD("/relay/:file", s.handleRelayGet)

			rooms := authed.Group("/rooms")
			{
				rooms.GET("", s.handleListRooms)
				rooms.POST("", s.rateLimit("room-create", 10, time.Minute), s.handleCreateRoom)
				rooms.GET("/mine", s.handleListMyRooms)
				rooms.GET("/:code", s.handleGetRoom)
				rooms.PATCH("/:code", s.handleUpdateRoom)
				rooms.DELETE("/:code", s.handleDeleteRoom)
				rooms.POST("/:code/join", s.handleJoinRoom)
				rooms.POST("/:code/leave", s.handleLeaveRoom)
				rooms.PATCH("/:code/members/:userId", s.handleUpdateRoomMemberRole)
				rooms.DELETE("/:code/members/:userId", s.handleKickRoomMember)
				rooms.POST("/:code/transfer", s.handleTransferRoomOwnership)
				rooms.GET("/:code/messages", s.handleListMessages)
				rooms.POST("/:code/relay", s.handleRelayUpload)
				rooms.GET("/:code/files", s.handleListRoomFiles)
				rooms.POST("/:code/files/folders", s.handleCreateRoomFolder)
				rooms.POST("/:code/files/items", s.handleCreateRoomItem)
				rooms.PATCH("/:code/files/:fileId", s.handleRenameRoomFile)
				rooms.DELETE("/:code/files/:fileId", s.handleDeleteRoomFile)
			}
		}
	}
	return r
}

func (s *Server) handleHealth(c *gin.Context) {
	c.JSON(http.StatusOK, api.HealthResponse{Status: "ok"})
}
