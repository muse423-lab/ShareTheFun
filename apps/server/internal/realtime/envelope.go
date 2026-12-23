// Package realtime implements the room WebSocket hub: per-room sequence
// numbers, a bounded event replay buffer, presence tracking and fan-out.
package realtime

import "encoding/json"

const ProtocolVersion = 1

// Client → server intent types.
const (
	TypeChatSend       = "chat.send"
	TypeChatReact      = "chat.react"
	TypeChatRecall     = "chat.recall"
	TypeClockPing      = "clock.ping"
	TypeResume         = "resume"
	TypeActivityAction = "activity.action"
	TypeRTCSignal      = "rtc.signal"
)

// Server → client event types.
const (
	TypeRoomSnapshot      = "room.snapshot"
	TypeResumeEvents      = "resume.events"
	TypePresenceJoined    = "presence.joined"
	TypePresenceLeft      = "presence.left"
	TypeRoomMemberJoined  = "room.member.joined"
	TypeRoomMemberLeft    = "room.member.left"
	TypeRoomMemberUpdated = "room.member.updated"
	TypeRoomKicked        = "room.kicked"
	TypeRoomUpdated       = "room.updated"
	TypeRoomDeleted       = "room.deleted"
	TypeChatNew           = "chat.new"
	TypeChatReaction      = "chat.reaction"
	TypeChatRecalled      = "chat.recalled"
	TypeActivityState     = "activity.state"
	TypeActivityPrivate   = "activity.private"
	TypeRTCSignalEvent    = "rtc.signal"
	TypeAck               = "ack"
	TypeClockPong         = "clock.pong"
	TypeNotification      = "notification.new"
	TypeError             = "error"
)

// Envelope is the wire format for every WebSocket frame.
type Envelope struct {
	V       int             `json:"v"`
	Type    string          `json:"type"`
	Seq     int64           `json:"seq,omitempty"`
	AckID   string          `json:"ackId,omitempty"`
	RoomID  string          `json:"roomId,omitempty"`
	TS      int64           `json:"ts"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// Event is a sequenced, replayable room event stored in the hub buffer.
type Event struct {
	Seq     int64           `json:"seq"`
	Type    string          `json:"type"`
	RoomID  string          `json:"roomId"`
	TS      int64           `json:"ts"`
	Payload json.RawMessage `json:"payload"`
}

type ResumeEventsPayload struct {
	Events []Event `json:"events"`
	Seq    int64   `json:"seq"`
}

type PresencePayload struct {
	UserID string `json:"userId"`
}

type AckPayload struct {
	Ok       bool   `json:"ok"`
	ClientID string `json:"clientId,omitempty"`
	Code     string `json:"code,omitempty"`
	Message  string `json:"message,omitempty"`
}

type ErrorPayload struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// FileMeta is the client-supplied metadata of a P2P-transferred attachment.
// The bytes never touch the server; only this metadata is stored in the message.
type FileMeta struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	Mime       string `json:"mime"`
	SHA256     string `json:"sha256"`
	DurationMs int64  `json:"durationMs,omitempty"`
}

type ChatSendPayload struct {
	ClientID string    `json:"clientId"`
	Kind     string    `json:"kind"`
	Text     string    `json:"text"`
	File     *FileMeta `json:"file,omitempty"`
}

type ChatReactPayload struct {
	MessageID int64  `json:"messageId"`
	Emoji     string `json:"emoji"`
}

type ChatRecallPayload struct {
	MessageID int64 `json:"messageId"`
}

type ResumePayload struct {
	AfterSeq int64 `json:"afterSeq"`
}

type ActivityActionPayload struct {
	Channel  string          `json:"channel"`
	Action   string          `json:"action"`
	Data     json.RawMessage `json:"data,omitempty"`
	ClientID string          `json:"clientId,omitempty"`
}

type ClockPingPayload struct {
	T0 int64 `json:"t0"`
}

type ClockPongPayload struct {
	T0         int64 `json:"t0"`
	T1         int64 `json:"t1"`
	T2         int64 `json:"t2"`
	ServerTime int64 `json:"serverTime"`
}

func newEnvelope(eventType string, payload any) (Envelope, error) {
	env := Envelope{V: ProtocolVersion, Type: eventType}
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return Envelope{}, err
		}
		env.Payload = raw
	}
	return env, nil
}
