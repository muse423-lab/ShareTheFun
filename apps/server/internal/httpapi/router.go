package httpapi

import (
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bilibili"
	"sharethefun/server/internal/bindingbox"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
	"sharethefun/server/internal/mediaproxy"
	"sharethefun/server/internal/netease"
	"sharethefun/server/internal/qqmusic"
	"sharethefun/server/internal/realtime"
	"sharethefun/server/internal/relay"
	"sharethefun/server/internal/session"
	"sharethefun/server/internal/storage"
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
	bilibili *bilibili.Client
	netease  *netease.Client
	qqmusic  *qqmusic.Client
	storages *storage.Service
	hongguo  hongguo.Provider

	iptvMu    sync.Mutex
	iptvCache map[string]iptvCacheEntry

	bindingBox      *bindingbox.Box
	bindingMu       sync.Mutex
	bindingSessions map[string]*pendingBinding

	hongguoSMSMfaMu         sync.Mutex
	hongguoSMSMfaChallenges map[string]*hongguoSMSMFAChallenge
	hongguoSMSMfaNow        func() time.Time

	hongguoMFAQRMu       sync.Mutex
	hongguoMFAQRAttempts map[string]*hongguoMFAQRAttempt
	hongguoMFAQRNow      func() time.Time

	hongguoProfileBackfillMu   sync.Mutex
	hongguoProfileBackfillNext map[string]time.Time

	searchMu    sync.Mutex
	searchCache map[string]searchCacheEntry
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
	if activitySvc != nil && queries != nil {
		activitySvc.SetWatchNextResolver(newWatchNextResolver(queries, log))
	}
	return &Server{
		cfg: cfg, log: log, pool: pool, queries: queries, sessions: sessions, rdb: rdb,
		hub: hub, activity: activitySvc, relay: relaySvc, proxy: mediaproxy.New(),
		bilibili: bilibili.NewClient(),
		netease:  netease.NewClient(),
		qqmusic:  qqmusic.NewClient(),
		storages: storage.New(),
		hongguo:  newHongguoProvider(cfg, log),

		iptvCache: make(map[string]iptvCacheEntry),

		bindingBox:      bindingbox.New(cfg.BindingSecret),
		bindingSessions: make(map[string]*pendingBinding),
		searchCache:     make(map[string]searchCacheEntry),
	}
}

