package activity

import (
	"sort"
	"strconv"
)

const (
	DdzSeats = 3

	ddzSmallJoker = 52
	ddzBigJoker   = 53
)

// DdzPlayer is a seated player (seats "0", "1", "2").
type DdzPlayer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// DdzCombo describes a legal Doudizhu card pattern.
type DdzCombo struct {
	Type   string `json:"type"`
	Rank   int    `json:"rank"`
	Cards  int    `json:"cards"`
	Length int    `json:"length,omitempty"`
}

// DdzPlay is the most recent play on the table.
type DdzPlay struct {
	Seat  int      `json:"seat"`
	Cards []int    `json:"cards"`
	Combo DdzCombo `json:"combo"`
}

// DdzState is the public state of Doudizhu. Hands and the undealt bottom
// cards live in unexported fields and are delivered per-user via PrivateState.
type DdzState struct {
	Players       map[string]DdzPlayer `json:"players"`
	Status        string               `json:"status"` // waiting | bidding | playing | won
	HandCounts    [DdzSeats]int        `json:"handCounts"`
	Landlord      int                  `json:"landlord"` // -1 until chosen
	BidTurn       int                  `json:"bidTurn"`  // seat whose turn it is to bid
	BidStart      int                  `json:"bidStart"`
	BidActions    int                  `json:"bidActions"`
	HighestBid    int                  `json:"highestBid"`
	HighestBidder int                  `json:"highestBidder"` // -1 none
	Kitty         []int                `json:"kitty,omitempty"`
	Turn          int                  `json:"turn"`
	LastPlay      *DdzPlay             `json:"lastPlay,omitempty"`
	PassCount     int                  `json:"passCount"`
	Winner        string               `json:"winner,omitempty"` // landlord | peasants
	MoveCount     int                  `json:"moveCount"`
	StartedAt     int64                `json:"startedAt,omitempty"`

	hands     [DdzSeats][]int
	dealKitty []int
}

// DoudizhuActivity is the three-player Dou Dizhu card game plugin.
type DoudizhuActivity struct{}

func (DoudizhuActivity) Kind() string { return KindDoudizhu }

func ddzSeatKey(seat int) string { return strconv.Itoa(seat) }

func (DoudizhuActivity) NewState() any {
	return &DdzState{
		Players:       map[string]DdzPlayer{},
		Status:        "waiting",
		Landlord:      -1,
		HighestBidder: -1,
	}
}

func (DoudizhuActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"seat":    false,
		"bid":     false,
		"play":    false,
		"pass":    false,
		"resign":  false,
		"restart": false,
	}
}

// ddzRank maps a card id (0..53) to its strength: 3..15 for 3..2, 16 small
// joker, 17 big joker.
func ddzRank(card int) int {
	switch card {
	case ddzSmallJoker:
		return 16
	case ddzBigJoker:
		return 17
	}
	return card/4 + 3
}

func ddzSortCards(cards []int) {
	sort.Slice(cards, func(i, j int) bool {
		ri, rj := ddzRank(cards[i]), ddzRank(cards[j])
		if ri != rj {
			return ri < rj
		}
		return cards[i] < cards[j]
	})
}

func ddzConsecutive(ranks []int) bool {
	for i := 1; i < len(ranks); i++ {
		if ranks[i] != ranks[i-1]+1 {
			return false
		}
	}
	return true
}

