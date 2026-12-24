package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
)

const roomInviteTTL = 7 * 24 * time.Hour

func randomInviteToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func hashInviteToken(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return hex.EncodeToString(sum[:])
}

func (s *Server) handleCreateRoomInvite(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return
	}
	token, err := randomInviteToken()
	if err != nil {
		s.log.Error("generate invite token", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	now := time.Now().UTC()
	invite, err := s.queries.CreateRoomInvite(c.Request.Context(), db.CreateRoomInviteParams{
		ID:        uuid.New(),
		RoomID:    r.ID,
		InviterID: user.ID,
		TokenHash: hashInviteToken(token),
		ExpiresAt: now.Add(roomInviteTTL),
	})
	if err != nil {
		s.log.Error("create room invite", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusCreated, api.RoomInvite{
		Id:        invite.ID.String(),
		RoomCode:  r.Code,
		Token:     token,
		ExpiresAt: invite.ExpiresAt.UTC(),
		CreatedAt: invite.CreatedAt.UTC(),
	})
}

// resolveInvite validates an invite token and its inviter membership.
// ok=false writes a 404/410 response.
func (s *Server) resolveInvite(c *gin.Context, token string) (db.GetRoomInviteByTokenHashRow, db.Room, bool) {
	ctx := c.Request.Context()
	invite, err := s.queries.GetRoomInviteByTokenHash(ctx, hashInviteToken(token))
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "invite_not_found", "邀请链接不存在")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	if err != nil {
		s.log.Error("get room invite", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	if !time.Now().Before(invite.ExpiresAt) {
		abortError(c, http.StatusGone, "invite_expired", "邀请链接已过期")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	if _, stillMember, err := s.membership(ctx, invite.RoomID, invite.InviterID); err != nil {
		s.log.Error("check inviter membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	} else if !stillMember {
		abortError(c, http.StatusGone, "invite_invalid", "邀请链接已失效")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	r, err := s.queries.GetRoomByID(ctx, invite.RoomID)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "invite_not_found", "邀请链接不存在")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	if err != nil {
		s.log.Error("get invited room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.GetRoomInviteByTokenHashRow{}, db.Room{}, false
	}
	return invite, r, true
}

func (s *Server) handleOpenRoomInvite(c *gin.Context) {
	user, _ := currentUser(c)
	token := strings.TrimSpace(c.Param("token"))
	if token == "" {
		abortError(c, http.StatusNotFound, "invite_not_found", "邀请链接不存在")
		return
	}
	invite, r, ok := s.resolveInvite(c, token)
	if !ok {
		return
	}
	_, alreadyMember, err := s.membership(c.Request.Context(), r.ID, user.ID)
	if err != nil {
		s.log.Error("check invite recipient membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !alreadyMember && invite.InviterID != user.ID {
		inviteID := invite.ID
		actorID := invite.InviterID
		_, _ = s.createInviteReceivedNotification(c.Request.Context(), notificationInput{
			UserID:    user.ID,
			ActorID:   &actorID,
			ActorName: invite.InviterName,
			RoomCode:  r.Code,
			RoomName:  r.Name,
			InviteID:  &inviteID,
		})
	}
	c.JSON(http.StatusOK, api.RoomInviteInfo{
		RoomCode:         r.Code,
		RoomName:         r.Name,
		Visibility:       api.RoomVisibility(r.Visibility),
		InviterName:      invite.InviterName,
		InviterUsername:  invite.InviterUsername,
		InviterAvatarUrl: invite.InviterAvatarUrl,
		ExpiresAt:        invite.ExpiresAt.UTC(),
		// A valid invite link itself authorizes joining; private rooms do not
		// prompt for an additional password when entering through an invite.
		RequiresPassword: false,
		AlreadyMember:    alreadyMember,
	})
}