// Close releases long-lived resources such as the headless browser used by
// the Hongguo web provider.
func (s *Server) Close() {
	if s == nil {
		return
	}
	if closer, ok := s.hongguo.(interface{ Close() error }); ok {
		_ = closer.Close()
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

	v1 := r.Group("/api/v1")
	{
		v1.GET("/health", s.handleHealth)

		auth := v1.Group("/auth")
		auth.Use(s.rateLimit("auth", 30, time.Minute))
		{
			auth.POST("/register", s.handleRegister)
			auth.POST("/login", s.handleLogin)
			auth.POST("/logout", s.handleLogout)
		}
		// Session lookups happen on every page load; only credential-changing
		// endpoints are rate limited by the auth group above.
		v1.GET("/auth/me", s.authRequired(), s.handleMe)

		authed := v1.Group("")
		authed.Use(s.authRequired())
		{
			authed.GET("/ws", s.handleWS)
			authed.PATCH("/auth/me", s.handleUpdateProfile)
			authed.POST("/auth/password", s.handleChangePassword)
			authed.GET("/auth/me/bindings", s.handleListBindings)
			authed.DELETE("/auth/me/bindings/:platform", s.handleDeleteBinding)
			authed.POST("/auth/me/bindings/:platform/qr", s.handleStartBindingQR)
			authed.GET("/auth/me/bindings/:platform/qr/:sessionId", s.handlePollBindingQR)
			authed.POST("/auth/me/bindings/:platform/qr/:sessionId/captcha", s.handleSubmitBindingCaptcha)
			authed.POST("/auth/me/bindings/hongguo/sms/send", s.rateLimit("hongguo-sms", 5, time.Minute), s.handleHongguoSmsSendCode)
			authed.POST("/auth/me/bindings/hongguo/sms/login", s.handleHongguoSmsLogin)
			authed.POST("/auth/me/bindings/hongguo/sms/mfa/verify", s.rateLimit("hongguo-sms-mfa", 10, time.Minute), s.handleHongguoSmsMFAVerify)
			authed.POST("/auth/me/bindings/hongguo/sms/mfa/qr", s.rateLimit("hongguo-sms-mfa-qr", 5, time.Minute), s.handleHongguoSmsMFAQRStart)
			authed.GET("/auth/me/bindings/hongguo/sms/mfa/qr/:sessionId", s.rateLimit("hongguo-sms-mfa-qr-poll", 120, time.Minute), s.handleHongguoSmsMFAQRPoll)
			authed.GET("/auth/me/storages", s.handleListCloudStorages)
			authed.POST("/auth/me/storages", s.handleCreateCloudStorage)
			authed.PATCH("/auth/me/storages/:storageId", s.handleUpdateCloudStorage)
			authed.DELETE("/auth/me/storages/:storageId", s.handleDeleteCloudStorage)
			authed.POST("/auth/me/storages/:storageId/test", s.handleTestCloudStorage)
			authed.GET("/auth/me/storages/:storageId/entries", s.handleListCloudStorageEntries)
			authed.GET("/auth/me/storages/:storageId/image", s.handleCloudStorageImage)
			authed.GET("/auth/me/storages/:storageId/scan", s.handleScanCloudStorageMedia)
			authed.GET("/auth/me/storages/:storageId/search", s.rateLimit("cloud-search", 60, time.Minute), s.handleSearchCloudStorageMedia)
			authed.POST("/invites/:token/open", s.handleOpenRoomInvite)
			authed.GET("/notifications", s.handleListNotifications)
			authed.POST("/notifications/read-all", s.handleMarkAllNotificationsRead)
			authed.DELETE("/notifications/read", s.handleClearReadNotifications)
			authed.POST("/notifications/:notificationId/read", s.handleMarkNotificationRead)
			authed.GET("/proxy/media", s.handleMediaProxy)
			authed.GET("/bilibili/resolve", s.handleBilibiliResolve)
			authed.GET("/bilibili/search", s.rateLimit("search", 60, time.Minute), s.handleBilibiliSearch)
			authed.GET("/bilibili/play", s.handleBilibiliPlay)
			authed.GET("/bilibili/danmaku", s.handleBilibiliDanmaku)
			authed.GET("/bilibili/live/play", s.handleBilibiliLivePlay)
			authed.GET("/netease/resolve", s.handleNeteaseResolve)
			authed.GET("/netease/search", s.rateLimit("search", 60, time.Minute), s.handleNeteaseSearch)
			authed.GET("/netease/play", s.handleNeteasePlay)
			authed.GET("/netease/lyric", s.handleNeteaseLyric)
			authed.GET("/qqmusic/resolve", s.handleQQMusicResolve)
			authed.GET("/qqmusic/search", s.rateLimit("search", 60, time.Minute), s.handleQQMusicSearch)
			authed.GET("/qqmusic/play", s.handleQQMusicPlay)
			authed.GET("/qqmusic/lyric", s.handleQQMusicLyric)
			authed.GET("/hongguo/config", s.handleHongguoConfig)
			authed.GET("/hongguo/search", s.rateLimit("search", 60, time.Minute), s.handleHongguoSearch)
			authed.GET("/hongguo/episodes", s.handleHongguoEpisodes)
			authed.GET("/hongguo/play", s.handleHongguoPlay)
			authed.GET("/hongguo/media/:token", s.handleHongguoMedia)
			authed.HEAD("/hongguo/media/:token", s.handleHongguoMedia)
			authed.GET("/iptv/channels", s.handleIptvChannels)
			authed.GET("/rtc/ice", s.handleRTCIce)
			authed.GET("/relay/:file", s.handleRelayGet)
			authed.HEAD("/relay/:file", s.handleRelayGet)

			admin := authed.Group("/admin")
			admin.Use(s.superadminRequired())
			{
				admin.GET("/users", s.handleAdminListUsers)
				admin.PATCH("/users/:userId/status", s.handleAdminUpdateUserStatus)
				admin.DELETE("/users/:userId", s.handleAdminDeleteUser)
				admin.POST("/users/:userId/password", s.handleAdminResetUserPassword)
				admin.GET("/rooms", s.handleAdminListRooms)
				admin.DELETE("/rooms/:code", s.handleAdminDeleteRoom)
			}

			rooms := authed.Group("/rooms")
			{
				rooms.GET("", s.handleListRooms)
				rooms.POST("", s.rateLimit("room-create", 10, time.Minute), s.handleCreateRoom)
				rooms.GET("/mine", s.handleListMyRooms)
				rooms.GET("/:code", s.handleGetRoom)
				rooms.PATCH("/:code", s.handleUpdateRoom)
				rooms.DELETE("/:code", s.handleDeleteRoom)
				rooms.POST("/:code/join", s.handleJoinRoom)
				rooms.POST("/:code/invites", s.handleCreateRoomInvite)
				rooms.POST("/:code/leave", s.handleLeaveRoom)
				rooms.PATCH("/:code/members/:userId", s.handleUpdateRoomMemberRole)
				rooms.DELETE("/:code/members/:userId", s.handleKickRoomMember)
				rooms.POST("/:code/transfer", s.handleTransferRoomOwnership)
				rooms.GET("/:code/messages", s.handleListMessages)
				rooms.POST("/:code/relay", s.handleRelayUpload)
				rooms.GET("/:code/files", s.handleListRoomFiles)
				rooms.GET("/:code/files/:fileId/stream", s.handleCloudFileStream)
				rooms.HEAD("/:code/files/:fileId/stream", s.handleCloudFileStream)
				rooms.GET("/:code/files/:fileId/hls", s.handleCloudFileHLS)
				rooms.GET("/:code/files/:fileId/cover", s.handleCloudFileCover)
				rooms.GET("/:code/files/:fileId/lyric", s.handleCloudRoomFileLyric)
				rooms.POST("/:code/files/folders", s.handleCreateRoomFolder)
				rooms.POST("/:code/files/items", s.handleCreateRoomItem)
				rooms.PATCH("/:code/files/:fileId", s.handleRenameRoomFile)
				rooms.DELETE("/:code/files/:fileId", s.handleDeleteRoomFile)
			}
		}
	}
	if strings.TrimSpace(s.cfg.WebDir) != "" {
		s.registerStaticSPA(r)
	}
	return r
}

func (s *Server) handleHealth(c *gin.Context) {
	c.JSON(http.StatusOK, api.HealthResponse{Status: "ok"})
}