// classifyDdzCombo validates card patterns and returns their type/rank.
func classifyDdzCombo(cards []int) (DdzCombo, bool) {
	n := len(cards)
	if n == 0 || n > 20 {
		return DdzCombo{}, false
	}
	seen := make(map[int]bool, n)
	counts := make(map[int]int)
	for _, c := range cards {
		if c < 0 || c > ddzBigJoker || seen[c] {
			return DdzCombo{}, false
		}
		seen[c] = true
		counts[ddzRank(c)]++
	}
	ranks := make([]int, 0, len(counts))
	for r := range counts {
		ranks = append(ranks, r)
	}
	sort.Ints(ranks)
	top := ranks[len(ranks)-1]

	if n == 2 && len(ranks) == 2 && ranks[0] == 16 && ranks[1] == 17 {
		return DdzCombo{Type: "rocket", Rank: 17, Cards: 2}, true
	}
	if len(ranks) == 1 {
		switch n {
		case 1:
			return DdzCombo{Type: "single", Rank: top, Cards: 1}, true
		case 2:
			return DdzCombo{Type: "pair", Rank: top, Cards: 2}, true
		case 3:
			return DdzCombo{Type: "triple", Rank: top, Cards: 3}, true
		case 4:
			return DdzCombo{Type: "bomb", Rank: top, Cards: 4}, true
		}
		return DdzCombo{}, false
	}
	// Straight (顺子): >=5 distinct consecutive ranks, no 2 or jokers.
	if n >= 5 && len(ranks) == n && top <= 14 && ddzConsecutive(ranks) {
		return DdzCombo{Type: "straight", Rank: top, Cards: n, Length: n}, true
	}
	// Double straight (连对): >=3 consecutive pairs, no 2 or jokers.
	if n >= 6 && n%2 == 0 && len(ranks) >= 3 && top <= 14 && ddzConsecutive(ranks) {
		allPairs := true
		for _, r := range ranks {
			if counts[r] != 2 {
				allPairs = false
				break
			}
		}
		if allPairs {
			return DdzCombo{Type: "double_straight", Rank: top, Cards: n, Length: len(ranks)}, true
		}
	}
	// Triple with a single / pair kicker.
	if n == 4 && len(ranks) == 2 {
		for _, r := range ranks {
			if counts[r] == 3 {
				return DdzCombo{Type: "triple_single", Rank: r, Cards: 4}, true
			}
		}
	}
	if n == 5 && len(ranks) == 2 {
		tr, pr := 0, 0
		for _, r := range ranks {
			if counts[r] == 3 {
				tr = r
			} else if counts[r] == 2 {
				pr = r
			}
		}
		if tr > 0 && pr > 0 {
			return DdzCombo{Type: "triple_pair", Rank: tr, Cards: 5}, true
		}
	}
	// Four with two singles (四带二).
	if n == 6 && len(ranks) == 3 {
		for _, r := range ranks {
			if counts[r] == 4 {
				return DdzCombo{Type: "four_two_single", Rank: r, Cards: 6}, true
			}
		}
	}
	// Four with two pairs (四带二对).
	if n == 8 && len(ranks) == 3 {
		four := 0
		ok := true
		for _, r := range ranks {
			switch counts[r] {
			case 4:
				if four != 0 {
					ok = false
				}
				four = r
			case 2:
			default:
				ok = false
			}
		}
		if ok && four > 0 {
			return DdzCombo{Type: "four_two_pair", Rank: four, Cards: 8}, true
		}
	}
	// Airplane (飞机): consecutive triples, optionally with single/pair wings.
	var triples []int
	for _, r := range ranks {
		if counts[r] == 3 {
			triples = append(triples, r)
		}
	}
	if len(triples) >= 2 && triples[len(triples)-1] <= 14 && ddzConsecutive(triples) {
		k := len(triples)
		topTriple := triples[k-1]
		switch n {
		case 3 * k:
			if len(ranks) == k {
				return DdzCombo{Type: "airplane", Rank: topTriple, Cards: n, Length: k}, true
			}
		case 4 * k:
			return DdzCombo{Type: "airplane_single", Rank: topTriple, Cards: n, Length: k}, true
		case 5 * k:
			ok := true
			for _, r := range ranks {
				if counts[r] == 3 {
					continue
				}
				if counts[r] != 2 {
					ok = false
					break
				}
			}
			if ok {
				return DdzCombo{Type: "airplane_pair", Rank: topTriple, Cards: n, Length: k}, true
			}
		}
	}
	return DdzCombo{}, false
}

func ddzBeats(next, last DdzCombo) bool {
	if next.Type == "rocket" {
		return true
	}
	if last.Type == "rocket" {
		return false
	}
	if next.Type == "bomb" {
		if last.Type == "bomb" {
			return next.Rank > last.Rank
		}
		return true
	}
	if last.Type == "bomb" {
		return false
	}
	if next.Type != last.Type || next.Cards != last.Cards {
		return false
	}
	return next.Rank > last.Rank
}

func ddzShuffleDeck() []int {
	deck := make([]int, 54)
	for i := range deck {
		deck[i] = i
	}
	for i := len(deck) - 1; i > 0; i-- {
		j := randomInt(i + 1)
		deck[i], deck[j] = deck[j], deck[i]
	}
	return deck
}

func ddzSeatOf(st *DdzState, userID string) int {
	for i := 0; i < DdzSeats; i++ {
		if p, ok := st.Players[ddzSeatKey(i)]; ok && p.UserID == userID {
			return i
		}
	}
	return -1
}

func ddzSeatedCount(st *DdzState) int {
	n := 0
	for i := 0; i < DdzSeats; i++ {
		if _, ok := st.Players[ddzSeatKey(i)]; ok {
			n++
		}
	}
	return n
}

