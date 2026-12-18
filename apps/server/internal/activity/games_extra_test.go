package activity

import (
	"reflect"
	"testing"
)

func TestXiangqiRulesAndWin(t *testing.T) {
	var act Activity = XiangqiActivity{}
	state := act.NewState()
	state, err := applyActor(t, act, state, "seat", map[string]string{"color": "red"}, "a", "alice", false, 1000)
	if err != nil {
		t.Fatal(err)
	}
	// Cannot change seats after the game starts.
	state, err = applyActor(t, act, state, "seat", map[string]string{"color": "black"}, "b", "bob", false, 1100)
	if err != nil {
		t.Fatal(err)
	}
	st := state.(*XiangqiState)
	if st.Status != "playing" || st.Turn != xqRed {
		t.Fatalf("after seats: %+v", st)
	}
	if _, err := applyActor(t, act, state, "seat", map[string]string{"color": "black"}, "c", "carol", false, 1150); err == nil {
		assertUserErr(t, err, "seat_locked")
	}

	// Black cannot move first.
	if _, err := applyActor(t, act, state, "move", map[string]int{"fromR": 0, "fromC": 0, "toR": 1, "toC": 0}, "b", "bob", false, 1200); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	// Red cannon moves horizontally then black horse moves.
	state, err = applyActor(t, act, state, "move", map[string]int{"fromR": 7, "fromC": 1, "toR": 7, "toC": 4}, "a", "alice", false, 1300)
	if err != nil {
		t.Fatalf("cannon move: %v", err)
	}
	// Red cannot move twice in a row.
	if _, err := applyActor(t, act, state, "move", map[string]int{"fromR": 7, "fromC": 4, "toR": 7, "toC": 1}, "a", "alice", false, 1350); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	state, err = applyActor(t, act, state, "move", map[string]int{"fromR": 0, "fromC": 1, "toR": 2, "toC": 2}, "b", "bob", false, 1400)
	if err != nil {
		t.Fatalf("horse move: %v", err)
	}
	// Cannon cannot capture without a screen.
	if _, err := applyActor(t, act, state, "move", map[string]int{"fromR": 7, "fromC": 4, "toR": 0, "toC": 4}, "a", "alice", false, 1500); err == nil {
		assertUserErr(t, err, "invalid_move")
	}

	// Flying general: moving into the opposing general's open file is illegal.
	st = state.(*XiangqiState)
	st.Board = xiangqiInitialBoard()
	// Clear the board except two generals.
	var emptyBoard [XiangqiRows][XiangqiCols]int
	emptyBoard[0][4] = -xqGeneral
	emptyBoard[9][3] = xqGeneral
	st.Board = emptyBoard
	st.Turn = xqRed
	if _, err := applyActor(t, act, state, "move", map[string]int{"fromR": 9, "fromC": 3, "toR": 9, "toC": 4}, "a", "alice", false, 2000); err == nil {
		assertUserErr(t, err, "self_check")
	}

	// Capturing the opposing general wins immediately.
	emptyBoard = [XiangqiRows][XiangqiCols]int{}
	emptyBoard[0][4] = -xqGeneral
	emptyBoard[9][4] = xqGeneral
	emptyBoard[0][0] = xqChariot
	st.Board = emptyBoard
	st.Turn = xqRed
	st.Status = "playing"
	state, err = applyActor(t, act, state, "move", map[string]int{"fromR": 0, "fromC": 0, "toR": 0, "toC": 4}, "a", "alice", false, 2100)
	if err != nil {
		t.Fatalf("capture general: %v", err)
	}
	st = state.(*XiangqiState)
	if st.Status != "won" || st.Winner != xqRed || st.WinReason != "capture" {
		t.Fatalf("after capture: %+v", st)
	}
	if _, err := applyActor(t, act, state, "move", map[string]int{"fromR": 9, "fromC": 4, "toR": 8, "toC": 4}, "b", "bob", false, 2200); err == nil {
		assertUserErr(t, err, "not_playing")
	}

	// Restart with swap exchanges seats.
	state, err = applyActor(t, act, state, "restart", map[string]bool{"swap": true}, "b", "bob", false, 2300)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*XiangqiState)
	if st.Players["red"].UserID != "b" || st.Players["black"].UserID != "a" {
		t.Fatalf("swap restart seats: %+v", st.Players)
	}
	if st.Status != "playing" || st.MoveCount != 0 || st.Winner != 0 {
		t.Fatalf("restart state: %+v", st)
	}
}

