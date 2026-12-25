package activity

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"sharethefun/server/internal/hongguo"
)

// WatchNextSource describes the next playable sibling video resolved from the
// room library for server-authoritative auto-next.
type WatchNextSource struct {
	FileID           string
	URL              string
	Title            string
	Duration         float64
	Direct           bool
	Source           string
	BVid             string
	Cid              int64
	LiveRoomID       int64
	StorageType      string
	HongguoDramaID   string
	HongguoEpisodeID string
}

// WatchNextResolver resolves the next playable video in the same folder as
// currentFileID: same parent (including the room root), natural name order
// (numeric segments compared numerically, case-insensitive), no recursion and
// no wrap-around.
type WatchNextResolver interface {
	NextWatchSource(ctx context.Context, roomID, currentFileID uuid.UUID) (*WatchNextSource, error)
}

// applyWatchLifecycle handles watch `ended` and `autoNext.failed` actions,
// which may trigger server-authoritative auto-next to the next library item.
func (s *Service) applyWatchLifecycle(
	ctx context.Context,
	roomID uuid.UUID,
	actor Actor,
	actionName string,
	data json.RawMessage,
	isController bool,
) (*ChannelEnvelope, error) {
	s.mu.Lock()
	live := s.ensureLocked(ctx, roomID)
	if live.stage.kind != KindWatch {
		s.mu.Unlock()
		if actionName == "autoNext.failed" {
			return nil, userErr("no_activity", "当前通道没有进行中的活动")
		}
		return s.applyInternal(ctx, roomID, actor, ChannelStage, actionName, data, isController)
	}
	act, ok := s.registry.Get(KindWatch)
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
	st, ok := live.stage.state.(*WatchState)
	if !ok {
		s.mu.Unlock()
		return nil, userErr("invalid_state", "活动状态异常")
	}
	now := s.now().UnixMilli()

	switch actionName {
	case "ended":
		return s.applyWatchEndedLocked(ctx, roomID, live, act, st, actor, data, isController, now)
	case "autoNext.failed":
		return s.applyWatchAutoNextFailedLocked(ctx, roomID, live, act, st, actor, data, isController, now)
	default:
		s.mu.Unlock()
		return nil, userErr("unknown_action", "未知操作")
	}
}

// watchPlaybackStartedLocked reports whether the current playing source has
// actually started (its start gate has released and its anchor is in the
// past). A duplicate/concurrent ended report for a freshly auto-advanced
// source arrives before that and must not chain another advance.
func watchPlaybackStartedLocked(live *roomLive, st *WatchState, now int64) bool {
	if live.stageGate != nil {
		return false
	}
	return st.Playback.Anchor.ServerTime <= now
}

// applyWatchEndedLocked handles `ended`. Caller holds s.mu and must not use it
// after this returns.
func (s *Service) applyWatchEndedLocked(
	ctx context.Context,
	roomID uuid.UUID,
	live *roomLive,
	act Activity,
	st *WatchState,
	actor Actor,
	data json.RawMessage,
	isController bool,
	now int64,
) (*ChannelEnvelope, error) {
	oldStatus := st.Playback.Status
	oldKey := contentKeyOf(st)

	// A duplicate or stale ended while a freshly set/auto-advanced source is
	// still in its start gate (or before its anchor starts) is ignored: it
	// belongs to the previous source and must not skip ahead or stop the new one.
	if oldStatus == StatusPlaying && st.Source.Kind == "vod" && !watchPlaybackStartedLocked(live, st, now) {
		env := envelopeOf(ChannelStage, live.stage)
		s.mu.Unlock()
		return &env, nil
	}

	if oldStatus == StatusPlaying && st.Source.Kind == "vod" && st.Source.URL != "" && st.Source.FileID != "" && s.watchNext != nil {
		if currentID, parseErr := uuid.Parse(st.Source.FileID); parseErr == nil {
			next, err := s.watchNext.NextWatchSource(ctx, roomID, currentID)
			if err != nil {
				s.log.Warn("resolve watch auto-next", "error", err, "roomId", roomID)
			} else if src, ok := buildWatchAutoNextSource(next); ok {
				live.stage.state = &WatchState{
					Source:   src,
					Playback: playingAt(0, now),
				}
				live.stage.updatedBy = actor.DisplayName
				live.stage.updatedAt = now
				res := s.publishLocked(roomID, live, &live.stage, ChannelStage, now, oldStatus, oldKey)
				s.mu.Unlock()
				s.saveSnapshot(ctx, roomID, res.seq, res.snap, res.save)
				return &res.env, nil
			}
		}
	}

	next, err := act.Apply(live.stage.state, Action{
		Name: "ended", Payload: data, ActorID: actor.ID, ActorName: actor.DisplayName,
		IsController: isController, Now: now,
	})
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	live.stage.state = next
	live.stage.updatedBy = actor.DisplayName
	live.stage.updatedAt = now
	res := s.publishLocked(roomID, live, &live.stage, ChannelStage, now, oldStatus, oldKey)
	s.mu.Unlock()
	s.saveSnapshot(ctx, roomID, res.seq, res.snap, res.save)
	return &res.env, nil
}

