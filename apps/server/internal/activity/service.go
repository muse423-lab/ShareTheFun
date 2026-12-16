package activity

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"

	"sharethefun/server/internal/realtime"
)

// SnapshotStore persists the latest live activity state of a room so it can
// be restored after a server restart.
type SnapshotStore interface {
	LoadRoomSnapshot(ctx context.Context, roomID uuid.UUID) (state []byte, seq int64, found bool, err error)
	SaveRoomSnapshot(ctx context.Context, roomID uuid.UUID, seq int64, state []byte) error
}

// ChannelEnvelope is both the WebSocket payload of `activity.state` events and
// the shape embedded in room snapshots.
type ChannelEnvelope struct {
	Channel   string          `json:"channel"`
	Kind      string          `json:"kind"`
	State     json.RawMessage `json:"state"`
	UpdatedBy string          `json:"updatedBy,omitempty"`
	UpdatedAt int64           `json:"updatedAt"`
}

type persistedChannel struct {
	Kind      string          `json:"kind"`
	State     json.RawMessage `json:"state,omitempty"`
	UpdatedBy string          `json:"updatedBy,omitempty"`
	UpdatedAt int64           `json:"updatedAt"`
}

type persistedLive struct {
	Stage persistedChannel `json:"stage"`
	Audio persistedChannel `json:"audio"`
}

// Actor identifies the user performing an action.
type Actor struct {
	ID          string
	DisplayName string
}

type channelState struct {
	kind      string
	state     any
	updatedBy string
	updatedAt int64
}

type roomLive struct {
	stage channelState
	audio channelState
}

// Service owns the authoritative live activity state of every active room,
// enforces controller permissions, publishes sequenced `activity.state`
// events through the hub and persists snapshots.
type Service struct {
	mu       sync.Mutex
	hub      *realtime.Hub
	store    SnapshotStore
	log      *slog.Logger
	registry *Registry
	rooms    map[uuid.UUID]*roomLive
	now      func() time.Time
}

func NewService(hub *realtime.Hub, store SnapshotStore, log *slog.Logger) *Service {
	if log == nil {
		log = slog.Default()
	}
	return &Service{
		hub:      hub,
		store:    store,
		log:      log,
		registry: NewRegistry(),
		rooms:    make(map[uuid.UUID]*roomLive),
		now:      time.Now,
	}
}

// SetClock overrides the time source (used by tests).
func (s *Service) SetClock(fn func() time.Time) {
	if fn != nil {
		s.now = fn
	}
}

func (s *Service) defaultRoomLocked() *roomLive {
	listen, _ := s.registry.Get(KindListen)
	return &roomLive{
		stage: channelState{kind: ""},
		audio: channelState{kind: KindListen, state: listen.NewState()},
	}
}

func (s *Service) restoreChannelLocked(p persistedChannel, fallback channelState) channelState {
	if p.Kind == "" {
		return channelState{kind: "", updatedBy: p.UpdatedBy, updatedAt: p.UpdatedAt}
	}
	act, ok := s.registry.Get(p.Kind)
	if !ok {
		return fallback
	}
	st := act.NewState()
	if len(p.State) > 0 {
		if err := json.Unmarshal(p.State, st); err != nil {
			s.log.Warn("activity snapshot state malformed", "kind", p.Kind, "error", err)
			return fallback
		}
	}
	return channelState{kind: p.Kind, state: st, updatedBy: p.UpdatedBy, updatedAt: p.UpdatedAt}
}

// ensureLocked returns the room's live state, lazily creating it and restoring
// a persisted snapshot if one exists. Caller must hold s.mu.
func (s *Service) ensureLocked(ctx context.Context, roomID uuid.UUID) *roomLive {
	if live, ok := s.rooms[roomID]; ok {
		return live
	}
	live := s.defaultRoomLocked()
	if s.store != nil {
		raw, _, found, err := s.store.LoadRoomSnapshot(ctx, roomID)
		if err != nil {
			s.log.Warn("load room snapshot", "error", err, "roomId", roomID)
		} else if found {
			var saved persistedLive
			if err := json.Unmarshal(raw, &saved); err != nil {
				s.log.Warn("decode room snapshot", "error", err, "roomId", roomID)
			} else {
				live.stage = s.restoreChannelLocked(saved.Stage, live.stage)
				live.audio = s.restoreChannelLocked(saved.Audio, live.audio)
			}
		}
	}
	s.rooms[roomID] = live
	return live
}

// EnsureRoom initializes (and if needed restores) a room's live state.
func (s *Service) EnsureRoom(ctx context.Context, roomID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLocked(ctx, roomID)
}

