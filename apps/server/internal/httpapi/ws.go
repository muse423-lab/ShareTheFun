package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
	"sharethefun/server/internal/room"
)

const (
	maxChatRunes     = 2000
	wsWriteTimeout   = 10 * time.Second
	wsPingInterval   = 30 * time.Second
	wsReadLimitBytes = 32 * 1024
)

type wsSnapshotPayload struct {
	Seq           int64                    `json:"seq"`
	RoomID        string                   `json:"roomId"`
	ServerTime    int64                    `json:"serverTime"`
	OnlineUserIDs []string                 `json:"onlineUserIds"`
	Room          api.Room                 `json:"room"`
	Members       []api.RoomMember         `json:"members"`
	Stage         activity.ChannelEnvelope `json:"stage"`
	Audio         activity.ChannelEnvelope `json:"audio"`
}

type wsChatNewPayload struct {
	Message api.Message `json:"message"`
}

type wsMemberPayload struct {
	Member api.RoomMember `json:"member"`
}

type wsMemberLeftPayload struct {
	UserID string `json:"userId"`
}

type wsMemberUpdatedPayload struct {
	UserID string `json:"userId"`
	Role   string `json:"role"`
}

type wsRoomKickedPayload struct {
	RoomID string `json:"roomId"`
}

type wsRoomUpdatedPayload struct {
	Room api.Room `json:"room"`
}

type wsRoomDeletedPayload struct {
	RoomID string `json:"roomId"`
}

