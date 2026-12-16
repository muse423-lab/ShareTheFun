package activity

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestScreenActivityOnePresenter(t *testing.T) {
	var act Activity = ScreenActivity{}
	state := act.NewState()

	next, err := apply(t, act, state, "start", map[string]any{"title": "桌面演示"}, 5000)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	st := next.(*ScreenState)
	if st.PresenterID != "u1" || st.PresenterName != "alice" || st.Title != "桌面演示" || st.StartedAt != 5000 {
		t.Fatalf("unexpected screen state: %+v", st)
	}

	// A second presenter is rejected while someone is sharing.
	if _, err := apply(t, act, next, "start", nil, 6000); err == nil {
		t.Fatal("second start should fail")
	} else {
		assertUserErr(t, err, "screen_busy")
	}

	// Stop clears the state; stopping again is a harmless no-op.
	stopped, err := apply(t, act, next, "stop", nil, 7000)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.(*ScreenState).PresenterID != "" {
		t.Fatalf("stop did not clear presenter: %+v", stopped)
	}
	if _, err := apply(t, act, stopped, "stop", nil, 8000); err != nil {
		t.Fatalf("second stop should be a no-op: %v", err)
	}
}

func TestServiceScreenCleanupWhenPresenterGoesOffline(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}

	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", json.RawMessage(`{"kind":"screen"}`), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "start", json.RawMessage(`{"title":"demo"}`), true); err != nil {
		t.Fatal(err)
	}
	stage, _ := svc.Snapshot(ctx, roomID)
	var ss ScreenState
	_ = json.Unmarshal(stage.State, &ss)
	if ss.PresenterID != alice.ID {
		t.Fatalf("presenter = %q", ss.PresenterID)
	}
	seqBefore := hub.CurrentSeq(roomID)

	// Offline event for a different user leaves the screen state untouched.
	svc.HandleUserOffline(ctx, roomID, uuid.NewString())
	stage, _ = svc.Snapshot(ctx, roomID)
	_ = json.Unmarshal(stage.State, &ss)
	if ss.PresenterID != alice.ID || hub.CurrentSeq(roomID) != seqBefore {
		t.Fatalf("unrelated offline changed state: %+v", ss)
	}

	// The presenter going offline resets the stage and broadcasts.
	svc.HandleUserOffline(ctx, roomID, alice.ID)
	stage, _ = svc.Snapshot(ctx, roomID)
	if stage.Kind != "" || string(stage.State) != "null" {
		t.Fatalf("stage not reset: %+v", stage)
	}
	if hub.CurrentSeq(roomID) != seqBefore+1 {
		t.Fatalf("expected broadcast event, seq=%d before=%d", hub.CurrentSeq(roomID), seqBefore)
	}
}

var _ = time.Second
