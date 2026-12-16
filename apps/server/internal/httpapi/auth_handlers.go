package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/auth"
	"sharethefun/server/internal/db"
)

func (s *Server) handleRegister(c *gin.Context) {
	var req api.RegisterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}

	username := auth.NormalizeUsername(req.Username)
	if err := auth.ValidateUsername(username); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_username", err.Error())
		return
	}

	var email *string
	if req.Email != nil {
		if normalized := auth.NormalizeEmail(string(*req.Email)); normalized != "" {
			if err := auth.ValidateEmail(normalized); err != nil {
				abortError(c, http.StatusBadRequest, "invalid_email", err.Error())
				return
			}
			email = &normalized
		}
	}

	if err := auth.ValidatePassword(req.Password); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}

	ctx := c.Request.Context()

	// Friendly conflict messages before hashing (the hash is intentionally costly).
	if _, err := s.queries.GetUserByUsername(ctx, username); err == nil {
		abortError(c, http.StatusConflict, "username_taken", "这个用户名已经被占用了")
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		s.log.Error("lookup username", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if email != nil {
		if _, err := s.queries.GetUserByEmail(ctx, *email); err == nil {
			abortError(c, http.StatusConflict, "email_taken", "这个邮箱已经注册过了")
			return
		} else if !errors.Is(err, pgx.ErrNoRows) {
			s.log.Error("lookup email", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
	}

	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		s.log.Error("hash password", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}

	u, err := s.queries.CreateUser(ctx, db.CreateUserParams{
		Username:     username,
		Email:        email,
		PasswordHash: hash,
		DisplayName:  username,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			abortError(c, http.StatusConflict, "account_exists", "用户名或邮箱已被占用")
			return
		}
		s.log.Error("create user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}

	s.issueSession(c, u, http.StatusCreated)
}

func (s *Server) handleLogin(c *gin.Context) {
	var req api.LoginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	identifier := strings.TrimSpace(req.Identifier)
	if identifier == "" || req.Password == "" {
		abortError(c, http.StatusBadRequest, "invalid_request", "请输入账号和密码")
		return
	}

	ctx := c.Request.Context()
	u, err := s.queries.GetUserByIdentifier(ctx, identifier)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			auth.BurnPasswordCheck(req.Password)
			abortError(c, http.StatusUnauthorized, "invalid_credentials", "用户名或密码不正确")
			return
		}
		s.log.Error("lookup user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}

	ok, err := auth.VerifyPassword(req.Password, u.PasswordHash)
	if err != nil || !ok {
		abortError(c, http.StatusUnauthorized, "invalid_credentials", "用户名或密码不正确")
		return
	}
	if u.Status == "banned" {
		abortError(c, http.StatusForbidden, "account_banned", "账号已被封禁")
		return
	}

	s.issueSession(c, u, http.StatusOK)
}

func (s *Server) handleLogout(c *gin.Context) {
	token, _ := c.Cookie(sessionCookieName)
	if token != "" {
		if err := s.sessions.Revoke(c.Request.Context(), token); err != nil {
			s.log.Warn("revoke session", "error", err)
		}
	}
	clearSessionCookie(c, s.cfg.CookieSecure)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleMe(c *gin.Context) {
	u, ok := currentUser(c)
	if !ok {
		abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return
	}
	c.JSON(http.StatusOK, api.AuthResponse{User: api.User{
		Id:           u.ID.String(),
		Username:     u.Username,
		Email:        u.Email,
		DisplayName:  u.DisplayName,
		AvatarUrl:    u.AvatarURL,
		IsSuperadmin: u.IsSuperadmin,
		CreatedAt:    u.CreatedAt.UTC(),
	}})
}

func (s *Server) issueSession(c *gin.Context, u db.User, status int) {
	token, err := s.sessions.Create(c.Request.Context(), u.ID.String())
	if err != nil {
		s.log.Error("create session", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	setSessionCookie(c, token, s.sessions.TTL(), s.cfg.CookieSecure)
	c.JSON(status, api.AuthResponse{User: toAPIUser(u)})
}

func toAPIUser(u db.User) api.User {
	return api.User{
		Id:           u.ID.String(),
		Username:     u.Username,
		Email:        u.Email,
		DisplayName:  u.DisplayName,
		AvatarUrl:    u.AvatarUrl,
		IsSuperadmin: u.IsSuperadmin,
		CreatedAt:    u.CreatedAt.UTC(),
	}
}