// applyWatchAutoNextFailedLocked handles `autoNext.failed`. Caller holds s.mu
// and must not use it after this returns.
func (s *Service) applyWatchAutoNextFailedLocked(
	ctx context.Context,
	roomID uuid.UUID,
	live *roomLive,
	act Activity,
	st *WatchState,
	actor Actor,
	data json.RawMessage,
	isController bool,
	now int64,
) (*ChannelEnvelope, error) {
	oldStatus := st.Playback.Status
	oldKey := contentKeyOf(st)

	var p struct {
		FileID string `json:"fileId"`
	}
	if err := decodePayload(data, &p); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	if payloadFileID := strings.TrimSpace(p.FileID); payloadFileID != "" {
		if parsed, parseErr := uuid.Parse(payloadFileID); parseErr == nil {
			payloadFileID = parsed.String()
		}
		if payloadFileID != st.Source.FileID {
			// Failure report about an already replaced item is stale; ignore it
			// so concurrent clients cannot skip the new item.
			env := envelopeOf(ChannelStage, live.stage)
			s.mu.Unlock()
			return &env, nil
		}
	}
	if !st.Source.AutoNext {
		s.mu.Unlock()
		return nil, userErr("no_auto_next", "当前内容不支持自动连播")
	}
	if st.AutoNextSkipped {
		s.mu.Unlock()
		return nil, userErr("auto_next_exhausted", "自动连播已跳过失败内容，不再继续")
	}

	// The current chain has not skipped yet: try the following sibling.
	if st.Source.Kind == "vod" && st.Source.FileID != "" && s.watchNext != nil {
		if currentID, parseErr := uuid.Parse(st.Source.FileID); parseErr == nil {
			next, err := s.watchNext.NextWatchSource(ctx, roomID, currentID)
			if err != nil {
				s.log.Warn("resolve watch auto-next after failure", "error", err, "roomId", roomID)
			} else if src, ok := buildWatchAutoNextSource(next); ok {
				live.stage.state = &WatchState{
					Source:          src,
					Playback:        playingAt(0, now),
					AutoNextSkipped: true,
				}
				live.stage.updatedBy = actor.DisplayName
				live.stage.updatedAt = now
				res := s.publishLocked(roomID, live, &live.stage, ChannelStage, now, oldStatus, oldKey)
				s.mu.Unlock()
				s.saveSnapshot(ctx, roomID, res.seq, res.snap, res.save)
				return &res.env, nil
			}
		}
	}

	// No further candidate: stop on the failed source (idle + skipped flag).
	next, err := act.Apply(live.stage.state, Action{
		Name: "autoNext.failed", Payload: data, ActorID: actor.ID, ActorName: actor.DisplayName,
		IsController: isController, Now: now,
	})
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	live.stage.state = next
	live.stage.updatedBy = actor.DisplayName
	live.stage.updatedAt = now
	res := s.publishLocked(roomID, live, &live.stage, ChannelStage, now, oldStatus, oldKey)
	s.mu.Unlock()
	s.saveSnapshot(ctx, roomID, res.seq, res.snap, res.save)
	return &res.env, nil
}

// buildWatchAutoNextSource validates a resolver result and converts it into a
// complete WatchSource flagged AutoNext. Invalid candidates are rejected so a
// malformed library row stops auto-next instead of broadcasting bad state.
func buildWatchAutoNextSource(next *WatchNextSource) (WatchSource, bool) {
	if next == nil {
		return WatchSource{}, false
	}
	urlVal, err := validateMediaURL(next.URL)
	if err != nil {
		return WatchSource{}, false
	}
	title := strings.TrimSpace(next.Title)
	if utf8.RuneCountInString(title) > 100 {
		return WatchSource{}, false
	}
	if next.Duration < 0 || next.Duration > 24*3600 {
		return WatchSource{}, false
	}
	parsed, err := uuid.Parse(strings.TrimSpace(next.FileID))
	if err != nil || parsed == uuid.Nil {
		return WatchSource{}, false
	}
	storageType, err := normalizeStorageType(next.StorageType)
	if err != nil {
		return WatchSource{}, false
	}
	src := WatchSource{
		Kind:        "vod",
		URL:         urlVal,
		Title:       title,
		Duration:    next.Duration,
		Direct:      next.Direct,
		Source:      strings.TrimSpace(next.Source),
		StorageType: storageType,
		FileID:      parsed.String(),
		AutoNext:    true,
	}
	switch src.Source {
	case "":
	case "bilibili":
		bvid := strings.TrimSpace(next.BVid)
		if len(bvid) != 12 || !strings.HasPrefix(bvid, "BV") || next.Cid <= 0 || !validBVChars(bvid) {
			return WatchSource{}, false
		}
		src.BVid = bvid
		src.Cid = next.Cid
	case "hongguo":
		dramaID := strings.TrimSpace(next.HongguoDramaID)
		episodeID := strings.TrimSpace(next.HongguoEpisodeID)
		if !hongguo.ValidID(dramaID) || !hongguo.ValidID(episodeID) {
			return WatchSource{}, false
		}
		src.DramaID = dramaID
		src.EpisodeID = episodeID
		// Hongguo entries always play through the server proxy.
		src.Direct = false
	default:
		return WatchSource{}, false
	}
	return src, true
}
