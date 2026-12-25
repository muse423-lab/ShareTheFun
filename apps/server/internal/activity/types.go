// Package activity implements the room activity protocol: a compiled-in
// plugin registry plus server-authoritative state machines for the built-in
// "watch" (stage) and "listen" (background audio) activities.
package activity

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

// Playback status values.
const (
	StatusIdle    = "idle"
	StatusPlaying = "playing"
	StatusPaused  = "paused"
)

// Channel names.
const (
	ChannelStage = "stage"
	ChannelAudio = "audio"
)

// Activity kinds.
const (
	KindWatch    = "watch"
	KindListen   = "listen"
	KindScreen   = "screen"
	KindGomoku   = "gomoku"
	KindDraw     = "draw"
	KindXiangqi  = "xiangqi"
	KindWeiqi    = "weiqi"
	KindDoudizhu = "doudizhu"
)

// normalizeMediaSource validates optional media source metadata for watch
// and listen items. Empty/"url" is normalized to "", while bilibili requires a
// valid BV id and positive cid.
func normalizeMediaSource(source, bvid string, cid int64) (string, string, int64, error) {
	source = strings.TrimSpace(source)
	bvid = strings.TrimSpace(bvid)
	switch source {
	case "", "url":
		return "", "", 0, nil
	case "bilibili":
		if len(bvid) != 12 || !strings.HasPrefix(bvid, "BV") || cid <= 0 || !validBVChars(bvid) {
			return "", "", 0, userErr("invalid_bilibili", "B 站视频信息不正确")
		}
		return "bilibili", bvid, cid, nil
	default:
		return "", "", 0, userErr("invalid_source", "不支持的媒体来源")
	}
}

func normalizeStorageType(raw string) (string, error) {
	switch strings.TrimSpace(raw) {
	case "":
		return "", nil
	case "emby":
		return "emby", nil
	case "jellyfin":
		return "jellyfin", nil
	default:
		return "", userErr("invalid_storage_type", "不支持的媒体服务器类型")
	}
}

