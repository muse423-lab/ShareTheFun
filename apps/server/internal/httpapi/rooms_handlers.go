package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/auth"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
	"sharethefun/server/internal/room"
)

func parsePagination(c *gin.Context) (limit, offset int32) {
	limit = 20
	if v, err := strconv.Atoi(c.Query("limit")); err == nil && v >= 1 {
		if v > 50 {
			v = 50
		}
		limit = int32(v)
	}
	if v, err := strconv.Atoi(c.Query("offset")); err == nil && v >= 0 {
		offset = int32(v)
	}
	return limit, offset
}

// roomByCode resolves the :code path parameter or writes a 404/500 response.
func (s *Server) roomByCode(c *gin.Context) (db.Room, bool) {
	code := room.NormalizeCode(c.Param("code"))
	if !room.ValidateCode(code) {
		abortError(c, http.StatusNotFound, "room_not_found", "房间不存在")
		return db.Room{}, false
	}
	r, err := s.queries.GetRoomByCode(c.Request.Context(), code)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "room_not_found", "房间不存在")
		return db.Room{}, false
	}
	if err != nil {
		s.log.Error("get room by code", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.Room{}, false
	}
	return r, true
}

func (s *Server) membership(ctx context.Context, roomID, userID uuid.UUID) (db.RoomMember, bool, error) {
	m, err := s.queries.GetRoomMember(ctx, db.GetRoomMemberParams{RoomID: roomID, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.RoomMember{}, false, nil
	}
	if err != nil {
		return db.RoomMember{}, false, err
	}
	return m, true, nil
}

// requireMember ensures the current user belongs to roomID or writes 403/500.
func (s *Server) requireMember(c *gin.Context, roomID, userID uuid.UUID) (db.RoomMember, bool) {
	m, ok, err := s.membership(c.Request.Context(), roomID, userID)
	if err != nil {
		s.log.Error("get room member", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.RoomMember{}, false
	}
	if !ok {
		abortError(c, http.StatusForbidden, "not_member", "加入房间后才能执行此操作")
		return db.RoomMember{}, false
	}
	return m, true
}

func (s *Server) roomToAPI(r db.Room, ownerName string, memberCount int, myRole *string) api.Room {
	tags := r.Tags
	if tags == nil {
		tags = []string{}
	}
	return api.Room{
		Id:          r.ID.String(),
		Code:        r.Code,
		Name:        r.Name,
		Description: r.Description,
		Visibility:  api.RoomVisibility(r.Visibility),
		OwnerId:     r.OwnerID.String(),
		OwnerName:   ownerName,
		HasPassword: r.PasswordHash != nil,
		MaxMembers:  int(r.MaxMembers),
		MemberCount: memberCount,
		OnlineCount: s.hub.OnlineCount(r.ID),
		Tags:        tags,
		ThemeColor:  r.ThemeColor,
		CurrentActivity: func() *string {
			if kind := s.activity.CurrentStageKind(r.ID); kind != "" {
				return &kind
			}
			return nil
		}(),
		CreatedAt:    r.CreatedAt.UTC(),
		LastActiveAt: r.LastActiveAt.UTC(),
		MyRole:       myRole,
	}
}

// buildRoomDetail loads members, merges live presence and builds the DTO. When
// viewerID is nil myRole is left empty (used for broadcast payloads).
func (s *Server) buildRoomDetail(ctx context.Context, r db.Room, viewerID *uuid.UUID) (api.RoomDetail, error) {
	members, err := s.queries.ListRoomMembers(ctx, r.ID)
	if err != nil {
		return api.RoomDetail{}, err
	}
	online := make(map[string]bool)
	for _, id := range s.hub.OnlineUserIDs(r.ID) {
		online[id] = true
	}
	out := make([]api.RoomMember, 0, len(members))
	ownerName := ""
	var myRole *string
	for _, m := range members {
		if m.Role == "owner" {
			ownerName = m.DisplayName
		}
		uid := m.UserID.String()
		out = append(out, api.RoomMember{
			UserId:       uid,
			Username:     m.Username,
			DisplayName:  m.DisplayName,
			AvatarUrl:    m.AvatarUrl,
			Role:         api.Role(m.Role),
			IsController: m.IsController,
			Online:       online[uid],
			JoinedAt:     m.JoinedAt.UTC(),
		})
		if viewerID != nil && m.UserID == *viewerID {
			role := m.Role
			myRole = &role
		}
	}
	return api.RoomDetail{
		Room:    s.roomToAPI(r, ownerName, len(members), myRole),
		Members: out,
	}, nil
}

// publishRoomUpdated broadcasts a viewer-neutral room snapshot.
func (s *Server) publishRoomUpdated(ctx context.Context, r db.Room) {
	detail, err := s.buildRoomDetail(ctx, r, nil)
	if err != nil {
		s.log.Warn("build room detail for broadcast", "error", err)
		return
	}
	if _, err := s.hub.Publish(r.ID, realtime.TypeRoomUpdated, wsRoomUpdatedPayload{Room: detail.Room}); err != nil {
		s.log.Warn("publish room.updated", "error", err)
	}
}

func (s *Server) handleListRooms(c *gin.Context) {
	limit, offset := parsePagination(c)
	search := strings.TrimSpace(c.Query("q"))
	if utf8.RuneCountInString(search) > 40 {
		search = string([]rune(search)[:40])
	}
	// Neutralise LIKE wildcards typed by the user.
	search = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(search)
	rows, err := s.queries.ListPublicRooms(c.Request.Context(), db.ListPublicRoomsParams{
		Search:    search,
		RowOffset: offset,
		RowLimit:  limit,
	})
	if err != nil {
		s.log.Error("list public rooms", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.Room, 0, len(rows))
	for _, r := range rows {
		items = append(items, s.roomToAPI(db.Room{
			ID: r.ID, Code: r.Code, Name: r.Name, Description: r.Description, OwnerID: r.OwnerID,
			Visibility: r.Visibility, PasswordHash: r.PasswordHash, MaxMembers: r.MaxMembers,
			Tags: r.Tags, ThemeColor: r.ThemeColor, LastActiveAt: r.LastActiveAt, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
		}, r.OwnerName, int(r.MemberCount), nil))
	}
	c.JSON(http.StatusOK, api.RoomListResponse{Items: items})
}

func (s *Server) handleListMyRooms(c *gin.Context) {
	user, _ := currentUser(c)
	limit, offset := parsePagination(c)
	rows, err := s.queries.ListUserRooms(c.Request.Context(), db.ListUserRoomsParams{
		UserID:    user.ID,
		RowOffset: offset,
		RowLimit:  limit,
	})
	if err != nil {
		s.log.Error("list user rooms", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.Room, 0, len(rows))
	for _, r := range rows {
		role := r.MyRole
		items = append(items, s.roomToAPI(db.Room{
			ID: r.ID, Code: r.Code, Name: r.Name, Description: r.Description, OwnerID: r.OwnerID,
			Visibility: r.Visibility, PasswordHash: r.PasswordHash, MaxMembers: r.MaxMembers,
			Tags: r.Tags, ThemeColor: r.ThemeColor, LastActiveAt: r.LastActiveAt, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
		}, r.OwnerName, int(r.MemberCount), &role))
	}
	c.JSON(http.StatusOK, api.RoomListResponse{Items: items})
}

func (s *Server) handleCreateRoom(c *gin.Context) {
	user, _ := currentUser(c)
	var req api.CreateRoomRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}

	name := room.NormalizeName(req.Name)
	if err := room.ValidateName(name); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}
	description := ""
	if req.Description != nil {
		description = strings.TrimSpace(*req.Description)
		if err := room.ValidateDescription(description); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_description", err.Error())
			return
		}
	}
	visibility := "private"
	if req.Visibility != nil {
		visibility = string(*req.Visibility)
		if err := room.ValidateVisibility(visibility); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_visibility", err.Error())
			return
		}
	}
	maxMembers := room.DefaultMaxMembers
	if req.MaxMembers != nil {
		maxMembers = *req.MaxMembers
		if err := room.ValidateMaxMembers(maxMembers); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_max_members", err.Error())
			return
		}
	}
	tags := []string{}
	if req.Tags != nil {
		tags = room.NormalizeTags(*req.Tags)
		if err := room.ValidateTags(tags); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_tags", err.Error())
			return
		}
	}
	themeColor := ""
	if req.ThemeColor != nil {
		themeColor = room.NormalizeThemeColor(*req.ThemeColor)
		if err := room.ValidateThemeColor(themeColor); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_theme_color", err.Error())
			return
		}
	}
	// Visibility/password invariant: public rooms have no password, private
	// rooms must be password protected.
	rawPassword := ""
	if req.Password != nil {
		rawPassword = *req.Password
	}
	if visibility == "public" && rawPassword != "" {
		abortError(c, http.StatusBadRequest, "public_room_no_password", "公开房间不能设置密码")
		return
	}
	if visibility == "private" && rawPassword == "" {
		abortError(c, http.StatusBadRequest, "private_room_password_required", "私密房间必须设置密码")
		return
	}
	var passwordHash *string
	if rawPassword != "" {
		if err := room.ValidateRoomPassword(rawPassword); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_password", err.Error())
			return
		}
		h, err := auth.HashPassword(rawPassword)
		if err != nil {
			s.log.Error("hash room password", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		passwordHash = &h
	}

	ctx := c.Request.Context()
	var created db.Room
	createdOK := false
	for attempt := 0; attempt < 10 && !createdOK; attempt++ {
		code, err := room.GenerateCode()
		if err != nil {
			s.log.Error("generate room code", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}

		tx, err := s.pool.Begin(ctx)
		if err != nil {
			s.log.Error("begin create room tx", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		qtx := s.queries.WithTx(tx)
		r, err := qtx.CreateRoom(ctx, db.CreateRoomParams{
			Code:         code,
			Name:         name,
			Description:  description,
			OwnerID:      user.ID,
			Visibility:   visibility,
			PasswordHash: passwordHash,
			MaxMembers:   int32(maxMembers),
			Tags:         tags,
			ThemeColor:   themeColor,
		})
		if err == nil {
			if err = qtx.AddRoomMember(ctx, db.AddRoomMemberParams{RoomID: r.ID, UserID: user.ID, Role: "owner"}); err == nil {
				if err = tx.Commit(ctx); err == nil {
					created = r
					createdOK = true
					break
				}
			}
		}
		_ = tx.Rollback(ctx)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			continue // room code collision, retry with a new code
		}
		s.log.Error("create room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !createdOK {
		abortError(c, http.StatusInternalServerError, "code_generation_failed", "创建房间失败，请重试")
		return
	}

	detail, err := s.buildRoomDetail(ctx, created, &user.ID)
	if err != nil {
		s.log.Error("build room detail after create", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusCreated, detail)
}

func (s *Server) handleGetRoom(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	_, isMember, err := s.membership(ctx, r.ID, user.ID)
	if err != nil {
		s.log.Error("check membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember && r.Visibility != "public" {
		abortError(c, http.StatusForbidden, "not_member", "私密房间需要邀请才能查看")
		return
	}
	var viewer *uuid.UUID
	if isMember {
		viewer = &user.ID
	}
	detail, err := s.buildRoomDetail(ctx, r, viewer)
	if err != nil {
		s.log.Error("build room detail", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (s *Server) handleUpdateRoom(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	member, ok := s.requireMember(c, r.ID, user.ID)
	if !ok {
		return
	}
	if member.Role != "owner" && member.Role != "admin" {
		abortError(c, http.StatusForbidden, "forbidden", "只有房主或管理员可以修改房间设置")
		return
	}

	var req api.UpdateRoomRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}

	name := r.Name
	if req.Name != nil {
		name = room.NormalizeName(*req.Name)
		if err := room.ValidateName(name); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_name", err.Error())
			return
		}
	}
	description := r.Description
	if req.Description != nil {
		description = strings.TrimSpace(*req.Description)
		if err := room.ValidateDescription(description); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_description", err.Error())
			return
		}
	}
	visibility := r.Visibility
	if req.Visibility != nil {
		visibility = string(*req.Visibility)
		if err := room.ValidateVisibility(visibility); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_visibility", err.Error())
			return
		}
	}
	maxMembers := int(r.MaxMembers)
	if req.MaxMembers != nil {
		maxMembers = *req.MaxMembers
		if err := room.ValidateMaxMembers(maxMembers); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_max_members", err.Error())
			return
		}
		count, err := s.queries.CountRoomMembers(ctx, r.ID)
		if err != nil {
			s.log.Error("count room members", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		if int32(maxMembers) < count {
			abortError(c, http.StatusConflict, "max_members_too_small", "人数上限不能小于当前成员数")
			return
		}
	}
	tags := r.Tags
	if req.Tags != nil {
		tags = room.NormalizeTags(*req.Tags)
		if err := room.ValidateTags(tags); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_tags", err.Error())
			return
		}
	}
	themeColor := r.ThemeColor
	if req.ThemeColor != nil {
		themeColor = room.NormalizeThemeColor(*req.ThemeColor)
		if err := room.ValidateThemeColor(themeColor); err != nil {
			abortError(c, http.StatusBadRequest, "invalid_theme_color", err.Error())
			return
		}
	}
	passwordHash := r.PasswordHash
	if req.Password != nil {
		if *req.Password == "" {
			passwordHash = nil
		} else {
			if visibility == "public" {
				abortError(c, http.StatusBadRequest, "public_room_no_password", "公开房间不能设置密码")
				return
			}
			if err := room.ValidateRoomPassword(*req.Password); err != nil {
				abortError(c, http.StatusBadRequest, "invalid_password", err.Error())
				return
			}
			h, err := auth.HashPassword(*req.Password)
			if err != nil {
				s.log.Error("hash room password", "error", err)
				abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
				return
			}
			passwordHash = &h
		}
	}
	if visibility == "public" {
		// Public rooms never keep a password (switching public -> clears it).
		passwordHash = nil
	}
	if err := room.CheckPasswordPolicy(visibility, passwordHash != nil); err != nil {
		code := "invalid_room_policy"
		if errors.Is(err, room.ErrPublicRoomHasPassword) {
			code = "public_room_no_password"
		} else if errors.Is(err, room.ErrPrivateRoomNeedsPassword) {
			code = "private_room_password_required"
		}
		abortError(c, http.StatusBadRequest, code, err.Error())
		return
	}
	if tags == nil {
		tags = []string{}
	}

	updated, err := s.queries.UpdateRoom(ctx, db.UpdateRoomParams{
		Name:         name,
		Description:  description,
		Visibility:   visibility,
		PasswordHash: passwordHash,
		MaxMembers:   int32(maxMembers),
		Tags:         tags,
		ThemeColor:   themeColor,
		ID:           r.ID,
	})
	if err != nil {
		s.log.Error("update room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	s.publishRoomUpdated(ctx, updated)

	detail, err := s.buildRoomDetail(ctx, updated, &user.ID)
	if err != nil {
		s.log.Error("build room detail after update", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (s *Server) handleDeleteRoom(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	member, ok := s.requireMember(c, r.ID, user.ID)
	if !ok {
		return
	}
	if member.Role != "owner" {
		abortError(c, http.StatusForbidden, "forbidden", "只有房主可以删除房间")
		return
	}
	s.notifyRoomDissolved(ctx, r.ID, r.Code, r.Name, user.ID, user.DisplayName)
	if err := s.queries.DeleteRoom(ctx, r.ID); err != nil {
		s.log.Error("delete room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	_, _ = s.hub.Publish(r.ID, realtime.TypeRoomDeleted, wsRoomDeletedPayload{RoomID: r.ID.String()})
	s.hub.CloseRoom(r.ID)
	s.activity.DeleteRoom(r.ID)
	s.relay.DeleteByRoom(r.ID)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleJoinRoom(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()

	_, isMember, err := s.membership(ctx, r.ID, user.ID)
	if err != nil {
		s.log.Error("check membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		var req api.JoinRoomRequest
		if c.Request.ContentLength > 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
				return
			}
		}
		inviteToken := ""
		if req.InviteToken != nil {
			inviteToken = strings.TrimSpace(*req.InviteToken)
		}
		var joinedInvite *db.GetRoomInviteByTokenHashRow
		if inviteToken != "" {
			invite, inviteRoom, valid := s.resolveInvite(c, inviteToken)
			if !valid {
				return
			}
			if inviteRoom.ID != r.ID {
				abortError(c, http.StatusGone, "invite_invalid", "邀请链接与当前房间不匹配")
				return
			}
			joinedInvite = &invite
		}

		count, err := s.queries.CountRoomMembers(ctx, r.ID)
		if err != nil {
			s.log.Error("count room members", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		if count >= r.MaxMembers {
			abortError(c, http.StatusConflict, "room_full", "房间人满了")
			return
		}

		// A valid invite link is an alternate credential and bypasses the room
		// password; ordinary joins still verify the password for private rooms.
		if joinedInvite == nil && r.PasswordHash != nil {
			if req.Password == nil || *req.Password == "" {
				abortError(c, http.StatusForbidden, "room_password_required", "这个房间需要密码")
				return
			}
			valid, err := auth.VerifyPassword(*req.Password, *r.PasswordHash)
			if err != nil || !valid {
				abortError(c, http.StatusForbidden, "room_password_invalid", "房间密码不正确")
				return
			}
		}

		if err := s.queries.AddRoomMember(ctx, db.AddRoomMemberParams{RoomID: r.ID, UserID: user.ID, Role: "member"}); err != nil {
			s.log.Error("add room member", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		_ = s.queries.TouchRoomActivity(ctx, r.ID)

		if joinedInvite != nil {
			s.markInviteNotificationsRead(ctx, user.ID, joinedInvite.ID)
			if joinedInvite.InviterID != user.ID {
				actorID := user.ID
				inviteID := joinedInvite.ID
				if _, err := s.createNotification(ctx, notificationInput{
					UserID:    joinedInvite.InviterID,
					Type:      "invite_accepted",
					ActorID:   &actorID,
					ActorName: user.DisplayName,
					RoomCode:  r.Code,
					RoomName:  r.Name,
					InviteID:  &inviteID,
				}); err != nil {
					s.log.Warn("create invite accepted notification", "error", err)
				}
			}
		}
		member := api.RoomMember{
			UserId:      user.ID.String(),
			Username:    user.Username,
			DisplayName: user.DisplayName,
			AvatarUrl:   user.AvatarURL,
			Role:        api.Member,
			Online:      false,
			JoinedAt:    time.Now().UTC(),
		}
		_, _ = s.hub.Publish(r.ID, realtime.TypeRoomMemberJoined, wsMemberPayload{Member: member})
	}

	detail, err := s.buildRoomDetail(ctx, r, &user.ID)
	if err != nil {
		s.log.Error("build room detail after join", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (s *Server) handleLeaveRoom(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	member, isMember, err := s.membership(ctx, r.ID, user.ID)
	if err != nil {
		s.log.Error("check membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		c.Status(http.StatusNoContent)
		return
	}

	if member.Role == "owner" {
		members, err := s.queries.ListRoomMembers(ctx, r.ID)
		if err != nil {
			s.log.Error("list room members", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		var successor *db.ListRoomMembersRow
		for i := range members {
			if members[i].UserID != user.ID {
				successor = &members[i]
				break
			}
		}
		if successor == nil {
			// Last member leaves: the room ceases to exist.
			if err := s.queries.DeleteRoom(ctx, r.ID); err != nil {
				s.log.Error("delete empty room", "error", err)
				abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
				return
			}
			_, _ = s.hub.Publish(r.ID, realtime.TypeRoomDeleted, wsRoomDeletedPayload{RoomID: r.ID.String()})
			s.hub.CloseRoom(r.ID)
			s.activity.DeleteRoom(r.ID)
			s.relay.DeleteByRoom(r.ID)
			c.Status(http.StatusNoContent)
			return
		}
		// Transfer ownership to the next member (admins sort first, then join order).
		if err := s.queries.UpdateMemberRole(ctx, db.UpdateMemberRoleParams{RoomID: r.ID, UserID: successor.UserID, Role: "owner"}); err != nil {
			s.log.Error("transfer ownership role", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		if err := s.queries.UpdateRoomOwner(ctx, db.UpdateRoomOwnerParams{ID: r.ID, OwnerID: successor.UserID}); err != nil {
			s.log.Error("transfer ownership room", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		if err := s.queries.RemoveRoomMember(ctx, db.RemoveRoomMemberParams{RoomID: r.ID, UserID: user.ID}); err != nil {
			s.log.Error("remove leaving owner", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		actorID := user.ID
		if _, err := s.createNotification(ctx, notificationInput{
			UserID:    successor.UserID,
			Type:      "owner_transferred",
			ActorID:   &actorID,
			ActorName: user.DisplayName,
			RoomCode:  r.Code,
			RoomName:  r.Name,
		}); err != nil {
			s.log.Warn("create auto owner transfer notification", "error", err)
		}
		_, _ = s.hub.Publish(r.ID, realtime.TypeRoomMemberLeft, wsMemberLeftPayload{UserID: user.ID.String()})
		if updated, err := s.queries.GetRoomByID(ctx, r.ID); err == nil {
			s.publishRoomUpdated(ctx, updated)
		}
	} else {
		if err := s.queries.RemoveRoomMember(ctx, db.RemoveRoomMemberParams{RoomID: r.ID, UserID: user.ID}); err != nil {
			s.log.Error("remove room member", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		_, _ = s.hub.Publish(r.ID, realtime.TypeRoomMemberLeft, wsMemberLeftPayload{UserID: user.ID.String()})
	}
	s.hub.DisconnectUser(r.ID, user.ID)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleListMessages(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return
	}

	var beforeID *int64
	if raw := strings.TrimSpace(c.Query("beforeId")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v <= 0 {
			abortError(c, http.StatusBadRequest, "invalid_before_id", "beforeId 参数不正确")
			return
		}
		beforeID = &v
	}
	limit := 50
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			abortError(c, http.StatusBadRequest, "invalid_limit", "limit 参数不正确")
			return
		}
		if v > 100 {
			v = 100
		}
		limit = v
	}

	rows, err := s.queries.ListMessages(c.Request.Context(), db.ListMessagesParams{
		RoomID:   r.ID,
		BeforeID: beforeID,
		RowLimit: int32(limit),
	})
	if err != nil {
		s.log.Error("list messages", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	ids := make([]int64, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	reactions := map[int64][]api.MessageReaction{}
	if len(ids) > 0 {
		rRows, err := s.queries.ListReactionsForMessages(c.Request.Context(), ids)
		if err != nil {
			s.log.Error("list message reactions", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		reactions = groupReactions(rRows)
	}
	items := make([]api.Message, 0, len(rows))
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		items = append(items, toAPIMessage(db.Message{
			ID: row.ID, RoomID: row.RoomID, UserID: row.UserID, Kind: row.Kind,
			Content: row.Content, CreatedAt: row.CreatedAt,
		}, row.Username, row.DisplayName, row.AvatarUrl, reactions[row.ID]))
	}
	c.JSON(http.StatusOK, api.MessageListResponse{Items: items})
}

// groupReactions folds reaction rows into per-message grouped emoji counts,
// preserving first-seen order.
func groupReactions(rows []db.ListReactionsForMessagesRow) map[int64][]api.MessageReaction {
	out := map[int64][]api.MessageReaction{}
	index := map[int64]map[string]int{}
	for _, r := range rows {
		if _, ok := out[r.MessageID]; !ok {
			out[r.MessageID] = []api.MessageReaction{}
			index[r.MessageID] = map[string]int{}
		}
		pos, ok := index[r.MessageID][r.Emoji]
		if !ok {
			pos = len(out[r.MessageID])
			index[r.MessageID][r.Emoji] = pos
			out[r.MessageID] = append(out[r.MessageID], api.MessageReaction{
				Emoji:   r.Emoji,
				UserIds: []string{},
			})
		}
		out[r.MessageID][pos].UserIds = append(out[r.MessageID][pos].UserIds, r.UserID.String())
	}
	return out
}

func toAPIMessage(m db.Message, username, displayName, avatarURL *string, reactions []api.MessageReaction) api.Message {
	if reactions == nil {
		reactions = []api.MessageReaction{}
	}
	content := map[string]any{}
	if len(m.Content) > 0 {
		_ = json.Unmarshal(m.Content, &content)
	}
	var userID *string
	if m.UserID != nil {
		s := m.UserID.String()
		userID = &s
	}
	return api.Message{
		Id:          m.ID,
		RoomId:      m.RoomID.String(),
		UserId:      userID,
		Username:    username,
		DisplayName: displayName,
		AvatarUrl:   avatarURL,
		Kind:        api.MessageKind(m.Kind),
		Content:     content,
		CreatedAt:   m.CreatedAt.UTC(),
		Reactions:   reactions,
	}
}
