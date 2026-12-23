package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/auth"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
)

func (s *Server) superadminRequired() gin.HandlerFunc {
	return func(c *gin.Context) {
		user, ok := currentUser(c)
		if !ok {
			abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
			return
		}
		if !user.IsSuperadmin {
			abortError(c, http.StatusForbidden, "forbidden", "只有超级管理员可以访问")
			return
		}
		c.Next()
	}
}

func adminPaging(c *gin.Context) (search string, limit, offset int32) {
	search = strings.TrimSpace(c.Query("q"))
	limit = 100
	if n, err := strconv.Atoi(c.Query("limit")); err == nil && n > 0 {
		if n > 200 {
			n = 200
		}
		limit = int32(n)
	}
	if n, err := strconv.Atoi(c.Query("offset")); err == nil && n > 0 {
		offset = int32(n)
	}
	return search, limit, offset
}

func toAPIAdminUser(id uuid.UUID, username string, email *string, displayName string, avatarURL *string, isSuperadmin bool, status string, createdAt time.Time) api.AdminUser {
	return api.AdminUser{
		Id:           id.String(),
		Username:     username,
		Email:        email,
		DisplayName:  displayName,
		AvatarUrl:    avatarURL,
		IsSuperadmin: isSuperadmin,
		Status:       status,
		CreatedAt:    createdAt.UTC(),
	}
}

func (s *Server) handleAdminListUsers(c *gin.Context) {
	search, limit, offset := adminPaging(c)
	rows, err := s.queries.AdminListUsers(c.Request.Context(), db.AdminListUsersParams{
		Search:    search,
		RowLimit:  limit,
		RowOffset: offset,
	})
	if err != nil {
		s.log.Error("admin list users", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.AdminUser, 0, len(rows))
	for _, row := range rows {
		items = append(items, toAPIAdminUser(row.ID, row.Username, row.Email, row.DisplayName, row.AvatarUrl, row.IsSuperadmin, row.Status, row.CreatedAt))
	}
	c.JSON(http.StatusOK, api.AdminUserListResponse{Items: items})
}

func (s *Server) handleAdminUpdateUserStatus(c *gin.Context) {
	id, err := uuid.Parse(c.Param("userId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	var req api.AdminUserStatusRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	if req.Status != "active" && req.Status != "banned" {
		abortError(c, http.StatusBadRequest, "invalid_status", "账号状态只能是 active 或 banned")
		return
	}
	target, err := s.queries.GetUserByID(c.Request.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	if err != nil {
		s.log.Error("admin get user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if target.IsSuperadmin {
		abortError(c, http.StatusForbidden, "forbidden", "不能修改超级管理员的账号状态")
		return
	}
	updated, err := s.queries.AdminSetUserStatus(c.Request.Context(), db.AdminSetUserStatusParams{
		Status: string(req.Status),
		ID:     id,
	})
	if err != nil {
		s.log.Error("admin set user status", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusOK, toAPIAdminUser(
		updated.ID, updated.Username, updated.Email, updated.DisplayName, updated.AvatarUrl,
		updated.IsSuperadmin, updated.Status, updated.CreatedAt,
	))
}

func (s *Server) handleAdminListRooms(c *gin.Context) {
	search, limit, offset := adminPaging(c)
	rows, err := s.queries.AdminListRooms(c.Request.Context(), db.AdminListRoomsParams{
		Search:    search,
		RowLimit:  limit,
		RowOffset: offset,
	})
	if err != nil {
		s.log.Error("admin list rooms", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.AdminRoom, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.AdminRoom{
			Code:        row.Code,
			Name:        row.Name,
			OwnerName:   row.OwnerName,
			Visibility:  api.RoomVisibility(row.Visibility),
			MemberCount: int(row.MemberCount),
			OnlineCount: s.hub.OnlineCount(row.ID),
			CreatedAt:   row.CreatedAt.UTC(),
		})
	}
	c.JSON(http.StatusOK, api.AdminRoomListResponse{Items: items})
}

func (s *Server) handleAdminDeleteRoom(c *gin.Context) {
	code := strings.ToUpper(strings.TrimSpace(c.Param("code")))
	room, err := s.queries.GetRoomByCode(c.Request.Context(), code)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "room_not_found", "房间不存在")
		return
	}
	if err != nil {
		s.log.Error("admin get room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	actor, _ := currentUser(c)
	s.notifyRoomDissolved(c.Request.Context(), room.ID, room.Code, room.Name, actor.ID, actor.DisplayName)
	if err := s.queries.DeleteRoom(c.Request.Context(), room.ID); err != nil {
		s.log.Error("admin delete room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	_, _ = s.hub.Publish(room.ID, realtime.TypeRoomDeleted, wsRoomDeletedPayload{RoomID: room.ID.String()})
	s.hub.CloseRoom(room.ID)
	s.activity.DeleteRoom(room.ID)
	s.relay.DeleteByRoom(room.ID)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleAdminResetUserPassword(c *gin.Context) {
	id, err := uuid.Parse(c.Param("userId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	var req api.AdminResetPasswordRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	ctx := c.Request.Context()
	target, err := s.queries.GetUserByID(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	if err != nil {
		s.log.Error("admin get user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if target.IsSuperadmin {
		abortError(c, http.StatusForbidden, "forbidden", "不能重置超级管理员的密码")
		return
	}
	if err := auth.ValidatePassword(req.Password); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		s.log.Error("hash password", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if err := s.queries.UpdateUserPassword(ctx, db.UpdateUserPasswordParams{
		PasswordHash: hash,
		ID:           id,
	}); err != nil {
		s.log.Error("admin reset user password", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleAdminDeleteUser(c *gin.Context) {
	id, err := uuid.Parse(c.Param("userId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	ctx := c.Request.Context()
	target, err := s.queries.GetUserByID(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	if err != nil {
		s.log.Error("admin get user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if target.IsSuperadmin {
		abortError(c, http.StatusForbidden, "forbidden", "不能删除超级管理员")
		return
	}
	actor, _ := currentUser(c)
	rooms, err := s.queries.ListRoomsByOwner(ctx, id)
	if err != nil {
		s.log.Error("admin list owned rooms", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.log.Error("admin delete user begin tx", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	qtx := s.queries.WithTx(tx)
	for _, room := range rooms {
		roomName := room.Code
		if full, getErr := s.queries.GetRoomByID(ctx, room.ID); getErr == nil {
			roomName = full.Name
		}
		s.notifyRoomDissolved(ctx, room.ID, room.Code, roomName, id, actor.DisplayName)
		if err := qtx.DeleteRoom(ctx, room.ID); err != nil {
			s.log.Error("admin delete owned room", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
	}
	if err := qtx.AdminDeleteUser(ctx, id); err != nil {
		s.log.Error("admin delete user", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.log.Error("admin delete user commit", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	for _, room := range rooms {
		_, _ = s.hub.Publish(room.ID, realtime.TypeRoomDeleted, wsRoomDeletedPayload{RoomID: room.ID.String()})
		s.hub.CloseRoom(room.ID)
		s.activity.DeleteRoom(room.ID)
		s.relay.DeleteByRoom(room.ID)
	}
	c.Status(http.StatusNoContent)
}