func (s *Server) handleWS(c *gin.Context) {
	user, ok := currentUser(c)
	if !ok {
		abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return
	}

	code := room.NormalizeCode(c.Query("room"))
	if !room.ValidateCode(code) {
		abortError(c, http.StatusBadRequest, "invalid_room_code", "房间码不正确")
		return
	}

	var afterSeq int64
	hasAfter := false
	if raw := strings.TrimSpace(c.Query("afterSeq")); raw != "" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil && v >= 0 {
			afterSeq = v
			hasAfter = true
		}
	}

	ctx := c.Request.Context()
	r, err := s.queries.GetRoomByCode(ctx, code)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "room_not_found", "房间不存在")
		return
	}
	if err != nil {
		s.log.Error("ws lookup room", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if _, isMember, err := s.membership(ctx, r.ID, user.ID); err != nil {
		s.log.Error("ws check membership", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	} else if !isMember {
		abortError(c, http.StatusForbidden, "not_member", "加入房间后才能连接实时通道")
		return
	}

	originPatterns := s.wsOriginPatterns()
	// Accept same-host origins too (e.g. accessing the web app via a LAN IP,
	// 0.0.0.0 or a production reverse-proxy host without listing every name).
	if host := c.Request.Host; host != "" && !strings.ContainsAny(host, "*?[\\") {
		originPatterns = append(originPatterns, host)
	}
	conn, err := websocket.Accept(c.Writer, c.Request, &websocket.AcceptOptions{
		OriginPatterns: originPatterns,
	})
	if err != nil {
		s.log.Warn("ws accept failed", "error", err)
		return
	}
	conn.SetReadLimit(wsReadLimitBytes)

	client, firstConnection := s.hub.Join(r.ID, user.ID)
	defer func() {
		lastConnection := s.hub.Leave(client)
		conn.CloseNow()
		if lastConnection {
			_, _ = s.hub.Publish(r.ID, realtime.TypePresenceLeft, realtime.PresencePayload{UserID: user.ID.String()})
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			s.activity.HandleUserOffline(cleanupCtx, r.ID, user.ID.String())
			cancel()
		}
	}()

	if firstConnection {
		_, _ = s.hub.Publish(r.ID, realtime.TypePresenceJoined, realtime.PresencePayload{UserID: user.ID.String()})
	}

	// Send the initial state frame directly before the writer goroutine starts
	// so it is guaranteed to precede any queued live events.
	if hasAfter {
		if events, ok := s.hub.EventsAfter(r.ID, afterSeq); ok {
			_ = writeEnvelopeDirect(ctx, conn, realtime.Envelope{
				Type: realtime.TypeResumeEvents,
				Payload: mustJSON(realtime.ResumeEventsPayload{
					Events: events,
					Seq:    s.hub.CurrentSeq(r.ID),
				}),
			})
			s.activity.SendPrivateFor(ctx, r.ID, user.ID.String())
			s.readLoopWithPump(ctx, conn, client, r, user, s.makeIntentHandler(r, user))
			return
		}
	}

	detail, err := s.buildRoomDetail(ctx, r, &user.ID)
	if err != nil {
		s.log.Error("ws build snapshot", "error", err)
		_ = conn.Close(websocket.StatusInternalError, "snapshot failed")
		return
	}
	stageEnv, audioEnv := s.activity.Snapshot(ctx, r.ID)
	snap := wsSnapshotPayload{
		Seq:           s.hub.CurrentSeq(r.ID),
		RoomID:        r.ID.String(),
		ServerTime:    time.Now().UnixMilli(),
		OnlineUserIDs: s.hub.OnlineUserIDs(r.ID),
		Room:          detail.Room,
		Members:       detail.Members,
		Stage:         stageEnv,
		Audio:         audioEnv,
	}
	if err := writeEnvelopeDirect(ctx, conn, realtime.Envelope{
		Type:    realtime.TypeRoomSnapshot,
		RoomID:  r.ID.String(),
		Payload: mustJSON(snap),
	}); err != nil {
		s.log.Debug("ws initial snapshot write failed", "error", err)
		return
	}
	s.activity.SendPrivateFor(ctx, r.ID, user.ID.String())

	s.readLoopWithPump(ctx, conn, client, r, user, s.makeIntentHandler(r, user))
}

func (s *Server) wsOriginPatterns() []string {
	patterns := make([]string, 0, 2)
	if u, err := url.Parse(s.cfg.WebOrigin); err == nil && u.Host != "" {
		patterns = append(patterns, u.Host)
	}
	if !s.cfg.IsProduction() {
		// Development supports localhost, 127.0.0.1, 0.0.0.0 and LAN/network
		// access from phones/other devices on the same network.
		patterns = append(patterns, "localhost:*", "127.0.0.1:*", "0.0.0.0:*", "*:*")
	} else {
		patterns = append(patterns, "0.0.0.0:*")
	}
	return patterns
}

type intentHandler func(ctx context.Context, client *realtime.Client, env realtime.Envelope)

func (s *Server) readLoopWithPump(
	ctx context.Context,
	conn *websocket.Conn,
	client *realtime.Client,
	_ db.Room,
	_ authedUser,
	handle intentHandler,
) {
	pumpCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		s.writePump(pumpCtx, conn, client)
		cancel()
	}()

	for {
		typ, data, err := conn.Read(pumpCtx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			continue
		}
		var env realtime.Envelope
		if err := json.Unmarshal(data, &env); err != nil {
			client.SendJSON(realtime.TypeError, "", realtime.ErrorPayload{
				Code: "invalid_json", Message: "消息格式不正确",
			})
			continue
		}
		handle(pumpCtx, client, env)
	}
}

func (s *Server) writePump(ctx context.Context, conn *websocket.Conn, client *realtime.Client) {
	ticker := time.NewTicker(wsPingInterval)
	defer ticker.Stop()
	defer conn.CloseNow()

	closeGracefully := func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = conn.Close(websocket.StatusNormalClosure, "bye")
		_ = closeCtx
	}

	for {
		select {
		case <-ctx.Done():
			closeGracefully()
			return
		case <-client.Done():
			closeGracefully()
			return
		case frame := <-client.Messages():
			wctx, cancel := context.WithTimeout(ctx, wsWriteTimeout)
			err := conn.Write(wctx, websocket.MessageText, frame)
			cancel()
			if err != nil {
				return
			}
		case <-ticker.C:
			pctx, cancel := context.WithTimeout(ctx, wsWriteTimeout)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func (s *Server) makeIntentHandler(r db.Room, user authedUser) intentHandler {
	return func(ctx context.Context, client *realtime.Client, env realtime.Envelope) {
		switch env.Type {
		case realtime.TypeChatSend:
			s.handleChatSend(ctx, client, env, r, user)
		case realtime.TypeChatReact:
			s.handleChatReact(ctx, client, env, r, user)
		case realtime.TypeChatRecall:
			s.handleChatRecall(ctx, client, env, r, user)
		case realtime.TypeActivityAction:
			s.handleActivityAction(ctx, client, env, r, user)
		case realtime.TypeRTCSignal:
			s.handleRTCSignal(r, env, user)
		case realtime.TypeClockPing:
			var p realtime.ClockPingPayload
			if err := json.Unmarshal(env.Payload, &p); err != nil {
				return
			}
			now := time.Now().UnixMilli()
			client.SendJSON(realtime.TypeClockPong, env.AckID, realtime.ClockPongPayload{
				T0: p.T0, T1: now, T2: time.Now().UnixMilli(), ServerTime: now,
			})
		case realtime.TypeResume:
			var p realtime.ResumePayload
			if err := json.Unmarshal(env.Payload, &p); err != nil {
				client.SendJSON(realtime.TypeError, env.AckID, realtime.ErrorPayload{
					Code: "invalid_payload", Message: "resume 参数不正确",
				})
				return
			}
			events, ok := s.hub.EventsAfter(r.ID, p.AfterSeq)
			if !ok {
				client.SendJSON(realtime.TypeError, env.AckID, realtime.ErrorPayload{
					Code: "resume_unavailable", Message: "事件缺口过大，已刷新房间状态",
				})
				return
			}
			client.SendJSON(realtime.TypeResumeEvents, env.AckID, realtime.ResumeEventsPayload{
				Events: events, Seq: s.hub.CurrentSeq(r.ID),
			})
		default:
			client.SendJSON(realtime.TypeError, env.AckID, realtime.ErrorPayload{
				Code: "unknown_type", Message: "未知的消息类型",
			})
		}
	}
}

func (s *Server) handleChatSend(ctx context.Context, client *realtime.Client, env realtime.Envelope, r db.Room, user authedUser) {
	ackFail := func(code, message string) {
		client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: false, Code: code, Message: message})
	}

	var p realtime.ChatSendPayload
	if err := json.Unmarshal(env.Payload, &p); err != nil {
		ackFail("invalid_payload", "消息格式不正确")
		return
	}
	kind := p.Kind
	if kind == "" {
		kind = "text"
	}

	var content map[string]any
	switch {
	case kind == "text":
		if strings.TrimSpace(p.Text) == "" {
			ackFail("empty_message", "消息不能为空")
			return
		}
		if utf8.RuneCountInString(p.Text) > maxChatRunes {
			ackFail("message_too_long", "消息太长了，最多 2000 个字符")
			return
		}
		content = map[string]any{"text": p.Text}
	case fileKinds[kind]:
		if fe := validateFileMeta(kind, p.File); fe != nil {
			ackFail(fe.Code, fe.Message)
			return
		}
		file := map[string]any{
			"id":     p.File.ID,
			"name":   strings.TrimSpace(p.File.Name),
			"size":   p.File.Size,
			"mime":   strings.ToLower(strings.TrimSpace(p.File.Mime)),
			"sha256": p.File.SHA256,
		}
		if p.File.DurationMs > 0 {
			file["durationMs"] = p.File.DurationMs
		}
		content = map[string]any{"file": file}
	default:
		ackFail("unsupported_kind", "暂不支持这种消息类型")
		return
	}

	contentBytes, err := json.Marshal(content)
	if err != nil {
		ackFail("internal_error", "发送失败，请重试")
		return
	}
	uid := user.ID
	msg, err := s.queries.CreateMessage(ctx, db.CreateMessageParams{
		RoomID:  r.ID,
		UserID:  &uid,
		Kind:    kind,
		Content: contentBytes,
	})
	if err != nil {
		s.log.Error("create message", "error", err)
		ackFail("internal_error", "发送失败，请重试")
		return
	}
	_ = s.queries.TouchRoomActivity(ctx, r.ID)

	username := user.Username
	displayName := user.DisplayName
	avatarURL := user.AvatarURL
	// Pick up profile changes (display name / avatar) without requiring a reconnect.
	if fresh, err := s.queries.GetUserByID(ctx, user.ID); err == nil {
		displayName = fresh.DisplayName
		avatarURL = fresh.AvatarUrl
	}
	apiMsg := toAPIMessage(msg, &username, &displayName, avatarURL, []api.MessageReaction{})

	if _, err := s.hub.Publish(r.ID, realtime.TypeChatNew, wsChatNewPayload{Message: apiMsg}); err != nil {
		s.log.Error("publish chat.new", "error", err)
		ackFail("internal_error", "发送失败，请重试")
		return
	}
	client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: true, ClientID: p.ClientID})
}

