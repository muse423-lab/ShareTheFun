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

// startGate tracks a synchronized start: when playback begins from idle or the
// content changes, the anchor is parked at now+gateTimeout. Clients report
// `media.ready` once their media can play; when every online member is ready
// the start is pulled in to now+startLead and broadcast. If the timeout
// elapses first, the parked anchor starts playback naturally on its own.
type startGate struct {
	token string
	ready map[string]bool
	timer *time.Timer
}

type roomLive struct {
	stage     channelState
	audio     channelState
	stageGate *startGate
	audioGate *startGate
}

func (r *roomLive) gateRef(channel string) **startGate {
	if channel == ChannelStage {
		return &r.stageGate
	}
	return &r.audioGate
}

// Service owns the authoritative live activity state of every active room,
// enforces controller permissions, publishes sequenced `activity.state`
// events through the hub and persists snapshots.
type Service struct {
	mu          sync.Mutex
	hub         *realtime.Hub
	store       SnapshotStore
	log         *slog.Logger
	registry    *Registry
	rooms       map[uuid.UUID]*roomLive
	now         func() time.Time
	startLead   time.Duration
	gateTimeout time.Duration
	// watchNext resolves the next library video for server-authoritative
	// auto-next when a watch source finishes or fails to load.
	watchNext WatchNextResolver
}

func NewService(hub *realtime.Hub, store SnapshotStore, log *slog.Logger) *Service {
	if log == nil {
		log = slog.Default()
	}
	return &Service{
		hub:         hub,
		store:       store,
		log:         log,
		registry:    NewRegistry(),
		rooms:       make(map[uuid.UUID]*roomLive),
		now:         time.Now,
		startLead:   150 * time.Millisecond,
		gateTimeout: 3 * time.Second,
	}
}

// SetClock overrides the time source (used by tests).
func (s *Service) SetClock(fn func() time.Time) {
	if fn != nil {
		s.now = fn
	}
}

// SetGateTiming overrides the ready-gate lead and timeout (used by tests).
func (s *Service) SetGateTiming(startLead, gateTimeout time.Duration) {
	if startLead > 0 {
		s.startLead = startLead
	}
	if gateTimeout > 0 {
		s.gateTimeout = gateTimeout
	}
}

