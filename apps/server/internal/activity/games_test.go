package activity

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func applyActor(t *testing.T, act Activity, state any, name string, payload any, actorID, actorName string, isController bool, now int64) (any, error) {
	t.Helper()
	var raw json.RawMessage
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		raw = b
	}
	return act.Apply(state, Action{
		Name: name, Payload: raw, ActorID: actorID, ActorName: actorName,
		IsController: isController, Now: now,
	})
}

func TestGomokuSeatsTurnsAndWin(t *testing.T) {
	var act Activity = GomokuActivity{}
	state := act.NewState()

	// Move before anyone is seated.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 0, "c": 0}, "a", "alice", false, 1000); err == nil {
		t.Fatal("move should fail before game starts")
	} else {
		assertUserErr(t, err, "not_playing")
	}

	state, err := applyActor(t, act, state, "seat", map[string]string{"color": "black"}, "a", "alice", false, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if st := state.(*GomokuState); st.Status != "waiting" {
		t.Fatalf("status with one seat = %q", st.Status)
	}
	// Someone else cannot take the occupied seat.
	if _, err := applyActor(t, act, state, "seat", map[string]string{"color": "black"}, "b", "bob", false, 1100); err == nil {
		assertUserErr(t, err, "seat_taken")
	}
	state, err = applyActor(t, act, state, "seat", map[string]string{"color": "white"}, "b", "bob", false, 1200)
	if err != nil {
		t.Fatal(err)
	}
	st := state.(*GomokuState)
	if st.Status != "playing" || st.Turn != gomokuBlack || st.StartedAt != 1200 {
		t.Fatalf("two seats: %+v", st)
	}

	// Bob (white) cannot move first.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 7, "c": 7}, "b", "bob", false, 2000); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	// Alice (black) moves: (7,5)
	state, err = applyActor(t, act, state, "move", map[string]int{"r": 7, "c": 5}, "a", "alice", false, 2000)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*GomokuState)
	if st.Turn != gomokuWhite || st.MoveCount != 1 || st.LastMove == nil || st.LastMove.R != 7 {
		t.Fatalf("after first move: %+v", st)
	}
	// Cannot play on an occupied cell.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 7, "c": 5}, "b", "bob", false, 2100); err == nil {
		assertUserErr(t, err, "cell_taken")
	}
	// Out of bounds.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 15, "c": 0}, "b", "bob", false, 2100); err == nil {
		assertUserErr(t, err, "out_of_board")
	}

	// Continue: black builds row 7 columns 5..9, white plays row 0 columns 0..3.
	sequence := []struct {
		id   string
		name string
		r, c int
		now  int64
	}{
		{"b", "bob", 0, 0, 2200}, {"a", "alice", 7, 6, 2300},
		{"b", "bob", 0, 1, 2400}, {"a", "alice", 7, 7, 2500},
		{"b", "bob", 0, 2, 2600}, {"a", "alice", 7, 8, 2700},
		{"b", "bob", 0, 3, 2800}, {"a", "alice", 7, 9, 2900},
	}
	for _, mv := range sequence {
		state, err = applyActor(t, act, state, "move", map[string]int{"r": mv.r, "c": mv.c}, mv.id, mv.name, false, mv.now)
		if err != nil {
			t.Fatalf("move (%d,%d) by %s: %v", mv.r, mv.c, mv.name, err)
		}
	}
	st = state.(*GomokuState)
	if st.Status != "won" || st.Winner != gomokuBlack || len(st.WinningLine) != 5 {
		t.Fatalf("expected black win with 5-line, got status=%s winner=%d line=%v", st.Status, st.Winner, st.WinningLine)
	}
	// No moves after the game ended.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 1, "c": 1}, "b", "bob", false, 2900); err == nil {
		assertUserErr(t, err, "not_playing")
	}

	// Spectator cannot restart; seated player can.
	if _, err := applyActor(t, act, state, "restart", nil, "c", "carol", false, 3000); err == nil {
		assertUserErr(t, err, "forbidden")
	}
	state, err = applyActor(t, act, state, "restart", nil, "b", "bob", false, 3100)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*GomokuState)
	if st.Status != "playing" || st.MoveCount != 0 || st.Winner != 0 || st.Turn != gomokuBlack {
		t.Fatalf("after restart: %+v", st)
	}
	if st.Players["black"].UserID != "a" || st.Players["white"].UserID != "b" {
		t.Fatalf("plain restart must keep seats: %+v", st.Players)
	}

	// Swap-first restart exchanges the seated colors.
	state, err = applyActor(t, act, state, "restart", map[string]bool{"swap": true}, "b", "bob", false, 3150)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*GomokuState)
	if st.Players["black"].UserID != "b" || st.Players["white"].UserID != "a" {
		t.Fatalf("swap restart must exchange seats: %+v", st.Players)
	}
	if st.Status != "playing" || st.Turn != gomokuBlack || st.MoveCount != 0 {
		t.Fatalf("after swap restart: %+v", st)
	}
	// Now Bob (black) moves first; Alice (white) is rejected.
	if _, err := applyActor(t, act, state, "move", map[string]int{"r": 7, "c": 7}, "a", "alice", false, 3160); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	state, err = applyActor(t, act, state, "move", map[string]int{"r": 7, "c": 7}, "b", "bob", false, 3170)
	if err != nil {
		t.Fatal(err)
	}
	// Swap back to the original seats for the resign assertion below.
	state, err = applyActor(t, act, state, "restart", map[string]bool{"swap": true}, "b", "bob", false, 3180)
	if err != nil {
		t.Fatal(err)
	}

	// Resign gives the win to the opponent.
	state, err = applyActor(t, act, state, "resign", nil, "b", "bob", false, 3200)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*GomokuState)
	if st.Status != "won" || st.Winner != gomokuBlack {
		t.Fatalf("after resign: %+v", st)
	}
}

