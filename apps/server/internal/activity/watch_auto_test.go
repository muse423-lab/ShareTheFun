package activity

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"sharethefun/server/internal/realtime"
)

type fakeWatchNext struct {
	mu    sync.Mutex
	next  map[uuid.UUID]*WatchNextSource
	calls []uuid.UUID
}

func (f *fakeWatchNext) NextWatchSource(_ context.Context, _ uuid.UUID, currentFileID uuid.UUID) (*WatchNextSource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, currentFileID)
	v := f.next[currentFileID]
	if v == nil {
		return nil, nil
	}
	cp := *v
	return &cp, nil
}

func (f *fakeWatchNext) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func newAutoNextService(t *testing.T, resolver WatchNextResolver) (*Service, *realtime.Hub, *int64) {
	t.Helper()
	return newAutoNextServiceWithStore(t, newMemStore(), resolver)
}

func newAutoNextServiceWithStore(t *testing.T, store SnapshotStore, resolver WatchNextResolver) (*Service, *realtime.Hub, *int64) {
	t.Helper()
	hub := realtime.NewHub(slog.New(slog.NewTextHandler(io.Discard, nil)))
	svc := NewService(hub, store, nil)
	svc.SetGateTiming(time.Millisecond, 3*time.Second)
	now := int64(50_000)
	svc.SetClock(func() time.Time { return time.UnixMilli(now) })
	svc.SetWatchNextResolver(resolver)
	return svc, hub, &now
}

func mustRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func watchStateOf(t *testing.T, svc *Service, roomID uuid.UUID) WatchState {
	t.Helper()
	stage, _ := svc.Snapshot(context.Background(), roomID)
	if stage.Kind != KindWatch {
		t.Fatalf("stage kind = %q, want watch", stage.Kind)
	}
	var st WatchState
	if err := json.Unmarshal(stage.State, &st); err != nil {
		t.Fatalf("unmarshal watch state: %v", err)
	}
	return st
}

// startWatchFile sets the watch stage to the given source, marks the start
// gate ready and advances the fake clock so the playback counts as started.
func startWatchFile(t *testing.T, svc *Service, now *int64, roomID uuid.UUID, actor Actor, payload map[string]any) {
	t.Helper()
	ctx := context.Background()
	if _, err := svc.Apply(ctx, roomID, actor, ChannelStage, "set", json.RawMessage(`{"kind":"watch"}`), true); err != nil {
		t.Fatalf("stage set watch: %v", err)
	}
	if _, err := svc.Apply(ctx, roomID, actor, ChannelStage, "source.set", mustRaw(t, payload), true); err != nil {
		t.Fatalf("source.set: %v", err)
	}
	if err := svc.MarkReady(ctx, roomID, actor, ChannelStage); err != nil {
		t.Fatalf("mark ready: %v", err)
	}
	*now += 1000
}