func validBVChars(s string) bool {
	for i, r := range s {
		if i < 2 {
			continue
		}
		if !((r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z')) {
			return false
		}
	}
	return true
}

// normalizeTrackSource validates optional media source metadata for listen
// tracks (supports url, bilibili, netease and qq).
func normalizeTrackSource(source, bvid, qqMid string, cid, neteaseID int64) (string, string, string, int64, int64, error) {
	source = strings.TrimSpace(source)
	bvid = strings.TrimSpace(bvid)
	qqMid = strings.TrimSpace(qqMid)
	switch source {
	case "", "url":
		return "", "", "", 0, 0, nil
	case "bilibili":
		src, bv, bcid, err := normalizeMediaSource(source, bvid, cid)
		if err != nil {
			return "", "", "", 0, 0, err
		}
		return src, bv, "", bcid, 0, nil
	case "netease":
		if neteaseID <= 0 {
			return "", "", "", 0, 0, userErr("invalid_netease", "网易云歌曲信息不正确")
		}
		return "netease", "", "", 0, neteaseID, nil
	case "qq":
		if len(qqMid) < 8 || len(qqMid) > 24 {
			return "", "", "", 0, 0, userErr("invalid_qqmusic", "QQ 音乐歌曲信息不正确")
		}
		for _, r := range qqMid {
			if !((r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z')) {
				return "", "", "", 0, 0, userErr("invalid_qqmusic", "QQ 音乐歌曲信息不正确")
			}
		}
		return "qq", "", qqMid, 0, 0, nil
	default:
		return "", "", "", 0, 0, userErr("invalid_source", "不支持的媒体来源")
	}
}

// UserError is a client-safe error carrying a stable code and a zh-CN message.
type UserError struct {
	Code    string
	Message string
}

func (e *UserError) Error() string { return e.Message }

func userErr(code, message string) error { return &UserError{Code: code, Message: message} }

// AsUserError reports whether err is a UserError.
func AsUserError(err error) (*UserError, bool) {
	var ue *UserError
	if errors.As(err, &ue) {
		return ue, true
	}
	return nil, false
}

// Anchor is the shared timeline anchor of an activity's playback:
// position at server time serverTime, moving at rate seconds per second.
type Anchor struct {
	Pos        float64 `json:"pos"`
	ServerTime int64   `json:"serverTime"`
	Rate       float64 `json:"rate"`
}

// Target returns the projected media position (seconds) at server time nowMs.
func (a Anchor) Target(nowMs int64) float64 {
	if a.ServerTime <= 0 || a.Rate == 0 {
		if a.Pos < 0 {
			return 0
		}
		return a.Pos
	}
	elapsed := float64(nowMs-a.ServerTime) / 1000
	if elapsed < 0 {
		elapsed = 0
	}
	pos := a.Pos + elapsed*a.Rate
	if pos < 0 {
		return 0
	}
	return pos
}

// Playback is the state of a timeline-driven player.
type Playback struct {
	Status string `json:"status"`
	Anchor Anchor `json:"anchor"`
}

func playingAt(pos float64, nowMs int64) Playback {
	return Playback{Status: StatusPlaying, Anchor: Anchor{Pos: pos, ServerTime: nowMs, Rate: 1}}
}

// pausedAt freezes the anchor with rate 0 so Anchor.Target returns a constant
// position regardless of when it is evaluated.
func pausedAt(pos float64, nowMs int64) Playback {
	return Playback{Status: StatusPaused, Anchor: Anchor{Pos: pos, ServerTime: nowMs, Rate: 0}}
}

func idleAt(nowMs int64) Playback {
	return Playback{Status: StatusIdle, Anchor: Anchor{Pos: 0, ServerTime: nowMs, Rate: 0}}
}

func clampPos(pos, duration float64) float64 {
	if pos < 0 || math.IsNaN(pos) {
		return 0
	}
	if math.IsInf(pos, 1) {
		if duration > 0 {
			return duration
		}
		return 0
	}
	if duration > 0 && pos > duration {
		return duration
	}
	return pos
}

func validPosition(pos float64) bool {
	return !math.IsNaN(pos) && !math.IsInf(pos, 0) && pos >= 0
}

// Action is one intent delivered to an activity's Apply method.
type Action struct {
	Name         string
	Payload      json.RawMessage
	ActorID      string
	ActorName    string
	IsController bool
	// Now is the authoritative server time (Unix ms) at which the action is applied.
	Now int64
}

// PrivateStateProvider is implemented by activities that need to send a
// per-user secret (for example the draw-and-guess word to the drawer only).
type PrivateStateProvider interface {
	// PrivateState returns a map of userID -> private payload. The payload
	// must not be derivable from the public state.
	PrivateState(state any) map[string]any
}

// PrivatePayload is the WebSocket payload of an `activity.private` envelope.
type PrivatePayload struct {
	Channel string          `json:"channel"`
	Kind    string          `json:"kind"`
	Data    json.RawMessage `json:"data"`
}

// Activity is the server-side contract every built-in activity implements.
type Activity interface {
	Kind() string
	// NewState returns a pointer to a fresh initial state value.
	NewState() any
	// ControlActions maps action names to whether they require a controller.
	ControlActions() map[string]bool
	// Apply validates the action and returns the next state. It must not
	// mutate state before validation has succeeded.
	Apply(state any, action Action) (any, error)
}

func decodePayload(raw json.RawMessage, dst any) error {
	if len(raw) == 0 {
		raw = []byte("{}")
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return userErr("invalid_payload", "参数格式不正确")
	}
	return nil
}

func requireControl(activity Activity, action string) (bool, error) {
	allowed, ok := activity.ControlActions()[action]
	if !ok {
		return false, userErr("unknown_action", fmt.Sprintf("未知操作：%s", action))
	}
	return allowed, nil
}
