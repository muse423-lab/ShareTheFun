package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
)

const (
	maxEmojiBytes  = 64
	maxFileBytes   = 512 << 20
	recallWindow   = 2 * time.Minute
	maxFileNameLen = 200
)

var (
	fileIDRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	sha256Re  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	fileKinds = map[string]bool{"image": true, "file": true, "voice": true}
)

type chatFieldError struct {
	Code    string
	Message string
}

type wsChatReactionPayload struct {
	MessageID int64                 `json:"messageId"`
	Reactions []api.MessageReaction `json:"reactions"`
}

type wsChatRecalledPayload struct {
	MessageID int64 `json:"messageId"`
}

// validateFileMeta checks client-supplied attachment metadata for the given
// message kind. The server never receives the file bytes themselves.
func validateFileMeta(kind string, f *realtime.FileMeta) *chatFieldError {
	if f == nil {
		return &chatFieldError{Code: "missing_file", Message: "缺少文件信息"}
	}
	if !fileIDRe.MatchString(f.ID) {
		return &chatFieldError{Code: "invalid_file_id", Message: "文件标识不正确"}
	}
	if n := utf8.RuneCountInString(strings.TrimSpace(f.Name)); n < 1 || n > maxFileNameLen {
		return &chatFieldError{Code: "invalid_file_name", Message: "文件名需为 1–200 个字符"}
	}
	if f.Size < 1 || f.Size > maxFileBytes {
		return &chatFieldError{Code: "invalid_file_size", Message: "文件大小超出限制"}
	}
	mime := strings.ToLower(strings.TrimSpace(f.Mime))
	if mime == "" || len(mime) > 100 || strings.ContainsAny(mime, "\r\n") {
		return &chatFieldError{Code: "invalid_file_mime", Message: "文件类型不正确"}
	}
	if !sha256Re.MatchString(f.SHA256) {
		return &chatFieldError{Code: "invalid_file_hash", Message: "文件校验值不正确"}
	}
	switch kind {
	case "image":
		if !strings.HasPrefix(mime, "image/") {
			return &chatFieldError{Code: "invalid_file_mime", Message: "图片消息需要图片文件"}
		}
	case "voice":
		if !strings.HasPrefix(mime, "audio/") {
			return &chatFieldError{Code: "invalid_file_mime", Message: "语音消息需要音频文件"}
		}
		if f.DurationMs < 0 || f.DurationMs > 10*60*1000 {
			return &chatFieldError{Code: "invalid_duration", Message: "语音时长不正确"}
		}
	}
	return nil
}

func validateEmoji(raw string) (string, *chatFieldError) {
	emoji := strings.TrimSpace(raw)
	if emoji == "" || len(emoji) > maxEmojiBytes || utf8.RuneCountInString(emoji) > 16 {
		return "", &chatFieldError{Code: "invalid_emoji", Message: "表情不正确"}
	}
	if strings.ContainsAny(emoji, "\r\n\t") {
		return "", &chatFieldError{Code: "invalid_emoji", Message: "表情不正确"}
	}
	return emoji, nil
}

func (s *Server) loadReactionsForMessage(ctx context.Context, msgID int64) ([]api.MessageReaction, error) {
	rows, err := s.queries.ListReactionsForMessages(ctx, []int64{msgID})
	if err != nil {
		return nil, err
	}
	grouped := groupReactions(rows)
	if list, ok := grouped[msgID]; ok {
		return list, nil
	}
	return []api.MessageReaction{}, nil
}

// handleChatReact toggles the actor's emoji reaction on a room message.
func (s *Server) handleChatReact(ctx context.Context, client *realtime.Client, env realtime.Envelope, r db.Room, user authedUser) {
	ackFail := func(code, message string) {
		client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: false, Code: code, Message: message})
	}

	var p realtime.ChatReactPayload
	if err := json.Unmarshal(env.Payload, &p); err != nil || p.MessageID <= 0 {
		ackFail("invalid_payload", "参数格式不正确")
		return
	}
	emoji, fe := validateEmoji(p.Emoji)
	if fe != nil {
		ackFail(fe.Code, fe.Message)
		return
	}

	msg, err := s.queries.GetMessageBasic(ctx, p.MessageID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (msg.RoomID != r.ID || msg.DeletedAt.Valid)) {
		ackFail("message_not_found", "消息不存在或已撤回")
		return
	}
	if err != nil {
		s.log.Error("get message for reaction", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}

	removed, err := s.queries.DeleteMessageReaction(ctx, db.DeleteMessageReactionParams{
		MessageID: p.MessageID, UserID: user.ID, Emoji: emoji,
	})
	if err != nil {
		s.log.Error("delete message reaction", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	if removed == 0 {
		if err := s.queries.AddMessageReaction(ctx, db.AddMessageReactionParams{
			MessageID: p.MessageID, UserID: user.ID, Emoji: emoji,
		}); err != nil {
			s.log.Error("add message reaction", "error", err)
			ackFail("internal_error", "操作失败，请重试")
			return
		}
	}

	reactions, err := s.loadReactionsForMessage(ctx, p.MessageID)
	if err != nil {
		s.log.Error("list message reactions", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	if _, err := s.hub.Publish(r.ID, realtime.TypeChatReaction, wsChatReactionPayload{
		MessageID: p.MessageID, Reactions: reactions,
	}); err != nil {
		s.log.Error("publish chat.reaction", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: true})
}

// handleChatRecall withdraws the actor's own message within the 2-minute window.
func (s *Server) handleChatRecall(ctx context.Context, client *realtime.Client, env realtime.Envelope, r db.Room, user authedUser) {
	ackFail := func(code, message string) {
		client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: false, Code: code, Message: message})
	}

	var p realtime.ChatRecallPayload
	if err := json.Unmarshal(env.Payload, &p); err != nil || p.MessageID <= 0 {
		ackFail("invalid_payload", "参数格式不正确")
		return
	}
	msg, err := s.queries.GetMessageBasic(ctx, p.MessageID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && msg.RoomID != r.ID) {
		ackFail("message_not_found", "消息不存在")
		return
	}
	if err != nil {
		s.log.Error("get message for recall", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	if msg.DeletedAt.Valid {
		ackFail("already_recalled", "消息已经撤回")
		return
	}
	if msg.UserID == nil || *msg.UserID != user.ID {
		ackFail("forbidden", "只能撤回自己的消息")
		return
	}
	if time.Since(msg.CreatedAt) > recallWindow {
		ackFail("recall_expired", "超过 2 分钟的消息不能撤回")
		return
	}

	uid := user.ID
	updated, err := s.queries.RecallMessage(ctx, db.RecallMessageParams{
		ID: p.MessageID, RoomID: r.ID, UserID: &uid,
	})
	if err != nil {
		s.log.Error("recall message", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	if updated == 0 {
		ackFail("recall_expired", "超过 2 分钟的消息不能撤回")
		return
	}

	if _, err := s.hub.Publish(r.ID, realtime.TypeChatRecalled, wsChatRecalledPayload{MessageID: p.MessageID}); err != nil {
		s.log.Error("publish chat.recalled", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: true})
}
