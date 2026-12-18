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

type memStore struct {
	mu     sync.Mutex
	states map[uuid.UUID][]byte
	seqs   map[uuid.UUID]int64
}

func newMemStore() *memStore {
	return &memStore{states: map[uuid.UUID][]byte{}, seqs: map[uuid.UUID]int64{}}
}

func (m *memStore) LoadRoomSnapshot(_ context.Context, roomID uuid.UUID) ([]byte, int64, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.states[roomID]
	return b, m.seqs[roomID], ok, nil
}

func (m *memStore) SaveRoomSnapshot(_ context.Context, roomID uuid.UUID, seq int64, state []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.states[roomID] = append([]byte(nil), state...)
	m.seqs[roomID] = seq
	return nil
}

func newTestService(store SnapshotStore) (*Service, *realtime.Hub) {
	hub := realtime.NewHub(slog.New(slog.NewTextHandler(io.Discard, nil)))
	svc := NewService(hub, store, nil)
	svc.SetClock(func() time.Time { return time.UnixMilli(50_000) })
	return svc, hub
}

func TestServiceDefaultsAndStageSwitch(t *testing.T) {
	svc, _ := newTestService(newMemStore())
	roomID := uuid.New()
	ctx := context.Background()

	stage, audio := svc.Snapshot(ctx, roomID)
	if stage.Kind != "" || string(stage.State) != "null" {
		t.Fatalf("default stage = %+v", stage)
	}
	if audio.Kind != KindListen {
		t.Fatalf("default audio kind = %q", audio.Kind)
	}
	var ls ListenState
	if err := json.Unmarshal(audio.State, &ls); err != nil || ls.CurrentIndex != -1 {
		t.Fatalf("default listen state = %s (%v)", audio.State, err)
	}

	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}

	// Non-controller cannot switch the stage.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"watch"}`), false); err == nil {
		t.Fatal("non-controller stage.set should fail")
	} else {
		assertUserErr(t, err, "forbidden")
	}

	// Controller starts watch.
	env, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"watch"}`), true)
	if err != nil {
		t.Fatalf("stage.set: %v", err)
	}
	if env.Kind != KindWatch || env.UpdatedBy != "alice" || env.UpdatedAt != 50_000 {
		t.Fatalf("stage envelope: %+v", env)
	}

	// Non-controller cannot control watch.
	if _, err := svc.Apply(ctx, roomID, Actor{ID: "u2", DisplayName: "bob"}, ChannelStage, "pause", nil, false); err == nil {
		assertUserErr(t, err, "forbidden")
	}
	// ended is allowed for any member.
	if _, err := svc.Apply(ctx, roomID, Actor{ID: "u2", DisplayName: "bob"}, ChannelStage, "ended", nil, false); err != nil {
		t.Fatalf("ended should be allowed for members: %v", err)
	}

	// Unknown activity rejected.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"nope"}`), true); err == nil {
		assertUserErr(t, err, "unknown_activity")
	}

	// Stage switch to idle clears state.
	env, err = svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":""}`), true)
	if err != nil {
		t.Fatal(err)
	}
	if env.Kind != "" || string(env.State) != "null" {
		t.Fatalf("idle envelope: %+v", env)
	}
}

