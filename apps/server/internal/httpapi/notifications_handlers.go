package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
)

type notificationInput struct {
	UserID    uuid.UUID
	Type      string
	ActorID   *uuid.UUID
	ActorName string
	RoomCode  string
	RoomName  string
	InviteID  *uuid.UUID
	Role      string
}

func notificationToAPI(n db.Notification, roomActive bool) api.Notification {
	var inviteID *string
	if n.InviteID != nil {
		v := n.InviteID.String()
		inviteID = &v
	}
	var readAt *time.Time
	if n.ReadAt.Valid {
		t := n.ReadAt.Time.UTC()
		readAt = &t
	}
	actorName := n.ActorName
	if actorName == "" {
		actorName = "系统"
	}
	return api.Notification{
		Id:        n.ID.String(),
		Type:      api.NotificationType(n.Type),
		ActorName: actorName,
		RoomCode:  n.RoomCode,
		RoomName:  n.RoomName,
		InviteId:  inviteID,
		Role: func() *string {
			if n.Role == "" {
				return nil
			}
			return ptrString(n.Role)
		}(),
		Read:       n.ReadAt.Valid,
		RoomActive: roomActive,
		CreatedAt:  n.CreatedAt.UTC(),
		ReadAt:     readAt,
	}
}

func (s *Server) pushNotification(ctx context.Context, n db.Notification, roomActive bool) {
	payload := map[string]any{"notification": notificationToAPI(n, roomActive)}
	s.hub.SendToUserEverywhere(n.UserID, realtime.TypeNotification, payload)
}

func (s *Server) finishNotification(ctx context.Context, n db.Notification, roomActive bool) {
	if err := s.queries.PruneNotifications(ctx, n.UserID); err != nil {
		s.log.Warn("prune notifications", "error", err)
	}
	s.pushNotification(ctx, n, roomActive)
}

func (s *Server) createNotification(ctx context.Context, in notificationInput) (*db.Notification, error) {
	if in.UserID == uuid.Nil || in.Type == "" {
		return nil, errors.New("invalid notification")
	}
	n, err := s.queries.CreateNotification(ctx, db.CreateNotificationParams{
		ID:        uuid.New(),
		UserID:    in.UserID,
		Type:      in.Type,
		ActorID:   in.ActorID,
		ActorName: in.ActorName,
		RoomCode:  in.RoomCode,
		RoomName:  in.RoomName,
		InviteID:  in.InviteID,
		Role:      in.Role,
	})
	if err != nil {
		return nil, err
	}
	s.finishNotification(ctx, n, true)
	return &n, nil
}

// createInviteReceivedNotification dedupes on (user_id, invite_id).
func (s *Server) createInviteReceivedNotification(ctx context.Context, in notificationInput) (*db.Notification, error) {
	n, err := s.queries.CreateInviteNotification(ctx, db.CreateInviteNotificationParams{
		ID:        uuid.New(),
		UserID:    in.UserID,
		ActorID:   in.ActorID,
		ActorName: in.ActorName,
		RoomCode:  in.RoomCode,
		RoomName:  in.RoomName,
		InviteID:  in.InviteID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s.finishNotification(ctx, n, true)
	return &n, nil
}

func (s *Server) handleListNotifications(c *gin.Context) {
	user, _ := currentUser(c)
	ctx := c.Request.Context()
	rows, err := s.queries.ListNotifications(ctx, user.ID)
	if err != nil {
		s.log.Error("list notifications", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	unread, err := s.queries.CountUnreadNotifications(ctx, user.ID)
	if err != nil {
		s.log.Error("count unread notifications", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.Notification, 0, len(rows))
	for _, row := range rows {
		items = append(items, notificationToAPI(db.Notification{
			ID: row.ID, UserID: row.UserID, Type: row.Type, ActorID: row.ActorID,
			ActorName: row.ActorName, RoomCode: row.RoomCode, RoomName: row.RoomName,
			InviteID: row.InviteID, Role: row.Role, ReadAt: row.ReadAt, CreatedAt: row.CreatedAt,
		}, row.RoomActive))
	}
	c.JSON(http.StatusOK, api.NotificationListResponse{Items: items, UnreadCount: int(unread)})
}

func (s *Server) handleMarkNotificationRead(c *gin.Context) {
	user, _ := currentUser(c)
	id, err := uuid.Parse(c.Param("notificationId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "notification_not_found", "通知不存在")
		return
	}
	updated, err := s.queries.MarkNotificationRead(c.Request.Context(), db.MarkNotificationReadParams{
		ID:     id,
		UserID: user.ID,
	})
	if err != nil {
		s.log.Error("mark notification read", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if updated == 0 {
		abortError(c, http.StatusNotFound, "notification_not_found", "通知不存在")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleMarkAllNotificationsRead(c *gin.Context) {
	user, _ := currentUser(c)
	if _, err := s.queries.MarkAllNotificationsRead(c.Request.Context(), user.ID); err != nil {
		s.log.Error("mark all notifications read", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleClearReadNotifications(c *gin.Context) {
	user, _ := currentUser(c)
	if _, err := s.queries.DeleteReadNotifications(c.Request.Context(), user.ID); err != nil {
		s.log.Error("clear read notifications", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) markInviteNotificationsRead(ctx context.Context, userID, inviteID uuid.UUID) {
	if err := s.queries.MarkInviteNotificationsRead(ctx, db.MarkInviteNotificationsReadParams{
		UserID:   userID,
		InviteID: &inviteID,
	}); err != nil {
		s.log.Warn("mark invite notification read", "error", err)
	}
}

// notifyRoomDissolved notifies every current room member except excludedID.
func (s *Server) notifyRoomDissolved(ctx context.Context, roomID uuid.UUID, roomCode, roomName string, excludedID uuid.UUID, actorName string) {
	members, err := s.queries.ListRoomMembers(ctx, roomID)
	if err != nil {
		s.log.Warn("list members for room dissolved notification", "error", err)
		return
	}
	for _, m := range members {
		if m.UserID == excludedID {
			continue
		}
		aid := excludedID
		_, err := s.createNotification(ctx, notificationInput{
			UserID:    m.UserID,
			Type:      "room_dissolved",
			ActorID:   &aid,
			ActorName: actorName,
			RoomCode:  roomCode,
			RoomName:  roomName,
		})
		if err != nil {
			s.log.Warn("create room dissolved notification", "error", err)
		}
	}
}