func TestDrawRoundFlowAndSecretWord(t *testing.T) {
	var act Activity = DrawActivity{}
	state := act.NewState()

	state, _ = applyActor(t, act, state, "join", nil, "a", "alice", false, 1000)
	state, _ = applyActor(t, act, state, "join", nil, "b", "bob", false, 1100)
	// join is idempotent
	state, _ = applyActor(t, act, state, "join", nil, "a", "alice", false, 1200)
	if len(state.(*DrawState).Players) != 2 {
		t.Fatalf("players = %+v", state.(*DrawState).Players)
	}
	// Non-controller cannot start.
	if _, err := applyActor(t, act, state, "start", nil, "b", "bob", false, 1300); err == nil {
		assertUserErr(t, err, "forbidden")
	}
	state, err := applyActor(t, act, state, "start", nil, "a", "alice", true, 2000)
	if err != nil {
		t.Fatal(err)
	}
	st := state.(*DrawState)
	if st.Phase != DrawPhaseChoosing || st.Round != 1 || st.DrawerID != "a" || len(st.candidates) != 3 {
		t.Fatalf("after start: phase=%s round=%d drawer=%s candidates=%d", st.Phase, st.Round, st.DrawerID, len(st.candidates))
	}
	// Private candidates only for the drawer.
	priv := act.(PrivateStateProvider).PrivateState(st)
	if _, ok := priv["a"]; !ok {
		t.Fatal("drawer should receive candidates privately")
	}
	if _, leaked := priv["b"]; leaked {
		t.Fatal("non-drawer must not receive private payload")
	}

	// Only the drawer can choose, and only from the candidates.
	if _, err := applyActor(t, act, state, "choose", map[string]string{"word": st.candidates[0]}, "b", "bob", false, 2100); err == nil {
		assertUserErr(t, err, "not_drawer")
	}
	if _, err := applyActor(t, act, state, "choose", map[string]string{"word": "不存在的词"}, "a", "alice", false, 2100); err == nil {
		assertUserErr(t, err, "invalid_word")
	}
	word := st.candidates[0]
	state, err = applyActor(t, act, state, "choose", map[string]string{"word": word}, "a", "alice", false, 2200)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*DrawState)
	if st.Phase != DrawPhaseDrawing || st.EndsAt != 2200+DrawRoundMs || st.WordMask == "" {
		t.Fatalf("after choose: phase=%s endsAt=%d mask=%q", st.Phase, st.EndsAt, st.WordMask)
	}
	// The public state JSON must never contain the secret word.
	publicJSON, _ := json.Marshal(st)
	if st.RevealedWord == "" && strings.Contains(string(publicJSON), word) {
		t.Fatalf("public state leaked the secret word %q: %s", word, publicJSON)
	}
	priv = act.(PrivateStateProvider).PrivateState(st)
	if data, ok := priv["a"].(map[string]any); !ok || data["word"] != word {
		t.Fatalf("drawer private word payload: %+v", priv)
	}

	// Only the drawer may draw.
	if _, err := applyActor(t, act, state, "stroke", map[string]any{"points": [][2]int{{1, 1}}, "color": "#3b2328", "width": 6}, "b", "bob", false, 2300); err == nil {
		assertUserErr(t, err, "not_drawer")
	}
	state, err = applyActor(t, act, state, "stroke", map[string]any{"points": [][2]int{{10, 10}, {20, 20}}, "color": "#ff7a59", "width": 8}, "a", "alice", false, 2300)
	if err != nil {
		t.Fatal(err)
	}
	state, _ = applyActor(t, act, state, "stroke", map[string]any{"points": [][2]int{{30, 30}}, "color": "#3b2328", "width": 4}, "a", "alice", false, 2400)
	if len(state.(*DrawState).Strokes) != 2 {
		t.Fatalf("strokes = %d", len(state.(*DrawState).Strokes))
	}
	state, err = applyActor(t, act, state, "undo", nil, "a", "alice", false, 2500)
	if err != nil || len(state.(*DrawState).Strokes) != 1 {
		t.Fatalf("undo: %v strokes=%d", err, len(state.(*DrawState).Strokes))
	}

	// Guessing rules.
	if _, err := applyActor(t, act, state, "guess", map[string]string{"text": word}, "a", "alice", false, 2600); err == nil {
		assertUserErr(t, err, "drawer_cannot_guess")
	}
	if _, err := applyActor(t, act, state, "guess", map[string]string{"text": word}, "c", "carol", false, 2600); err == nil {
		assertUserErr(t, err, "not_joined")
	}
	if _, err := applyActor(t, act, state, "guess", map[string]string{"text": "肯定不对"}, "b", "bob", false, 2600); err == nil {
		assertUserErr(t, err, "wrong_guess")
	}
	// Bob guesses correctly 10s in: 100 + 80 remaining seconds = 180; drawer +50.
	state, err = applyActor(t, act, state, "guess", map[string]string{"text": word}, "b", "bob", false, 12_200)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*DrawState)
	if st.Scores["b"] != 180 || st.Scores["a"] != 50 {
		t.Fatalf("scores after correct guess: %+v", st.Scores)
	}
	// All non-drawers guessed -> round ends and reveals the word.
	if st.Phase != DrawPhaseRoundEnd || st.RevealedWord != word || len(st.Guessed) != 1 {
		t.Fatalf("after all guessed: phase=%s revealed=%q guessed=%v", st.Phase, st.RevealedWord, st.Guessed)
	}

	// Next round: drawer rotates to bob.
	if _, err := applyActor(t, act, state, "next", nil, "b", "bob", false, 13_000); err == nil {
		assertUserErr(t, err, "forbidden")
	}
	state, _ = applyActor(t, act, state, "next", nil, "a", "alice", true, 13_000)
	st = state.(*DrawState)
	if st.Phase != DrawPhaseChoosing || st.Round != 2 || st.DrawerID != "b" {
		t.Fatalf("round 2: phase=%s round=%d drawer=%s", st.Phase, st.Round, st.DrawerID)
	}
	state, _ = applyActor(t, act, state, "choose", map[string]string{"word": st.candidates[1]}, "b", "bob", false, 13_100)
	// Timeout before deadline is a no-op.
	state, _ = applyActor(t, act, state, "timeout", nil, "a", "alice", false, 13_200)
	if state.(*DrawState).Phase != DrawPhaseDrawing {
		t.Fatal("early timeout must not end the round")
	}
	state, _ = applyActor(t, act, state, "timeout", nil, "a", "alice", false, 13_100+DrawRoundMs)
	if st := state.(*DrawState); st.Phase != DrawPhaseRoundEnd || st.RevealedWord == "" {
		t.Fatalf("timeout should end round: %+v", st.Phase)
	}

	// Round 3 then finish.
	state, _ = applyActor(t, act, state, "next", nil, "a", "alice", true, 14_000)
	st = state.(*DrawState)
	if st.Round != 3 || st.DrawerID != "a" {
		t.Fatalf("round 3: %+v", st)
	}
	state, _ = applyActor(t, act, state, "choose", map[string]string{"word": st.candidates[0]}, "a", "alice", false, 14_100)
	state, _ = applyActor(t, act, state, "guess", map[string]string{"text": st.word}, "b", "bob", false, 15_000)
	state, _ = applyActor(t, act, state, "next", nil, "a", "alice", true, 16_000)
	st = state.(*DrawState)
	if st.Phase != DrawPhaseEnded {
		t.Fatalf("expected ended after final round, got %s", st.Phase)
	}
	// Can start a fresh game from ended, scores reset.
	state, err = applyActor(t, act, state, "start", nil, "a", "alice", true, 17_000)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*DrawState)
	if st.Phase != DrawPhaseChoosing || st.Round != 1 || st.Scores["b"] != 0 {
		t.Fatalf("restart from ended: %+v", st)
	}
}

