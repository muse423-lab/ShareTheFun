package httpapi

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
)

// publishMemberUpdated broadcasts a role change for one room member.
func (s *Server) publishMemberUpdated(ctx context.Context, roomID, userID uuid.UUID, role string) {
	if _, err := s.hub.Publish(roomID, realtime.TypeRoomMemberUpdated, wsMemberUpdatedPayload{
		UserID: userID.String(),
		Role:   role,
	}); err != nil {
		s.log.Warn("publish room.member.updated", "error", err)
	}
}

// parseMemberUserID reads and validates the :userId path parameter.
func parseMemberUserID(c *gin.Context) (uuid.UUID, bool) {
	id, err := uuid.Parse(strings.TrimSpace(c.Param("userId")))
	if err != nil {
		abortError(c, http.StatusNotFound, "member_not_found", "成员不存在")
		return uuid.Nil, false
	}
	return id, true
}

// handleUpdateRoomMemberRole grants or revokes room admin privileges. Only
// the room owner may change another member's role (between admin and member).
func (s *Server) handleUpdateRoomMemberRole(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	caller, ok := s.requireMember(c, r.ID, user.ID)
	if !ok {
		return
	}
	if caller.Role != "owner" {
		abortError(c, http.StatusForbidden, "forbidden", "只有房主可以调整管理权限")
		return
	}
	targetID, ok := parseMemberUserID(c)
	if !ok {
		return
	}
	if targetID == user.ID {
		abortError(c, http.StatusBadRequest, "cannot_modify_self", "不能修改自己的权限")
		return
	}
	var req api.UpdateRoomMemberRoleRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	role := strings.TrimSpace(req.Role)
	if role != "admin" && role != "member" {
		abortError(c, http.StatusBadRequest, "invalid_role", "权限只能是 admin 或 member")
		return
	}
	target, isMember, err := s.membership(ctx, r.ID, targetID)
	if err != nil {
		s.log.Error("lookup target member", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		abortError(c, http.StatusNotFound, "member_not_found", "成员不存在")
		return
	}
	if target.Role == "owner" {
		abortError(c, http.StatusBadRequest, "cannot_modify_owner", "不能修改房主的权限")
		return
	}
	if target.Role == role {
		c.Status(http.StatusNoContent)
		return
	}
	if err := s.queries.UpdateMemberRole(ctx, db.UpdateMemberRoleParams{
		RoomID: r.ID, UserID: targetID, Role: role,
	}); err != nil {
		s.log.Error("update member role", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	s.publishMemberUpdated(ctx, r.ID, targetID, role)
	actorID := user.ID
	if _, err := s.createNotification(ctx, notificationInput{
		UserID:    targetID,
		Type:      "member_role_changed",
		ActorID:   &actorID,
		ActorName: user.DisplayName,
		RoomCode:  r.Code,
		RoomName:  r.Name,
		Role:      role,
	}); err != nil {
		s.log.Warn("create member role notification", "error", err)
	}
	c.Status(http.StatusNoContent)
}

// handleKickRoomMember removes another member from the room. The owner may
// remove admins and members; admins may remove only regular members.
func (s *Server) handleKickRoomMember(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	caller, ok := s.requireMember(c, r.ID, user.ID)
	if !ok {
		return
	}
	if caller.Role != "owner" && caller.Role != "admin" {
		abortError(c, http.StatusForbidden, "forbidden", "只有房主或管理员可以移出成员")
		return
	}
	targetID, ok := parseMemberUserID(c)
	if !ok {
		return
	}
	if targetID == user.ID {
		abortError(c, http.StatusBadRequest, "cannot_kick_self", "不能移出自己")
		return
	}
	target, isMember, err := s.membership(ctx, r.ID, targetID)
	if err != nil {
		s.log.Error("lookup kick target", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		abortError(c, http.StatusNotFound, "member_not_found", "成员不存在")
		return
	}
	if target.Role == "owner" {
		abortError(c, http.StatusForbidden, "cannot_kick_owner", "不能移出房主")
		return
	}
	if caller.Role == "admin" && target.Role != "member" {
		abortError(c, http.StatusForbidden, "forbidden", "管理员只能移出普通成员")
		return
	}
	if err := s.queries.RemoveRoomMember(ctx, db.RemoveRoomMemberParams{
		RoomID: r.ID, UserID: targetID,
	}); err != nil {
		s.log.Error("remove kicked member", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	_, _ = s.hub.Publish(r.ID, realtime.TypeRoomMemberLeft, wsMemberLeftPayload{UserID: targetID.String()})
	if updated, err := s.queries.GetRoomByID(ctx, r.ID); err == nil {
		s.publishRoomUpdated(ctx, updated)
	}
	actorID := user.ID
	if _, err := s.createNotification(ctx, notificationInput{
		UserID:    targetID,
		Type:      "kicked",
		ActorID:   &actorID,
		ActorName: user.DisplayName,
		RoomCode:  r.Code,
		RoomName:  r.Name,
	}); err != nil {
		s.log.Warn("create kicked notification", "error", err)
	}
	// Tell the removed user's live connections, then give the frame a moment
	// to flush before forcibly disconnecting them.
	s.hub.SendToUser(r.ID, targetID, realtime.TypeRoomKicked, wsRoomKickedPayload{RoomID: r.ID.String()})
	time.AfterFunc(200*time.Millisecond, func() {
		s.hub.DisconnectUser(r.ID, targetID)
	})
	c.Status(http.StatusNoContent)
}

// handleTransferRoomOwnership transfers the room to another member. The
// previous owner becomes an admin.
func (s *Server) handleTransferRoomOwnership(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	caller, ok := s.requireMember(c, r.ID, user.ID)
	if !ok {
		return
	}
	if caller.Role != "owner" {
		abortError(c, http.StatusForbidden, "forbidden", "只有房主可以转让房间")
		return
	}
	var req api.TransferRoomRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	targetID, err := uuid.Parse(strings.TrimSpace(req.UserId))
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_user_id", "成员不存在")
		return
	}
	if targetID == user.ID {
		abortError(c, http.StatusBadRequest, "cannot_transfer_self", "不能转让给自己")
		return
	}
	target, isMember, err := s.membership(ctx, r.ID, targetID)
	if err != nil {
		s.log.Error("lookup transfer target", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		abortError(c, http.StatusNotFound, "member_not_found", "成员不存在")
		return
	}
	if target.Role == "owner" {
		abortError(c, http.StatusBadRequest, "already_owner", "对方已经是房主")
		return
	}
	if err := s.queries.UpdateMemberRole(ctx, db.UpdateMemberRoleParams{
		RoomID: r.ID, UserID: targetID, Role: "owner",
	}); err != nil {
		s.log.Error("transfer target role", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if err := s.queries.UpdateMemberRole(ctx, db.UpdateMemberRoleParams{
		RoomID: r.ID, UserID: user.ID, Role: "admin",
	}); err != nil {
		s.log.Error("transfer previous owner role", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if err := s.queries.UpdateRoomOwner(ctx, db.UpdateRoomOwnerParams{
		ID: r.ID, OwnerID: targetID,
	}); err != nil {
		s.log.Error("transfer room owner", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	s.publishMemberUpdated(ctx, r.ID, targetID, "owner")
	s.publishMemberUpdated(ctx, r.ID, user.ID, "admin")
	actorID := user.ID
	if _, err := s.createNotification(ctx, notificationInput{
		UserID:    targetID,
		Type:      "owner_transferred",
		ActorID:   &actorID,
		ActorName: user.DisplayName,
		RoomCode:  r.Code,
		RoomName:  r.Name,
	}); err != nil {
		s.log.Warn("create owner transfer notification", "error", err)
	}
	if updated, err := s.queries.GetRoomByID(ctx, r.ID); err != nil {
		s.log.Warn("reload transferred room", "error", err)
	} else {
		s.publishRoomUpdated(ctx, updated)
	}
	c.Status(http.StatusNoContent)
}