func (s *Server) handleActivityAction(ctx context.Context, client *realtime.Client, env realtime.Envelope, r db.Room, user authedUser) {
	ackFail := func(code, message string) {
		client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: false, Code: code, Message: message})
	}

	var p realtime.ActivityActionPayload
	if err := json.Unmarshal(env.Payload, &p); err != nil {
		ackFail("invalid_payload", "参数格式不正确")
		return
	}

	member, ok, err := s.membership(ctx, r.ID, user.ID)
	if err != nil {
		s.log.Error("activity membership check", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	if !ok {
		ackFail("not_member", "你已不在这个房间")
		return
	}
	isController := member.Role == "owner" || member.Role == "admin" || member.IsController
	actor := activity.Actor{ID: user.ID.String(), DisplayName: user.DisplayName}

	if p.Action == "media.ready" {
		if err := s.activity.MarkReady(ctx, r.ID, actor, p.Channel); err != nil {
			if ue, ok := activity.AsUserError(err); ok {
				ackFail(ue.Code, ue.Message)
				return
			}
			s.log.Error("activity mark ready", "error", err)
			ackFail("internal_error", "操作失败，请重试")
			return
		}
		client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: true, ClientID: p.ClientID})
		return
	}

	if _, err := s.activity.Apply(ctx, r.ID, actor, p.Channel, p.Action, p.Data, isController); err != nil {
		if ue, ok := activity.AsUserError(err); ok {
			ackFail(ue.Code, ue.Message)
			return
		}
		s.log.Error("activity apply", "error", err)
		ackFail("internal_error", "操作失败，请重试")
		return
	}
	client.SendJSON(realtime.TypeAck, env.AckID, realtime.AckPayload{Ok: true, ClientID: p.ClientID})
}