func TestServiceDeliversDrawWordPrivately(t *testing.T) {
	svc, hub := newTestService(newMemStore())
	ctx := context.Background()
	roomID := uuid.New()
	alice := Actor{ID: uuid.NewString(), DisplayName: "alice"}
	bob := Actor{ID: uuid.NewString(), DisplayName: "bob"}
	aliceClient, _ := hub.Join(roomID, uuid.MustParse(alice.ID))
	bobClient, _ := hub.Join(roomID, uuid.MustParse(bob.ID))

	raw := func(name string, payload any) json.RawMessage {
		b, _ := json.Marshal(payload)
		return b
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "set", raw("", map[string]string{"kind": "draw"}), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "join", nil, false); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Apply(ctx, roomID, bob, ChannelStage, "join", nil, false); err != nil {
		t.Fatal(err)
	}
	// Drain queued events so far.
	drain := func(c *realtimeClientAlias) {}
	_ = drain
	for len(aliceClient.Messages()) > 0 {
		<-aliceClient.Messages()
	}
	for len(bobClient.Messages()) > 0 {
		<-bobClient.Messages()
	}

	if _, err := svc.Apply(ctx, roomID, alice, ChannelStage, "start", nil, true); err != nil {
		t.Fatal(err)
	}

	// Alice (drawer) receives both activity.state and activity.private; bob only state.
	foundPrivateAlice := false
	for frame := range drainChannel(aliceClient) {
		if frame == "activity.private" {
			foundPrivateAlice = true
		}
	}
	foundPrivateBob := false
	for frame := range drainChannel(bobClient) {
		if frame == "activity.private" {
			foundPrivateBob = true
		}
	}
	if !foundPrivateAlice {
		t.Fatal("drawer should receive activity.private with candidates")
	}
	if foundPrivateBob {
		t.Fatal("non-drawer must not receive activity.private")
	}
}

type realtimeClientAlias = struct{}

// drainChannel reads currently queued envelopes without blocking.
func drainChannel[T interface{ Messages() <-chan []byte }](client T) <-chan string {
	out := make(chan string, 16)
	ch := client.Messages()
	for {
		select {
		case frame := <-ch:
			var env struct {
				Type string `json:"type"`
			}
			_ = json.Unmarshal(frame, &env)
			out <- env.Type
		default:
			close(out)
			return out
		}
	}
}