func marshalState(state any) json.RawMessage {
	if state == nil {
		return json.RawMessage("null")
	}
	b, err := json.Marshal(state)
	if err != nil {
		return json.RawMessage("null")
	}
	return b
}

func envelopeOf(channel string, ch channelState) ChannelEnvelope {
	return ChannelEnvelope{
		Channel:   channel,
		Kind:      ch.kind,
		State:     marshalState(ch.state),
		UpdatedBy: ch.updatedBy,
		UpdatedAt: ch.updatedAt,
	}
}

// Snapshot returns the current stage and audio channel envelopes, restoring
// persisted state on first access.
func (s *Service) Snapshot(ctx context.Context, roomID uuid.UUID) (stage ChannelEnvelope, audio ChannelEnvelope) {
	s.mu.Lock()
	defer s.mu.Unlock()
	live := s.ensureLocked(ctx, roomID)
	return envelopeOf(ChannelStage, live.stage), envelopeOf(ChannelAudio, live.audio)
}

func toPersisted(ch channelState) persistedChannel {
	pc := persistedChannel{Kind: ch.kind, UpdatedBy: ch.updatedBy, UpdatedAt: ch.updatedAt}
	if ch.state != nil {
		pc.State = marshalState(ch.state)
	}
	return pc
}

// Apply validates and applies an action to a channel, publishes the resulting
// `activity.state` event and persists a snapshot. The returned envelope is the
// new channel state; errors are *UserError for client-facing failures.
func (s *Service) Apply(
	ctx context.Context,
	roomID uuid.UUID,
	actor Actor,
	channelName, actionName string,
	data json.RawMessage,
	isController bool,
) (*ChannelEnvelope, error) {
	s.mu.Lock()
	live := s.ensureLocked(ctx, roomID)
	now := s.now().UnixMilli()

	var ch *channelState
	if channelName == ChannelStage && actionName == "set" {
		if !isController {
			s.mu.Unlock()
			return nil, userErr("forbidden", "只有控制者可以切换活动")
		}
		var p struct {
			Kind string `json:"kind"`
		}
		if err := decodePayload(data, &p); err != nil {
			s.mu.Unlock()
			return nil, err
		}
		if p.Kind == "" {
			live.stage = channelState{kind: "", updatedBy: actor.DisplayName, updatedAt: now}
		} else if act, ok := s.registry.Get(p.Kind); ok {
			live.stage = channelState{kind: p.Kind, state: act.NewState(), updatedBy: actor.DisplayName, updatedAt: now}
		} else {
			s.mu.Unlock()
			return nil, userErr("unknown_activity", "未知的活动类型")
		}
		ch = &live.stage
	} else {
		var kind string
		switch channelName {
		case ChannelStage:
			ch = &live.stage
			kind = live.stage.kind
		case ChannelAudio:
			ch = &live.audio
			kind = live.audio.kind
		default:
			s.mu.Unlock()
			return nil, userErr("unknown_channel", "未知的通道")
		}
		act, ok := s.registry.Get(kind)
		if !ok {
			s.mu.Unlock()
			return nil, userErr("no_activity", "当前通道没有进行中的活动")
		}
		needsControl, err := requireControl(act, actionName)
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		if needsControl && !isController {
			s.mu.Unlock()
			return nil, userErr("forbidden", "只有控制者可以执行此操作")
		}
		next, err := act.Apply(ch.state, Action{
			Name:      actionName,
			Payload:   data,
			ActorID:   actor.ID,
			ActorName: actor.DisplayName,
			Now:       now,
		})
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		ch.state = next
		ch.updatedBy = actor.DisplayName
		ch.updatedAt = now
	}

	env := envelopeOf(channelName, *ch)
	ev, pubErr := s.hub.Publish(roomID, realtime.TypeActivityState, env)
	if pubErr != nil {
		s.log.Warn("publish activity.state", "error", pubErr, "roomId", roomID)
	}
	var snap []byte
	if s.store != nil {
		snap, _ = json.Marshal(persistedLive{Stage: toPersisted(live.stage), Audio: toPersisted(live.audio)})
	}
	seq := ev.Seq
	s.mu.Unlock()

	if s.store != nil && pubErr == nil && snap != nil {
		if err := s.store.SaveRoomSnapshot(ctx, roomID, seq, snap); err != nil {
			s.log.Warn("save room snapshot", "error", err, "roomId", roomID)
		}
	}
	return &env, nil
}

// DeleteRoom drops a room's live state and persisted snapshot.
func (s *Service) DeleteRoom(roomID uuid.UUID) {
	s.mu.Lock()
	delete(s.rooms, roomID)
	s.mu.Unlock()
}