// SetWatchNextResolver installs the room library directory resolver used for
// server-authoritative watch auto-next.
func (s *Service) SetWatchNextResolver(r WatchNextResolver) {
	s.watchNext = r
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

// playbackOf extracts the playback block from a known activity state value.
func playbackOf(state any) *Playback {
	switch st := state.(type) {
	case *WatchState:
		return &st.Playback
	case *ListenState:
		return &st.Playback
	default:
		return nil
	}
}

// contentKeyOf identifies the media currently loaded in an activity state so
// the service can tell a resume from a fresh start.
func contentKeyOf(state any) string {
	switch st := state.(type) {
	case *WatchState:
		if st.Source.URL == "" {
			return ""
		}
		return st.Source.Kind + "|" + st.Source.URL + "|" + st.Source.FileID
	case *ListenState:
		if st.CurrentIndex >= 0 && st.CurrentIndex < len(st.Queue) {
			return st.Queue[st.CurrentIndex].ID
		}
		return ""
	default:
		return ""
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

// CurrentStageKind returns the live foreground stage activity kind for a room
// without loading or restoring persisted state. Empty when the room is idle.
func (s *Service) CurrentStageKind(roomID uuid.UUID) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	live, ok := s.rooms[roomID]
	if !ok {
		return ""
	}
	return live.stage.kind
}

func toPersisted(ch channelState) persistedChannel {
	pc := persistedChannel{Kind: ch.kind, UpdatedBy: ch.updatedBy, UpdatedAt: ch.updatedAt}
	if ch.state != nil {
		pc.State = marshalState(ch.state)
	}
	return pc
}

func (s *Service) cancelGateLocked(live *roomLive, channel string) {
	ref := live.gateRef(channel)
	if *ref != nil {
		(*ref).timer.Stop()
		*ref = nil
	}
}

func (s *Service) expireGate(roomID uuid.UUID, channel, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	live := s.rooms[roomID]
	if live == nil {
		return
	}
	ref := live.gateRef(channel)
	if *ref != nil && (*ref).token == token {
		*ref = nil
	}
}

type publishResult struct {
	env  ChannelEnvelope
	seq  int64
	snap []byte
	save bool
}

// publishLocked applies ready-gate rules, publishes the resulting
// `activity.state` event, sends private payloads and builds the snapshot
// payload. Caller must hold s.mu, then unlock and call saveSnapshot.
func (s *Service) publishLocked(
	roomID uuid.UUID,
	live *roomLive,
	ch *channelState,
	channelName string,
	now int64,
	oldStatus, oldKey string,
) publishResult {
	// Any successful control action supersedes a pending start gate.
	s.cancelGateLocked(live, channelName)

	// Starting playback from idle, or switching content, enters a ready gate:
	// park the anchor at now+gateTimeout until clients report ready.
	if pb := playbackOf(ch.state); pb != nil && pb.Status == StatusPlaying {
		key := contentKeyOf(ch.state)
		if oldStatus == StatusIdle || key != oldKey {
			gate := &startGate{token: uuid.NewString(), ready: make(map[string]bool)}
			*live.gateRef(channelName) = gate
			pb.Anchor = Anchor{Pos: pb.Anchor.Pos, ServerTime: now + s.gateTimeout.Milliseconds(), Rate: 1}
			token := gate.token
			gate.timer = time.AfterFunc(s.gateTimeout, func() {
				s.expireGate(roomID, channelName, token)
			})
		}
	}

	env := envelopeOf(channelName, *ch)
	ev, pubErr := s.hub.Publish(roomID, realtime.TypeActivityState, env)
	if pubErr != nil {
		s.log.Warn("publish activity.state", "error", pubErr, "roomId", roomID)
	}
	s.sendPrivateLocked(roomID, channelName, ch)
	var snap []byte
	if s.store != nil {
		snap, _ = json.Marshal(persistedLive{Stage: toPersisted(live.stage), Audio: toPersisted(live.audio)})
	}
	return publishResult{env: env, seq: ev.Seq, snap: snap, save: pubErr == nil}
}

// Apply validates and applies an action to a channel, publishes the resulting
// `activity.state` event and persists a snapshot. Errors are *UserError for
// client-facing failures.
func (s *Service) Apply(
	ctx context.Context,
	roomID uuid.UUID,
	actor Actor,
	channelName, actionName string,
	data json.RawMessage,
	isController bool,
) (*ChannelEnvelope, error) {
	if channelName == ChannelStage && (actionName == "ended" || actionName == "autoNext.failed") {
		return s.applyWatchLifecycle(ctx, roomID, actor, actionName, data, isController)
	}
	return s.applyInternal(ctx, roomID, actor, channelName, actionName, data, isController)
}

func (s *Service) applyInternal(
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
	var oldStatus, oldKey string

	if channelName == ChannelStage && actionName == "set" {
		if !isController {
			s.mu.Unlock()
			return nil, userErr("forbidden", "只有控制者可以切换活动")
		}
		if pb := playbackOf(live.stage.state); pb != nil {
			oldStatus = pb.Status
		}
		oldKey = contentKeyOf(live.stage.state)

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
		if pb := playbackOf(ch.state); pb != nil {
			oldStatus = pb.Status
		}
		oldKey = contentKeyOf(ch.state)

		next, err := act.Apply(ch.state, Action{
			Name:         actionName,
			Payload:      data,
			ActorID:      actor.ID,
			ActorName:    actor.DisplayName,
			IsController: isController,
			Now:          now,
		})
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		ch.state = next
		ch.updatedBy = actor.DisplayName
		ch.updatedAt = now
	}

	res := s.publishLocked(roomID, live, ch, channelName, now, oldStatus, oldKey)
	s.mu.Unlock()

	s.saveSnapshot(ctx, roomID, res.seq, res.snap, res.save)
	return &res.env, nil
}

// sendPrivateLocked delivers per-user secret payloads (e.g. the drawing word)
// via targeted `activity.private` envelopes. Caller holds s.mu.
func (s *Service) sendPrivateLocked(roomID uuid.UUID, channelName string, ch *channelState) {
	if ch == nil || ch.kind == "" {
		return
	}
	act, ok := s.registry.Get(ch.kind)
	if !ok {
		return
	}
	provider, ok := act.(PrivateStateProvider)
	if !ok {
		return
	}
	for uid, data := range provider.PrivateState(ch.state) {
		target, err := uuid.Parse(uid)
		if err != nil {
			continue
		}
		raw, err := json.Marshal(data)
		if err != nil {
			continue
		}
		s.hub.SendToUser(roomID, target, realtime.TypeActivityPrivate, PrivatePayload{
			Channel: channelName, Kind: ch.kind, Data: raw,
		})
	}
}

// SendPrivateFor re-sends any pending private payload for userID (called after
// a snapshot or resume replay so reconnecting drawers get their word back).
func (s *Service) SendPrivateFor(ctx context.Context, roomID uuid.UUID, userID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	live, ok := s.rooms[roomID]
	if !ok {
		return
	}
	target, err := uuid.Parse(userID)
	if err != nil {
		return
	}
	for _, item := range []struct {
		channel string
		ch      *channelState
	}{
		{ChannelStage, &live.stage},
		{ChannelAudio, &live.audio},
	} {
		if item.ch.kind == "" {
			continue
		}
		act, ok := s.registry.Get(item.ch.kind)
		if !ok {
			continue
		}
		provider, ok := act.(PrivateStateProvider)
		if !ok {
			continue
		}
		data, ok := provider.PrivateState(item.ch.state)[userID]
		if !ok {
			continue
		}
		raw, err := json.Marshal(data)
		if err != nil {
			continue
		}
		s.hub.SendToUser(roomID, target, realtime.TypeActivityPrivate, PrivatePayload{
			Channel: item.channel, Kind: item.ch.kind, Data: raw,
		})
	}
}

func (s *Service) saveSnapshot(ctx context.Context, roomID uuid.UUID, seq int64, snap []byte, ok bool) {
	if s.store == nil || !ok || snap == nil {
		return
	}
	if err := s.store.SaveRoomSnapshot(ctx, roomID, seq, snap); err != nil {
		s.log.Warn("save room snapshot", "error", err, "roomId", roomID)
	}
}

// MarkReady records that actor's media is ready for the channel's pending
// start gate. When every currently online member has reported ready, the
// parked start time is pulled in to now+startLead and broadcast.
func (s *Service) MarkReady(ctx context.Context, roomID uuid.UUID, actor Actor, channelName string) error {
	s.mu.Lock()
	live := s.ensureLocked(ctx, roomID)

	var ch *channelState
	switch channelName {
	case ChannelStage:
		ch = &live.stage
	case ChannelAudio:
		ch = &live.audio
	default:
		s.mu.Unlock()
		return userErr("unknown_channel", "未知的通道")
	}

	ref := live.gateRef(channelName)
	gate := *ref
	if gate == nil {
		s.mu.Unlock()
		return nil // nothing to wait for
	}
	gate.ready[actor.ID] = true

	online := s.hub.OnlineUserIDs(roomID)
	allReady := len(online) > 0
	for _, uid := range online {
		if !gate.ready[uid] {
			allReady = false
			break
		}
	}
	if !allReady {
		s.mu.Unlock()
		return nil
	}

	gate.timer.Stop()
	*ref = nil
	now := s.now().UnixMilli()
	if pb := playbackOf(ch.state); pb != nil && pb.Status == StatusPlaying {
		pb.Anchor.ServerTime = now + s.startLead.Milliseconds()
	}
	ch.updatedAt = now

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

	s.saveSnapshot(ctx, roomID, seq, snap, pubErr == nil)
	return nil
}

// pausePlayback freezes a playing watch/listen timeline at its current
// position. Live streams cannot be paused and are left untouched.
func pausePlayback(state any, nowMs int64) bool {
	switch st := state.(type) {
	case *WatchState:
		if st.Playback.Status != StatusPlaying || st.Source.Kind == "live" {
			return false
		}
		pos := clampPos(st.Playback.Anchor.Target(nowMs), st.Source.Duration)
		st.Playback = pausedAt(pos, nowMs)
		return true
	case *ListenState:
		if st.Playback.Status != StatusPlaying {
			return false
		}
		dur := 0.0
		if st.CurrentIndex >= 0 && st.CurrentIndex < len(st.Queue) {
			dur = st.Queue[st.CurrentIndex].Duration
		}
		pos := clampPos(st.Playback.Anchor.Target(nowMs), dur)
		st.Playback = pausedAt(pos, nowMs)
		return true
	default:
		return false
	}
}

// HandleUserOffline clears ephemeral stage state owned by a user who has no
// live connections left (currently the screen-share presenter) and, when the
// room has no online members left at all, pauses any running video/audio
// timeline so nothing keeps playing in an empty room.
func (s *Service) HandleUserOffline(ctx context.Context, roomID uuid.UUID, userID string) {
	s.mu.Lock()
	live, ok := s.rooms[roomID]
	if !ok {
		s.mu.Unlock()
		return
	}
	now := s.now().UnixMilli()
	stageChanged, audioChanged := false, false
	if live.stage.kind == KindScreen {
		if st, ok := live.stage.state.(*ScreenState); ok && st.PresenterID == userID {
			live.stage = channelState{kind: "", updatedBy: st.PresenterName, updatedAt: now}
			s.cancelGateLocked(live, ChannelStage)
			stageChanged = true
		}
	}
	if s.hub.OnlineCount(roomID) == 0 {
		if pausePlayback(live.stage.state, now) {
			live.stage.updatedAt = now
			s.cancelGateLocked(live, ChannelStage)
			stageChanged = true
		}
		if pausePlayback(live.audio.state, now) {
			live.audio.updatedAt = now
			s.cancelGateLocked(live, ChannelAudio)
			audioChanged = true
		}
	}
	if !stageChanged && !audioChanged {
		s.mu.Unlock()
		return
	}
	var envelopes []ChannelEnvelope
	if stageChanged {
		envelopes = append(envelopes, envelopeOf(ChannelStage, live.stage))
	}
	if audioChanged {
		envelopes = append(envelopes, envelopeOf(ChannelAudio, live.audio))
	}
	var snap []byte
	if s.store != nil {
		snap, _ = json.Marshal(persistedLive{Stage: toPersisted(live.stage), Audio: toPersisted(live.audio)})
	}
	s.mu.Unlock()

	var seq int64
	allOK := true
	for _, env := range envelopes {
		ev, pubErr := s.hub.Publish(roomID, realtime.TypeActivityState, env)
		if pubErr != nil {
			s.log.Warn("publish activity.state", "error", pubErr, "roomId", roomID)
			allOK = false
		}
		seq = ev.Seq
	}
	s.saveSnapshot(ctx, roomID, seq, snap, allOK)
}

// DeleteRoom drops a room's live state and persisted snapshot.
func (s *Service) DeleteRoom(roomID uuid.UUID) {
	s.mu.Lock()
	if live, ok := s.rooms[roomID]; ok {
		s.cancelGateLocked(live, ChannelStage)
		s.cancelGateLocked(live, ChannelAudio)
	}
	delete(s.rooms, roomID)
	s.mu.Unlock()
}