func TestWatchAutoNextFollowsFolderOrder(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	fileA, fileB, fileC := uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {
			FileID: fileB.String(), URL: "https://www.hongguo.com/drama/hg-1001?episode=ep-2",
			Title: "重生之神医 第2集", Duration: 150, Source: "hongguo",
			HongguoDramaID: "hg-1001", HongguoEpisodeID: "ep-2",
		},
		fileB: {
			FileID: fileC.String(), URL: "https://www.bilibili.com/video/BV1xx411c7mD",
			Title: "第3集", Duration: 300, Direct: true, Source: "bilibili",
			BVid: "BV1xx411c7mD", Cid: 456, StorageType: "jellyfin",
		},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/ep1.mp4", "kind": "vod", "title": "第1集", "duration": 120,
		"fileId": fileA.String(),
	})

	seqBefore := hub.CurrentSeq(roomID)
	// Any member may report ended; auto-next starts the next item at 0.
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "ended", nil, false); err != nil {
		t.Fatalf("ended: %v", err)
	}
	if seq := hub.CurrentSeq(roomID); seq != seqBefore+1 {
		t.Fatalf("auto-next published %d events, want 1", seq-seqBefore)
	}
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileB.String() || st.Source.Source != "hongguo" || st.Source.DramaID != "hg-1001" ||
		st.Source.EpisodeID != "ep-2" || st.Source.Title != "重生之神医 第2集" || st.Source.Duration != 150 {
		t.Fatalf("auto-next source = %+v", st.Source)
	}
	if !st.Source.AutoNext || st.AutoNextSkipped {
		t.Fatalf("auto-next flags: autoNext=%v skipped=%v", st.Source.AutoNext, st.AutoNextSkipped)
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.Pos != 0 {
		t.Fatalf("auto-next playback = %+v", st.Playback)
	}
	if st.Playback.Anchor.ServerTime != *now+3000 {
		t.Fatalf("auto-next anchor serverTime = %d, want gated %d", st.Playback.Anchor.ServerTime, *now+3000)
	}

	// A duplicate ended from another client while the new source is still in
	// its start gate must not skip ahead.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatalf("duplicate ended: %v", err)
	}
	if seq := hub.CurrentSeq(roomID); seq != seqBefore+1 {
		t.Fatalf("duplicate ended advanced seq: %d", seq)
	}
	if got := watchStateOf(t, svc, roomID).Source.FileID; got != fileB.String() {
		t.Fatalf("duplicate ended changed source to %s", got)
	}
	if resolver.callCount() != 1 {
		t.Fatalf("resolver calls after duplicate = %d, want 1", resolver.callCount())
	}

	// Let B start, then finish it: moves to C with bilibili/storage metadata.
	if err := svc.MarkReady(ctx, roomID, alice, ChannelStage); err != nil {
		t.Fatal(err)
	}
	*now += 1000
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "ended", nil, false); err != nil {
		t.Fatalf("ended B: %v", err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || st.Source.Source != "bilibili" || st.Source.BVid != "BV1xx411c7mD" ||
		st.Source.Cid != 456 || st.Source.StorageType != "jellyfin" || !st.Source.Direct || !st.Source.AutoNext {
		t.Fatalf("second auto-next source = %+v", st.Source)
	}
	if st.Source.DramaID != "" || st.Source.EpisodeID != "" || st.Playback.Status != StatusPlaying {
		t.Fatalf("second auto-next state = %+v", st)
	}

	// C has no next sibling: ended leaves it idle (no wrap-around).
	if err := svc.MarkReady(ctx, roomID, alice, ChannelStage); err != nil {
		t.Fatal(err)
	}
	*now += 1000
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatalf("ended C: %v", err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || st.Playback.Status != StatusIdle {
		t.Fatalf("end of folder state = %+v", st)
	}
	if resolver.callCount() != 3 {
		t.Fatalf("resolver calls = %d, want 3", resolver.callCount())
	}
}

func TestWatchAutoNextConcurrentEndedDoesNotChain(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	fileA, fileB, fileC := uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B", Duration: 100},
		fileB: {FileID: fileC.String(), URL: "https://example.com/c.mp4", Title: "C", Duration: 100},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "title": "A", "duration": 100, "fileId": fileA.String(),
	})
	seqBefore := hub.CurrentSeq(roomID)

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
				t.Errorf("concurrent ended: %v", err)
			}
		}()
	}
	wg.Wait()

	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileB.String() {
		t.Fatalf("source = %s, want B (%s)", st.Source.FileID, fileB)
	}
	if resolver.callCount() != 1 {
		t.Fatalf("resolver calls = %d, want 1", resolver.callCount())
	}
	if seq := hub.CurrentSeq(roomID); seq != seqBefore+1 {
		t.Fatalf("published %d events, want 1", seq-seqBefore)
	}
}