func TestWeiqiCaptureSuicideKoAndScore(t *testing.T) {
	var act Activity = WeiqiActivity{}
	state := act.NewState()
	if st := state.(*WeiqiState); st.Size != 9 || len(st.Board) != 9 {
		t.Fatalf("unexpected initial board: %+v", st)
	}
	state, _ = applyActor(t, act, state, "seat", map[string]string{"color": "black"}, "a", "alice", false, 1000)
	state, _ = applyActor(t, act, state, "seat", map[string]string{"color": "white"}, "b", "bob", false, 1100)

	// Resize to 13 before any move.
	state, err := applyActor(t, act, state, "size", map[string]int{"size": 13}, "a", "alice", false, 1150)
	if err != nil {
		t.Fatal(err)
	}
	if st := state.(*WeiqiState); st.Size != 13 || len(st.Board) != 13 {
		t.Fatalf("size change failed: %+v", st)
	}
	// Back to 9 for a small capture test.
	state, err = applyActor(t, act, state, "size", map[string]int{"size": 9}, "a", "alice", false, 1180)
	if err != nil {
		t.Fatal(err)
	}

	// White cannot play first.
	if _, err := applyActor(t, act, state, "place", map[string]int{"r": 0, "c": 0}, "b", "bob", false, 1200); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	// Alice is black and moves first.
	state, err = applyActor(t, act, state, "place", map[string]int{"r": 1, "c": 0}, "a", "alice", false, 1200)
	if err != nil {
		t.Fatalf("black place: %v", err)
	}
	state, err = applyActor(t, act, state, "place", map[string]int{"r": 0, "c": 0}, "b", "bob", false, 1300)
	if err != nil {
		t.Fatalf("white place: %v", err)
	}
	state, err = applyActor(t, act, state, "place", map[string]int{"r": 0, "c": 1}, "a", "alice", false, 1400)
	if err != nil {
		t.Fatalf("black capture: %v", err)
	}
	st := state.(*WeiqiState)
	if st.Board[0][0] != 0 || st.BlackCaptures != 1 {
		t.Fatalf("expected white (0,0) captured: board=%v captures=%d", st.Board[0], st.BlackCaptures)
	}
	// Occupied point rejected.
	if _, err := applyActor(t, act, state, "place", map[string]int{"r": 0, "c": 1}, "b", "bob", false, 1500); err == nil {
		assertUserErr(t, err, "cell_taken")
	}

	// Suicide: black plays into a point fully surrounded by white.
	st = state.(*WeiqiState)
	st.Board = weiqiEmptyBoard(9)
	st.Board[3][4], st.Board[5][4], st.Board[4][3], st.Board[4][5] = weiqiWhite, weiqiWhite, weiqiWhite, weiqiWhite
	st.Turn = weiqiBlack
	st.prevBoard = nil
	if _, err := applyActor(t, act, state, "place", map[string]int{"r": 4, "c": 4}, "a", "alice", false, 2000); err == nil {
		assertUserErr(t, err, "suicide")
	}

	// Ko: recreate the previous position with an immediate recapture.
	// Classic ko shape around (4,4)/(4,5):
	//   black: (3,4), (4,3), (5,4)   white: (3,5), (5,5), (4,6), (4,4)? Build
	// directly: white stone at (4,5) has one liberty at (4,4); black captures at
	// (4,4); white may not immediately recapture at (4,5).
	koBoard := weiqiEmptyBoard(9)
	koBoard[3][5] = weiqiBlack
	koBoard[5][5] = weiqiBlack
	koBoard[4][6] = weiqiBlack
	koBoard[3][4] = weiqiWhite
	koBoard[5][4] = weiqiWhite
	koBoard[4][3] = weiqiWhite
	koBoard[4][5] = weiqiWhite // white stone with sole liberty (4,4)
	st.Board = koBoard
	st.Turn = weiqiBlack
	st.prevBoard = nil
	state, err = applyActor(t, act, state, "place", map[string]int{"r": 4, "c": 4}, "a", "alice", false, 2100)
	if err != nil {
		t.Fatalf("ko capture: %v", err)
	}
	if _, err := applyActor(t, act, state, "place", map[string]int{"r": 4, "c": 5}, "b", "bob", false, 2200); err == nil {
		assertUserErr(t, err, "ko")
	}

	// Two passes end the game with area scoring (white komi 7.5).
	st = state.(*WeiqiState)
	st.Board = weiqiEmptyBoard(9)
	st.Board[0][0] = weiqiBlack
	st.Turn = weiqiBlack
	st.PassStreak = 0
	st.prevBoard = nil
	state, err = applyActor(t, act, state, "pass", nil, "a", "alice", false, 3000)
	if err != nil {
		t.Fatal(err)
	}
	state, err = applyActor(t, act, state, "pass", nil, "b", "bob", false, 3100)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*WeiqiState)
	if st.Status != "won" || st.Result != "black" || st.WinReason != "score" {
		t.Fatalf("after two passes: %+v", st)
	}
	if st.BlackScore != 81 || st.WhiteScore != 7.5 {
		t.Fatalf("scores black=%v white=%v", st.BlackScore, st.WhiteScore)
	}
	_, _ = reflect.ValueOf(st), 0
}

