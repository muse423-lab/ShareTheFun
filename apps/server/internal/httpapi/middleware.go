package httpapi

import (
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const (
	sessionCookieName = "stf_session"
	ctxUserKey        = "stf.user"
)

type authedUser struct {
	ID             uuid.UUID
	Username       string
	Email          *string
	DisplayName    string
	AvatarURL      *string
	IsSuperadmin   bool
	Status         string
	CreatedAt      time.Time
	TokenForCookie string
}

func currentUser(c *gin.Context) (authedUser, bool) {
	v, ok := c.Get(ctxUserKey)
	if !ok {
		return authedUser{}, false
	}
	u, ok := v.(authedUser)
	return u, ok
}

func (s *Server) requestLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		s.log.Info("http",
			"method", c.Request.Method,
			"path", c.Request.URL.Path,
			"status", c.Writer.Status(),
			"durationMs", time.Since(start).Milliseconds(),
			"ip", c.ClientIP(),
		)
	}
}

func (s *Server) cors() gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" && origin == s.cfg.WebOrigin {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Vary", "Origin")
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Access-Control-Allow-Headers", "Content-Type")
			c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

// rateLimit applies a fixed-window per-IP limit backed by Redis. On Redis
// failure the request is allowed through (fail-open) so auth stays available
// during a cache outage.
func (s *Server) rateLimit(name string, limit int64, window time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		key := fmt.Sprintf("stf:rl:%s:%s", name, c.ClientIP())
		n, err := s.rdb.Incr(ctx, key).Result()
		if err == nil && n == 1 {
			_ = s.rdb.Expire(ctx, key, window).Err()
		}
		if err == nil && n > limit {
			ttl, _ := s.rdb.TTL(ctx, key).Result()
			retry := int(ttl.Seconds())
			if retry < 1 {
				retry = 1
			}
			c.Header("Retry-After", fmt.Sprintf("%d", retry))
			abortError(c, http.StatusTooManyRequests, "rate_limited", "操作太频繁了，请稍后再试")
			return
		}
		c.Next()
	}
}

// authRequired resolves the session cookie into a user and rejects anonymous
// or banned accounts.
func (s *Server) authRequired() gin.HandlerFunc {
	return func(c *gin.Context) {
		token, err := c.Cookie(sessionCookieName)
		if err != nil || token == "" {
			abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
			return
		}
		ctx := c.Request.Context()
		userID, found, err := s.sessions.UserID(ctx, token)
		if err != nil {
			s.log.Error("session lookup failed", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		if !found {
			clearSessionCookie(c, s.cfg.CookieSecure)
			abortError(c, http.StatusUnauthorized, "unauthenticated", "登录已过期，请重新登录")
			return
		}

		uid, err := uuid.Parse(userID)
		if err != nil {
			abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
			return
		}
		u, err := s.queries.GetUserByID(ctx, uid)
		if err != nil {
			abortError(c, http.StatusUnauthorized, "unauthenticated", "账号不存在，请重新登录")
			return
		}
		if u.Status == "banned" {
			abortError(c, http.StatusForbidden, "account_banned", "账号已被封禁")
			return
		}

		c.Set(ctxUserKey, authedUser{
			ID:             u.ID,
			Username:       u.Username,
			Email:          u.Email,
			DisplayName:    u.DisplayName,
			AvatarURL:      u.AvatarUrl,
			IsSuperadmin:   u.IsSuperadmin,
			Status:         u.Status,
			CreatedAt:      u.CreatedAt,
			TokenForCookie: token,
		})
		c.Next()
	}
}

func setSessionCookie(c *gin.Context, token string, ttl time.Duration, secure bool) {
	maxAge := int(ttl.Seconds())
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func clearSessionCookie(c *gin.Context, secure bool) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}