func TestWatchAutoNextGuardsFileIDKindAndPlaying(t *testing.T) {
	ctx := context.Background()

	t.Run("no fileId does not auto-next", func(t *testing.T) {
		roomID := uuid.New()
		alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
		resolver := &fakeWatchNext{}
		svc, hub, now := newAutoNextService(t, resolver)
		_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
		startWatchFile(t, svc, now, roomID, alice, map[string]any{
			"url": "https://example.com/a.mp4", "kind": "vod", "title": "A", "duration": 100,
		})
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
			t.Fatal(err)
		}
		if st := watchStateOf(t, svc, roomID); st.Playback.Status != StatusIdle {
			t.Fatalf("status = %q, want idle", st.Playback.Status)
		}
		if resolver.callCount() != 0 {
			t.Fatalf("resolver called %d times without fileId", resolver.callCount())
		}
	})

	t.Run("live never auto-nexts", func(t *testing.T) {
		roomID := uuid.New()
		alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
		fileA := uuid.New()
		resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
			fileA: {FileID: uuid.NewString(), URL: "https://example.com/b.mp4", Title: "B"},
		}}
		svc, hub, now := newAutoNextService(t, resolver)
		_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
		startWatchFile(t, svc, now, roomID, alice, map[string]any{
			"url": "https://example.com/live.m3u8", "kind": "live", "fileId": fileA.String(),
		})
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
			t.Fatal(err)
		}
		st := watchStateOf(t, svc, roomID)
		if st.Playback.Status != StatusPlaying || st.Source.Kind != "live" || resolver.callCount() != 0 {
			t.Fatalf("live ended changed state=%+v calls=%d", st, resolver.callCount())
		}
	})

	t.Run("paused ended stops without auto-next", func(t *testing.T) {
		roomID := uuid.New()
		alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
		fileA := uuid.New()
		resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
			fileA: {FileID: uuid.NewString(), URL: "https://example.com/b.mp4", Title: "B"},
		}}
		svc, hub, now := newAutoNextService(t, resolver)
		_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
		startWatchFile(t, svc, now, roomID, alice, map[string]any{
			"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
		})
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "pause", nil, true); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
			t.Fatal(err)
		}
		st := watchStateOf(t, svc, roomID)
		if st.Playback.Status != StatusIdle || st.Source.FileID != fileA.String() || resolver.callCount() != 0 {
			t.Fatalf("paused ended state=%+v calls=%d", st, resolver.callCount())
		}
	})

	t.Run("ended during start gate is ignored after manual switch", func(t *testing.T) {
		roomID := uuid.New()
		alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
		resolver := &fakeWatchNext{}
		svc, hub, _ := newAutoNextService(t, resolver)
		_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"watch"}`), true); err != nil {
			t.Fatal(err)
		}
		// Manual source.set without fileId: still in its start gate.
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "source.set", mustRaw(t, map[string]any{
			"url": "https://example.com/new.mp4", "kind": "vod",
		}), true); err != nil {
			t.Fatal(err)
		}
		seqBefore := hub.CurrentSeq(roomID)
		// Stale ended from the previous content must not stop the new source.
		if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
			t.Fatal(err)
		}
		if hub.CurrentSeq(roomID) != seqBefore {
			t.Fatal("stale ended during gate published an event")
		}
		st := watchStateOf(t, svc, roomID)
		if st.Source.URL != "https://example.com/new.mp4" || st.Playback.Status != StatusPlaying {
			t.Fatalf("state after stale ended = %+v", st)
		}
		if resolver.callCount() != 0 {
			t.Fatalf("resolver called %d times", resolver.callCount())
		}
	})
}

func TestWatchAutoNextFailureSkipsAtMostOnce(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	fileA, fileB, fileC := uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B", Duration: 100},
		fileB: {FileID: fileC.String(), URL: "https://example.com/c.mp4", Title: "C", Duration: 100},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "title": "A", "duration": 100, "fileId": fileA.String(),
	})
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}
	if got := watchStateOf(t, svc, roomID).Source.FileID; got != fileB.String() {
		t.Fatalf("after ended source = %s, want B", got)
	}

	// Failure of the auto-advanced item B skips once to C.
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileB.String()}), false); err != nil {
		t.Fatalf("autoNext.failed B: %v", err)
	}
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || !st.AutoNextSkipped || !st.Source.AutoNext || st.Playback.Status != StatusPlaying {
		t.Fatalf("skipped state = %+v", st)
	}
	if resolver.callCount() != 2 {
		t.Fatalf("resolver calls = %d, want 2", resolver.callCount())
	}

	// A stale failure report for B does not affect C.
	seqBefore := hub.CurrentSeq(roomID)
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileB.String()}), false); err != nil {
		t.Fatalf("stale autoNext.failed: %v", err)
	}
	if hub.CurrentSeq(roomID) != seqBefore || watchStateOf(t, svc, roomID).Source.FileID != fileC.String() {
		t.Fatal("stale failure report changed state")
	}

	// Without an attributed fileId, another failure cannot skip again.
	seqBefore = hub.CurrentSeq(roomID)
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "autoNext.failed", nil, false); err == nil {
		t.Fatal("exhausted chain should reject unattributed failure")
	} else {
		assertUserErr(t, err, "auto_next_exhausted")
	}
	if hub.CurrentSeq(roomID) != seqBefore || watchStateOf(t, svc, roomID).Source.FileID != fileC.String() {
		t.Fatal("exhausted failure changed state")
	}

	// A failure attributed to C after the quota was used also returns
	// auto_next_exhausted and leaves the state untouched (no further advance).
	seqBefore = hub.CurrentSeq(roomID)
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileC.String()}), false); err == nil {
		t.Fatal("attributed failure on skipped chain should be rejected")
	} else {
		assertUserErr(t, err, "auto_next_exhausted")
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || st.Playback.Status != StatusPlaying || !st.AutoNextSkipped {
		t.Fatalf("state after exhausted failure = %+v", st)
	}
	if hub.CurrentSeq(roomID) != seqBefore {
		t.Fatal("exhausted failure published an event")
	}
	if resolver.callCount() != 2 {
		t.Fatalf("resolver calls = %d, want 2", resolver.callCount())
	}
}

func TestWatchAutoNextFailureConcurrentSkipsOnce(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	fileA, fileB, fileC := uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B", Duration: 100},
		fileB: {FileID: fileC.String(), URL: "https://example.com/c.mp4", Title: "C", Duration: 100},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
	})
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}
	payload := mustRaw(t, map[string]any{"fileId": fileB.String()})
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		actor := alice
		if i%2 == 1 {
			actor = bob
		}
		wg.Add(1)
		go func(actor Actor) {
			defer wg.Done()
			if _, err := svc.Apply(ctx, roomID, actor, ChannelStage, "autoNext.failed", payload, false); err != nil {
				t.Errorf("concurrent autoNext.failed: %v", err)
			}
		}(actor)
	}
	wg.Wait()
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || !st.AutoNextSkipped {
		t.Fatalf("state after concurrent failures = %+v", st)
	}
	// A for ended, B for the single skip; stale reports for B are ignored.
	if resolver.callCount() != 2 {
		t.Fatalf("resolver calls = %d, want 2", resolver.callCount())
	}
}

func TestWatchAutoNextFailedOnNonWatchActivity(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	svc, _, _ := newAutoNextService(t, &fakeWatchNext{})
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"screen"}`), true); err != nil {
		t.Fatalf("stage set screen: %v", err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", nil, false); err == nil {
		t.Fatal("autoNext.failed on non-watch activity should fail")
	} else {
		assertUserErr(t, err, "no_activity")
	}
}