func TestServicePersistsAndRestoresSnapshot(t *testing.T) {
	store := newMemStore()
	svc, hub := newTestService(store)
	roomID := uuid.New()
	ctx := context.Background()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}

	// Start watch and add queue tracks to the background audio channel.
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"watch"}`), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "source.set", json.RawMessage(`{"url":"https://example.com/a.mp4","kind":"vod","title":"影片"}`), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add", json.RawMessage(`{"title":"Song","url":"https://example.com/a.mp3"}`), true); err != nil {
		t.Fatal(err)
	}

	if _, ok := store.states[roomID]; !ok {
		t.Fatal("snapshot should have been persisted")
	}
	if seq := store.seqs[roomID]; seq != hub.CurrentSeq(roomID) || seq == 0 {
		t.Fatalf("persisted seq = %d, hub seq = %d", seq, hub.CurrentSeq(roomID))
	}

	// A fresh service (simulating a restart) restores both channels from the store.
	svc2, _ := newTestService(store)
	stage, audio := svc2.Snapshot(ctx, roomID)
	if stage.Kind != KindWatch || stage.UpdatedBy != "alice" {
		t.Fatalf("restored stage envelope: %+v", stage)
	}
	var ws WatchState
	if err := json.Unmarshal(stage.State, &ws); err != nil {
		t.Fatalf("restored watch state: %v", err)
	}
	if ws.Source.Title != "影片" || ws.Source.URL != "https://example.com/a.mp4" || ws.Playback.Status != StatusPlaying {
		t.Fatalf("restored watch state content: %+v", ws)
	}
	var ls ListenState
	if err := json.Unmarshal(audio.State, &ls); err != nil {
		t.Fatalf("restored listen state: %v", err)
	}
	if len(ls.Queue) != 1 || ls.Queue[0].Title != "Song" || ls.Playback.Status != StatusPlaying {
		t.Fatalf("restored listen state content: %+v", ls)
	}
}

func TestServicePublishesSequencedEvents(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	roomID := uuid.New()
	ctx := context.Background()
	client, _ := hub.Join(roomID, uuid.New())
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}

	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add", json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3"}`), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "pause", nil, true); err != nil {
		t.Fatal(err)
	}

	// Two activity.state envelopes with increasing seq should be queued.
	var seqs []int64
	for i := 0; i < 2; i++ {
		frame := <-client.Messages()
		var env realtime.Envelope
		if err := json.Unmarshal(frame, &env); err != nil {
			t.Fatal(err)
		}
		if env.Type != realtime.TypeActivityState {
			t.Fatalf("event type = %q", env.Type)
		}
		seqs = append(seqs, env.Seq)
	}
	if seqs[0] != 1 || seqs[1] != 2 {
		t.Fatalf("seqs = %v, want [1 2]", seqs)
	}
	if hub.CurrentSeq(roomID) != 2 {
		t.Fatalf("hub seq = %d", hub.CurrentSeq(roomID))
	}
}

func TestStartGateWaitsForOnlineMembers(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	svc.SetGateTiming(150*time.Millisecond, 3*time.Second)
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))
	_, _ = hub.Join(roomID, uuid.MustParse(bob.ID))

	// Adding the first track auto-plays and enters the ready gate at now+3000.
	env, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add",
		json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3"}`), true)
	if err != nil {
		t.Fatal(err)
	}
	var ls ListenState
	if err := json.Unmarshal(env.State, &ls); err != nil {
		t.Fatal(err)
	}
	if ls.Playback.Status != StatusPlaying || ls.Playback.Anchor.ServerTime != 53_000 {
		t.Fatalf("gated anchor = %+v, want playing parked at 53000", ls.Playback)
	}
	if seq := hub.CurrentSeq(roomID); seq != 1 {
		t.Fatalf("seq after queue.add = %d", seq)
	}

	// Only alice is ready: nothing new is published.
	if err := svc.MarkReady(ctx, roomID, alice, ChannelAudio); err != nil {
		t.Fatal(err)
	}
	if seq := hub.CurrentSeq(roomID); seq != 1 {
		t.Fatalf("seq advanced before everyone ready: %d", seq)
	}

	// Bob also ready: start is pulled in to now+150 and broadcast.
	if err := svc.MarkReady(ctx, roomID, bob, ChannelAudio); err != nil {
		t.Fatal(err)
	}
	if seq := hub.CurrentSeq(roomID); seq != 2 {
		t.Fatalf("seq after all ready = %d, want 2", seq)
	}
	_, audio := svc.Snapshot(ctx, roomID)
	ls = ListenState{}
	if err := json.Unmarshal(audio.State, &ls); err != nil {
		t.Fatal(err)
	}
	if ls.Playback.Anchor.ServerTime != 50_150 {
		t.Fatalf("accelerated start = %d, want 50150", ls.Playback.Anchor.ServerTime)
	}

	// Extra ready reports are no-ops.
	if err := svc.MarkReady(ctx, roomID, bob, ChannelAudio); err != nil {
		t.Fatal(err)
	}
	if seq := hub.CurrentSeq(roomID); seq != 2 {
		t.Fatalf("extra ready published: seq=%d", seq)
	}
}