func ddzResetTable(st *DdzState) {
	st.Status = "waiting"
	st.Landlord = -1
	st.BidTurn = 0
	st.BidStart = 0
	st.BidActions = 0
	st.HighestBid = 0
	st.HighestBidder = -1
	st.Kitty = nil
	st.Turn = 0
	st.LastPlay = nil
	st.PassCount = 0
	st.Winner = ""
	st.MoveCount = 0
	st.StartedAt = 0
	st.dealKitty = nil
	for i := 0; i < DdzSeats; i++ {
		st.hands[i] = nil
		st.HandCounts[i] = 0
	}
}

func ddzStartDeal(st *DdzState, now int64, startBid int) {
	deck := ddzShuffleDeck()
	var hands [DdzSeats][]int
	for i := 0; i < 51; i++ {
		seat := i % DdzSeats
		hands[seat] = append(hands[seat], deck[i])
	}
	for i := 0; i < DdzSeats; i++ {
		ddzSortCards(hands[i])
		st.HandCounts[i] = len(hands[i])
	}
	kitty := append([]int(nil), deck[51:]...)
	ddzSortCards(kitty)
	st.hands = hands
	st.dealKitty = kitty
	st.Kitty = nil
	st.Status = "bidding"
	st.Landlord = -1
	st.BidStart = startBid
	st.BidTurn = startBid
	st.BidActions = 0
	st.HighestBid = 0
	st.HighestBidder = -1
	st.Turn = 0
	st.LastPlay = nil
	st.PassCount = 0
	st.Winner = ""
	st.MoveCount = 0
	st.StartedAt = now
}

func ddzChooseLandlord(st *DdzState, seat int, now int64) {
	hand := append(st.hands[seat], st.dealKitty...)
	ddzSortCards(hand)
	st.hands[seat] = hand
	for i := 0; i < DdzSeats; i++ {
		st.HandCounts[i] = len(st.hands[i])
	}
	st.Kitty = append([]int(nil), st.dealKitty...)
	st.Landlord = seat
	st.Status = "playing"
	st.Turn = seat
	st.LastPlay = nil
	st.PassCount = 0
	st.MoveCount = 0
	st.BidTurn = 0
	st.StartedAt = now
}

// PrivateState sends each seated player their own hand.
func (DoudizhuActivity) PrivateState(state any) map[string]any {
	st, ok := state.(*DdzState)
	if !ok || st == nil {
		return nil
	}
	out := make(map[string]any, DdzSeats)
	for i := 0; i < DdzSeats; i++ {
		p, ok := st.Players[ddzSeatKey(i)]
		if !ok {
			continue
		}
		hand := append([]int(nil), st.hands[i]...)
		ddzSortCards(hand)
		if hand == nil {
			hand = []int{}
		}
		out[p.UserID] = map[string]any{"seat": i, "hand": hand}
	}
	return out
}