func TestWatchAutoNextFailureWithoutNextStops(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	fileA, fileB := uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B", Duration: 100},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
	})
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}
	// B fails and there is no C: keep source B, stop idle, mark skipped.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileB.String()}), false); err != nil {
		t.Fatalf("autoNext.failed B: %v", err)
	}
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileB.String() || st.Playback.Status != StatusIdle || !st.AutoNextSkipped {
		t.Fatalf("no-next failure state = %+v", st)
	}
}

func TestWatchAutoNextManualSourceSetResetsChain(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	fileA, fileB, fileC, fileD, fileE := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B"},
		fileB: {FileID: fileC.String(), URL: "https://example.com/c.mp4", Title: "C"},
		fileD: {FileID: fileE.String(), URL: "https://example.com/e.mp4", Title: "E"},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
	})
	_, _ = svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false)
	_, _ = svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileB.String()}), false)
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || !st.AutoNextSkipped {
		t.Fatalf("precondition state = %+v", st)
	}

	// Manual source.set clears the auto-next flags and skip budget.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "source.set", mustRaw(t, map[string]any{
		"url": "https://example.com/d.mp4", "kind": "vod", "fileId": fileD.String(),
	}), true); err != nil {
		t.Fatalf("manual source.set: %v", err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileD.String() || st.Source.AutoNext || st.AutoNextSkipped {
		t.Fatalf("manual source state = %+v", st)
	}
	if err := svc.MarkReady(ctx, roomID, alice, ChannelStage); err != nil {
		t.Fatal(err)
	}
	*now += 1000
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileE.String() || st.AutoNextSkipped || !st.Source.AutoNext {
		t.Fatalf("auto-next after reset = %+v", st)
	}
}

func TestWatchAutoNextFailedRequiresAutoNext(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	svc, hub, now := newAutoNextService(t, &fakeWatchNext{})
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": uuid.NewString(),
	})
	// A stale report for a different file id is ignored even on a manual source.
	seqBefore := hub.CurrentSeq(roomID)
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": uuid.NewString()}), false); err != nil {
		t.Fatalf("stale autoNext.failed: %v", err)
	}
	if hub.CurrentSeq(roomID) != seqBefore {
		t.Fatal("stale report changed state")
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", nil, false); err == nil {
		t.Fatal("autoNext.failed on manual source should fail")
	} else {
		assertUserErr(t, err, "no_auto_next")
	}
	if st := watchStateOf(t, svc, roomID); st.Playback.Status != StatusPlaying {
		t.Fatalf("state changed on rejected action: %+v", st)
	}
}