type wsRTCSignalPayload struct {
	ToUserID string          `json:"toUserId"`
	Signal   json.RawMessage `json:"signal"`
}

type wsRTCSignalRelay struct {
	FromUserID string          `json:"fromUserId"`
	Signal     json.RawMessage `json:"signal"`
}

// handleRTCSignal relays a WebRTC offer/answer/candidate to one target user.
func (s *Server) handleRTCSignal(r db.Room, env realtime.Envelope, user authedUser) {
	var p wsRTCSignalPayload
	if err := json.Unmarshal(env.Payload, &p); err != nil {
		return
	}
	target, err := uuid.Parse(p.ToUserID)
	if err != nil || target == user.ID {
		return
	}
	signal := p.Signal
	if len(signal) == 0 {
		signal = json.RawMessage("null")
	}
	s.hub.SendToUser(r.ID, target, realtime.TypeRTCSignalEvent, wsRTCSignalRelay{
		FromUserID: user.ID.String(),
		Signal:     signal,
	})
}

func writeEnvelopeDirect(ctx context.Context, conn *websocket.Conn, env realtime.Envelope) error {
	env.V = realtime.ProtocolVersion
	if env.TS == 0 {
		env.TS = time.Now().UnixMilli()
	}
	b, err := json.Marshal(env)
	if err != nil {
		return err
	}
	wctx, cancel := context.WithTimeout(ctx, wsWriteTimeout)
	defer cancel()
	return conn.Write(wctx, websocket.MessageText, b)
}

func mustJSON(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage("{}")
	}
	return b
}

var _ = uuid.Nil