func TestPauseDuringStartGateCancelsIt(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))

	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add",
		json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3"}`), true); err != nil {
		t.Fatal(err)
	}
	// Pause while the start is still parked in the future: freezes at pos 0.
	env, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "pause", nil, true)
	if err != nil {
		t.Fatalf("pause during gate: %v", err)
	}
	var ls ListenState
	if err := json.Unmarshal(env.State, &ls); err != nil {
		t.Fatal(err)
	}
	if ls.Playback.Status != StatusPaused || ls.Playback.Anchor.Pos != 0 || ls.Playback.Anchor.Rate != 0 {
		t.Fatalf("paused state = %+v", ls.Playback)
	}
	// Ready reports after cancel must not move the anchor.
	if err := svc.MarkReady(ctx, roomID, alice, ChannelAudio); err != nil {
		t.Fatal(err)
	}
	if seq := hub.CurrentSeq(roomID); seq != 2 {
		t.Fatalf("ready after cancel published an event: seq=%d", seq)
	}
}

func TestStartGateExpiresOnTimeout(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	svc.SetGateTiming(5*time.Millisecond, 25*time.Millisecond)
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))

	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add",
		json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3"}`), true); err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond) // let the real timer expire

	if err := svc.MarkReady(ctx, roomID, alice, ChannelAudio); err != nil {
		t.Fatal(err)
	}
	if seq := hub.CurrentSeq(roomID); seq != 1 {
		t.Fatalf("ready after timeout must be a no-op, seq=%d", seq)
	}
	_, audio := svc.Snapshot(ctx, roomID)
	var ls ListenState
	_ = json.Unmarshal(audio.State, &ls)
	if ls.Playback.Anchor.ServerTime != 50_025 {
		t.Fatalf("anchor after timeout = %d, want 50025", ls.Playback.Anchor.ServerTime)
	}
}

func TestNoGateOnResume(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	_, _ = hub.Join(roomID, uuid.MustParse(alice.ID))

	_, _ = svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add",
		json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3"}`), true)
	_, _ = svc.Apply(ctx, roomID, alice, ChannelAudio, "pause", nil, true)
	env, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "play", nil, true)
	if err != nil {
		t.Fatal(err)
	}
	var ls ListenState
	_ = json.Unmarshal(env.State, &ls)
	if ls.Playback.Status != StatusPlaying || ls.Playback.Anchor.ServerTime != 50_000 {
		t.Fatalf("resume should start immediately at now (50000), got %+v", ls.Playback)
	}
}

func TestEmptyRoomPausesPlayingMedia(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	aliceClient, _ := hub.Join(roomID, uuid.MustParse(alice.ID))
	bobClient, _ := hub.Join(roomID, uuid.MustParse(bob.ID))

	_, _ = svc.Apply(ctx, roomID, alice, ChannelAudio, "queue.add",
		json.RawMessage(`{"title":"A","url":"https://example.com/a.mp3","duration":180}`), true)
	if _, err := svc.Apply(ctx, roomID, alice, ChannelAudio, "play", nil, true); err != nil {
		t.Fatal(err)
	}

	// Another member is still online: Alice leaving does not pause playback.
	if last := hub.Leave(aliceClient); !last {
		t.Fatal("expected alice's last connection")
	}
	svc.HandleUserOffline(ctx, roomID, alice.ID)
	_, audio := svc.Snapshot(ctx, roomID)
	var ls ListenState
	_ = json.Unmarshal(audio.State, &ls)
	if ls.Playback.Status != StatusPlaying {
		t.Fatalf("playback must keep playing while someone is online: %+v", ls.Playback)
	}

	// Now the room is empty (last member left): playback freezes.
	seqBefore := hub.CurrentSeq(roomID)
	if last := hub.Leave(bobClient); !last {
		t.Fatal("expected bob's last connection")
	}
	svc.HandleUserOffline(ctx, roomID, bob.ID)
	_, audio = svc.Snapshot(ctx, roomID)
	_ = json.Unmarshal(audio.State, &ls)
	if ls.Playback.Status != StatusPaused {
		t.Fatalf("empty room should pause playback: %+v", ls.Playback)
	}
	if ls.Playback.Anchor.Rate != 0 {
		t.Fatalf("paused anchor rate = %v, want 0", ls.Playback.Anchor.Rate)
	}
	if hub.CurrentSeq(roomID) <= seqBefore {
		t.Fatalf("expected activity.state broadcast, seq=%d before=%d", hub.CurrentSeq(roomID), seqBefore)
	}
}