func TestWatchAutoNextSkipQuotaResetsAfterNaturalEnd(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	fileA, fileB, fileC, fileD, fileE := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {FileID: fileB.String(), URL: "https://example.com/b.mp4", Title: "B"},
		fileB: {FileID: fileC.String(), URL: "https://example.com/c.mp4", Title: "C"},
		fileC: {FileID: fileD.String(), URL: "https://example.com/d.mp4", Title: "D"},
		fileD: {FileID: fileE.String(), URL: "https://example.com/e.mp4", Title: "E"},
	}}
	svc, hub, now := newAutoNextService(t, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
	})
	// A ends -> B; B fails -> skip to C (quota used).
	_, _ = svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false)
	_, _ = svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileB.String()}), false)
	st := watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileC.String() || !st.AutoNextSkipped {
		t.Fatalf("after skip = %+v", st)
	}
	// C plays to its natural end: the next auto-next starts a fresh chain.
	if err := svc.MarkReady(ctx, roomID, alice, ChannelStage); err != nil {
		t.Fatal(err)
	}
	*now += 1000
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileD.String() || st.AutoNextSkipped || !st.Source.AutoNext {
		t.Fatalf("after natural end = %+v", st)
	}
	// D fails: the reset quota allows one more skip to E.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "autoNext.failed", mustRaw(t, map[string]any{"fileId": fileD.String()}), false); err != nil {
		t.Fatalf("autoNext.failed D: %v", err)
	}
	st = watchStateOf(t, svc, roomID)
	if st.Source.FileID != fileE.String() || !st.AutoNextSkipped {
		t.Fatalf("after second skip = %+v", st)
	}
}

func TestWatchAutoNextStatePersistsInSnapshot(t *testing.T) {
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	fileA, fileB := uuid.New(), uuid.New()
	resolver := &fakeWatchNext{next: map[uuid.UUID]*WatchNextSource{
		fileA: {
			FileID: fileB.String(), URL: "https://www.hongguo.com/drama/hg-1001?episode=ep-2",
			Title: "第2集", Duration: 150, Source: "hongguo", HongguoDramaID: "hg-1001", HongguoEpisodeID: "ep-2",
		},
	}}
	store := newMemStore()
	svc, hub, now := newAutoNextServiceWithStore(t, store, resolver)
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	startWatchFile(t, svc, now, roomID, alice, map[string]any{
		"url": "https://example.com/a.mp4", "kind": "vod", "fileId": fileA.String(),
	})
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "ended", nil, false); err != nil {
		t.Fatal(err)
	}

	restored, _, _ := newAutoNextServiceWithStore(t, store, resolver)
	st := watchStateOf(t, restored, roomID)
	if st.Source.FileID != fileB.String() || !st.Source.AutoNext || st.Source.Source != "hongguo" ||
		st.Source.DramaID != "hg-1001" || st.Source.EpisodeID != "ep-2" || st.Playback.Status != StatusPlaying {
		t.Fatalf("restored auto-next state = %+v", st)
	}
}