func TestDoudizhuCombosAndFlow(t *testing.T) {
	// Card helpers: rank strength.
	// Single 3 = card 0, pair 3 = 0,1, triple 3 = 0,1,2, bomb 4 = 0,1,2,3.
	cases := []struct {
		cards []int
		typ   string
		rank  int
		ok    bool
	}{
		{[]int{0}, "single", 3, true},
		{[]int{0, 1}, "pair", 3, true},
		{[]int{0, 1, 2}, "triple", 3, true},
		{[]int{0, 1, 2, 3}, "bomb", 3, true},
		{[]int{0, 1, 2, 4}, "triple_single", 3, true},
		{[]int{0, 1, 2, 4, 5}, "triple_pair", 3, true},
		{[]int{0, 4, 8, 12, 16}, "straight", 7, true}, // 3,4,5,6,7
		{[]int{52, 53}, "rocket", 17, true},
		{[]int{52}, "single", 16, true},
		{[]int{0, 4, 8, 12, 16, 20}, "straight", 8, true},     // 3..8 (six)
		{[]int{0, 1, 4, 5, 8, 9}, "double_straight", 5, true}, // 334455
		{[]int{0, 1, 2, 4, 5, 6}, "airplane", 4, true},        // 333444
		{[]int{0, 1, 2, 4, 5, 6, 8, 12}, "airplane_single", 4, true},
		{[]int{0, 1, 2, 4, 5, 6, 8, 9, 12, 13}, "airplane_pair", 4, true},
		{[]int{0, 1, 2, 3, 4, 8}, "four_two_single", 3, true},
		{[]int{0, 1, 2, 3, 4, 5, 8, 9}, "four_two_pair", 3, true},
		{[]int{0, 4}, "", 0, false},
		{[]int{0, 4, 8, 12}, "", 0, false}, // 3,4,5,6 too short for straight
		{[]int{0, 1, 2, 52}, "triple_single", 3, true},
	}
	for _, tc := range cases {
		combo, ok := classifyDdzCombo(tc.cards)
		if ok != tc.ok {
			t.Fatalf("classify(%v) ok=%v want %v (%+v)", tc.cards, ok, tc.ok, combo)
		}
		if ok && (combo.Type != tc.typ || combo.Rank != tc.rank) {
			t.Fatalf("classify(%v) = %+v want type=%s rank=%d", tc.cards, combo, tc.typ, tc.rank)
		}
	}
	// Comparison rules.
	single5, _ := classifyDdzCombo([]int{8})
	single6, _ := classifyDdzCombo([]int{12})
	if !ddzBeats(single6, single5) || ddzBeats(single5, single6) {
		t.Fatal("single comparison failed")
	}
	bomb, _ := classifyDdzCombo([]int{0, 1, 2, 3})
	rocket, _ := classifyDdzCombo([]int{52, 53})
	if !ddzBeats(bomb, single6) || ddzBeats(single6, bomb) {
		t.Fatal("bomb comparison failed")
	}
	if !ddzBeats(rocket, bomb) {
		t.Fatal("rocket must beat bomb")
	}

	// Full flow with three seated players.
	var act Activity = DoudizhuActivity{}
	state := act.NewState()
	for i, id := range []string{"a", "b", "c"} {
		var err error
		state, err = applyActor(t, act, state, "seat", map[string]int{"seat": i}, id, id, false, int64(1000+i))
		if err != nil {
			t.Fatalf("seat %d: %v", i, err)
		}
	}
	st := state.(*DdzState)
	if st.Status != "bidding" || st.HandCounts != [3]int{17, 17, 17} || len(st.Kitty) != 0 {
		t.Fatalf("after deal: %+v", st)
	}
	// Private hands are disjoint and complete the deck.
	priv := DoudizhuActivity{}.PrivateState(state)
	if len(priv) != 3 {
		t.Fatalf("private state players = %d", len(priv))
	}
	seen := map[int]bool{}
	for uid, raw := range priv {
		m := raw.(map[string]any)
		hand := m["hand"].([]int)
		if len(hand) != 17 {
			t.Fatalf("%s hand len %d", uid, len(hand))
		}
		for _, c := range hand {
			if seen[c] {
				t.Fatalf("duplicate card %d in private hands", c)
			}
			seen[c] = true
		}
	}
	if len(seen) != 51 {
		t.Fatalf("dealt cards = %d", len(seen))
	}

	// Bidding: whoever has bidTurn bids 3 and becomes landlord.
	seatNames := []string{"a", "b", "c"}
	bidActor := seatNames[st.BidTurn]
	state, err := applyActor(t, act, state, "bid", map[string]int{"score": 3}, bidActor, bidActor, false, 2000)
	if err != nil {
		t.Fatalf("bid: %v", err)
	}
	st = state.(*DdzState)
	if st.Status != "playing" || st.Landlord < 0 || st.Turn != st.Landlord || len(st.Kitty) != 3 || st.HandCounts[st.Landlord] != 20 {
		t.Fatalf("after landlord: %+v", st)
	}
	// The landlord must have a fresh private hand of 20 cards including the kitty.
	landlordName := seatNames[st.Landlord]
	landlordPriv := DoudizhuActivity{}.PrivateState(state)[landlordName].(map[string]any)
	if len(landlordPriv["hand"].([]int)) != 20 {
		t.Fatalf("landlord private hand = %d", len(landlordPriv["hand"].([]int)))
	}
	// Non-turn player cannot play.
	other := seatNames[(st.Landlord+1)%3]
	if _, err := applyActor(t, act, state, "play", map[string]any{"cards": []int{st.hands[st.Landlord][0]}}, other, other, false, 2100); err == nil {
		assertUserErr(t, err, "not_your_turn")
	}
	// Invalid combination rejected (pick two cards of different ranks if present).
	for i := 0; i+1 < len(st.hands[st.Landlord]); i++ {
		c1, c2 := st.hands[st.Landlord][i], st.hands[st.Landlord][i+1]
		if ddzRank(c1) != ddzRank(c2) {
			if _, err := applyActor(t, act, state, "play", map[string]any{"cards": []int{c1, c2}}, landlordName, landlordName, false, 2100); err == nil {
				assertUserErr(t, err, "invalid_combo")
			}
			break
		}
	}
	// Cannot pass when leading.
	if _, err := applyActor(t, act, state, "pass", nil, landlordName, landlordName, false, 2150); err == nil {
		assertUserErr(t, err, "cannot_pass")
	}

	// Force a quick win: give landlord a single card and let them play it.
	st.hands[st.Landlord] = []int{0}
	st.HandCounts[st.Landlord] = 1
	st.Turn = st.Landlord
	st.LastPlay = nil
	state, err = applyActor(t, act, state, "play", map[string]any{"cards": []int{0}}, landlordName, landlordName, false, 2200)
	if err != nil {
		t.Fatalf("winning play: %v", err)
	}
	st = state.(*DdzState)
	if st.Status != "won" || st.Winner != "landlord" || st.HandCounts[st.Landlord] != 0 {
		t.Fatalf("after win: %+v", st)
	}

	// Restart with three seated players deals a fresh round.
	state, err = applyActor(t, act, state, "restart", nil, "a", "a", false, 2300)
	if err != nil {
		t.Fatal(err)
	}
	st = state.(*DdzState)
	if st.Status != "bidding" || st.HandCounts != [3]int{17, 17, 17} || st.Winner != "" {
		t.Fatalf("after restart: %+v", st)
	}
}