func (DoudizhuActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*DdzState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Players == nil {
		st.Players = map[string]DdzPlayer{}
	}

	switch act.Name {
	case "seat":
		var p struct {
			Seat int `json:"seat"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if p.Seat < 0 || p.Seat >= DdzSeats {
			return nil, userErr("invalid_seat", "座位不存在")
		}
		if st.Status != "waiting" {
			return nil, userErr("seat_locked", "对局已开始，不能更换座位")
		}
		key := ddzSeatKey(p.Seat)
		if existing, taken := st.Players[key]; taken && existing.UserID != act.ActorID {
			return nil, userErr("seat_taken", "这个位置已经有人了")
		}
		for i := 0; i < DdzSeats; i++ {
			k := ddzSeatKey(i)
			if k != key && st.Players[k].UserID == act.ActorID {
				delete(st.Players, k)
			}
		}
		st.Players[key] = DdzPlayer{UserID: act.ActorID, Name: act.ActorName}
		if ddzSeatedCount(st) == DdzSeats {
			ddzStartDeal(st, act.Now, randomInt(DdzSeats))
		}
		return st, nil

	case "bid":
		var p struct {
			Score int `json:"score"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Status != "bidding" {
			return nil, userErr("not_bidding", "当前不在叫地主阶段")
		}
		seat := ddzSeatOf(st, act.ActorID)
		if seat < 0 {
			return nil, userErr("not_seated", "只有入座玩家可以叫分")
		}
		if seat != st.BidTurn {
			return nil, userErr("not_your_turn", "还没轮到你叫分")
		}
		if p.Score < 0 || p.Score > 3 {
			return nil, userErr("invalid_bid", "叫分只能是 0–3 分")
		}
		if p.Score > 0 && p.Score <= st.HighestBid {
			return nil, userErr("bid_too_low", "叫分必须高于当前叫分")
		}
		if p.Score > 0 {
			st.HighestBid = p.Score
			st.HighestBidder = seat
		}
		st.BidActions++
		if p.Score == 3 {
			ddzChooseLandlord(st, seat, act.Now)
			return st, nil
		}
		if st.BidActions >= DdzSeats {
			if st.HighestBidder >= 0 {
				ddzChooseLandlord(st, st.HighestBidder, act.Now)
			} else {
				// Everyone passed: redeal and let the next seat start bidding.
				ddzStartDeal(st, act.Now, (st.BidStart+1)%DdzSeats)
			}
			return st, nil
		}
		st.BidTurn = (st.BidTurn + 1) % DdzSeats
		return st, nil

	case "play":
		var p struct {
			Cards []int `json:"cards"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Status != "playing" {
			return nil, userErr("not_playing", "当前不在出牌阶段")
		}
		seat := ddzSeatOf(st, act.ActorID)
		if seat < 0 {
			return nil, userErr("not_seated", "只有入座玩家可以出牌")
		}
		if seat != st.Turn {
			return nil, userErr("not_your_turn", "还没轮到你出牌")
		}
		if len(p.Cards) == 0 {
			return nil, userErr("empty_play", "请选择要出的牌")
		}
		combo, ok := classifyDdzCombo(p.Cards)
		if !ok {
			return nil, userErr("invalid_combo", "牌型不正确")
		}
		// Verify the cards are all in hand, then remove them.
		handCounts := make(map[int]int)
		for _, c := range st.hands[seat] {
			handCounts[c]++
		}
		for _, c := range p.Cards {
			if handCounts[c] <= 0 {
				return nil, userErr("card_not_in_hand", "手牌中没有这些牌")
			}
			handCounts[c]--
		}
		if st.LastPlay != nil && st.LastPlay.Seat != seat && !ddzBeats(combo, st.LastPlay.Combo) {
			return nil, userErr("cannot_beat", "打不过上家的牌")
		}
		remaining := make([]int, 0, len(st.hands[seat])-len(p.Cards))
		used := make(map[int]int)
		for _, c := range p.Cards {
			used[c]++
		}
		for _, c := range st.hands[seat] {
			if used[c] > 0 {
				used[c]--
				continue
			}
			remaining = append(remaining, c)
		}
		ddzSortCards(remaining)
		st.hands[seat] = remaining
		st.HandCounts[seat] = len(remaining)
		played := append([]int(nil), p.Cards...)
		ddzSortCards(played)
		st.LastPlay = &DdzPlay{Seat: seat, Cards: played, Combo: combo}
		st.PassCount = 0
		st.MoveCount++
		if len(remaining) == 0 {
			st.Status = "won"
			if seat == st.Landlord {
				st.Winner = "landlord"
			} else {
				st.Winner = "peasants"
			}
			return st, nil
		}
		st.Turn = (seat + 1) % DdzSeats
		return st, nil

	case "pass":
		if st.Status != "playing" {
			return nil, userErr("not_playing", "当前不在出牌阶段")
		}
		seat := ddzSeatOf(st, act.ActorID)
		if seat < 0 {
			return nil, userErr("not_seated", "只有入座玩家可以操作")
		}
		if seat != st.Turn {
			return nil, userErr("not_your_turn", "还没轮到你")
		}
		if st.LastPlay == nil || st.LastPlay.Seat == seat {
			return nil, userErr("cannot_pass", "轮到你先出牌，不能不出")
		}
		st.PassCount++
		if st.PassCount >= 2 {
			st.Turn = st.LastPlay.Seat
			st.LastPlay = nil
			st.PassCount = 0
		} else {
			st.Turn = (seat + 1) % DdzSeats
		}
		return st, nil

	case "resign":
		seat := ddzSeatOf(st, act.ActorID)
		if seat < 0 {
			return nil, userErr("not_seated", "只有入座玩家可以认输")
		}
		if st.Status != "playing" {
			return st, nil
		}
		st.Status = "won"
		if seat == st.Landlord {
			st.Winner = "peasants"
		} else {
			st.Winner = "landlord"
		}
		return st, nil

	case "restart":
		if !act.IsController && ddzSeatOf(st, act.ActorID) < 0 {
			return nil, userErr("forbidden", "只有控制者或对局玩家可以重新开局")
		}
		if ddzSeatedCount(st) == DdzSeats {
			ddzStartDeal(st, act.Now, randomInt(DdzSeats))
		} else {
			ddzResetTable(st)
		}
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}
