package activity

import "strings"

const (
	XiangqiRows = 10
	XiangqiCols = 9

	xqRed   = 1
	xqBlack = 2

	xqGeneral  = 1
	xqAdvisor  = 2
	xqElephant = 3
	xqHorse    = 4
	xqChariot  = 5
	xqCannon   = 6
	xqSoldier  = 7
)

// XiangqiPlayer is a seated player ("red" or "black").
type XiangqiPlayer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// XiangqiMove records the most recent move.
type XiangqiMove struct {
	FromR int `json:"fromR"`
	FromC int `json:"fromC"`
	ToR   int `json:"toR"`
	ToC   int `json:"toC"`
}

// XiangqiState is the public state of Chinese chess.
type XiangqiState struct {
	Board     [XiangqiRows][XiangqiCols]int `json:"board"`
	Turn      int                           `json:"turn"`
	Players   map[string]XiangqiPlayer      `json:"players"`
	Status    string                        `json:"status"` // waiting | playing | won
	Winner    int                           `json:"winner,omitempty"`
	WinReason string                        `json:"winReason,omitempty"`
	Check     bool                          `json:"check,omitempty"`
	LastMove  *XiangqiMove                  `json:"lastMove,omitempty"`
	MoveCount int                           `json:"moveCount"`
	StartedAt int64                         `json:"startedAt,omitempty"`
}

// XiangqiActivity is the two-player Chinese chess plugin.
type XiangqiActivity struct{}

func (XiangqiActivity) Kind() string { return KindXiangqi }

func xiangqiInitialBoard() [XiangqiRows][XiangqiCols]int {
	var b [XiangqiRows][XiangqiCols]int
	back := [XiangqiCols]int{xqChariot, xqHorse, xqElephant, xqAdvisor, xqGeneral, xqAdvisor, xqElephant, xqHorse, xqChariot}
	for c := 0; c < XiangqiCols; c++ {
		b[0][c] = -back[c]
		b[9][c] = back[c]
	}
	b[2][1], b[2][7] = -xqCannon, -xqCannon
	b[7][1], b[7][7] = xqCannon, xqCannon
	for _, c := range []int{0, 2, 4, 6, 8} {
		b[3][c] = -xqSoldier
		b[6][c] = xqSoldier
	}
	return b
}

func (XiangqiActivity) NewState() any {
	return &XiangqiState{
		Board:   xiangqiInitialBoard(),
		Turn:    xqRed,
		Players: map[string]XiangqiPlayer{},
		Status:  "waiting",
	}
}

func (XiangqiActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"seat":    false,
		"move":    false,
		"resign":  false,
		"restart": false,
	}
}

func xqColorKey(color int) string {
	if color == xqBlack {
		return "black"
	}
	return "red"
}

func xqOther(color int) int {
	if color == xqRed {
		return xqBlack
	}
	return xqRed
}

func xqPieceColor(piece int) int {
	if piece > 0 {
		return xqRed
	}
	if piece < 0 {
		return xqBlack
	}
	return 0
}

func xqInPalace(color, r, c int) bool {
	if c < 3 || c > 5 {
		return false
	}
	if color == xqRed {
		return r >= 7 && r <= 9
	}
	return r >= 0 && r <= 2
}

func xqCountBetween(b *[XiangqiRows][XiangqiCols]int, r1, c1, r2, c2 int) int {
	n := 0
	if r1 == r2 {
		lo, hi := c1, c2
		if lo > hi {
			lo, hi = hi, lo
		}
		for c := lo + 1; c < hi; c++ {
			if b[r1][c] != 0 {
				n++
			}
		}
	} else if c1 == c2 {
		lo, hi := r1, r2
		if lo > hi {
			lo, hi = hi, lo
		}
		for r := lo + 1; r < hi; r++ {
			if b[r][c1] != 0 {
				n++
			}
		}
	}
	return n
}

// xqPieceReaches reports whether the piece at (fr,fc) can geometrically move
// to (tr,tc) under its movement rules. Destination occupancy is checked by the
// caller; this is also used for attack/check detection.
func xqPieceReaches(b *[XiangqiRows][XiangqiCols]int, fr, fc, tr, tc int) bool {
	piece := b[fr][fc]
	if piece == 0 {
		return false
	}
	color := xqPieceColor(piece)
	kind := piece
	if kind < 0 {
		kind = -kind
	}
	dr, dc := tr-fr, tc-fc
	abs := func(x int) int {
		if x < 0 {
			return -x
		}
		return x
	}
	switch kind {
	case xqGeneral:
		// One orthogonal step inside the palace, or the "flying general" capture
		// along an open file.
		if abs(dr)+abs(dc) == 1 && xqInPalace(color, tr, tc) {
			return true
		}
		if dc == 0 && abs(dr) > 0 && b[tr][tc] != 0 {
			target := b[tr][tc]
			tkind := target
			if tkind < 0 {
				tkind = -tkind
			}
			if xqPieceColor(target) != color && tkind == xqGeneral && xqCountBetween(b, fr, fc, tr, tc) == 0 {
				return true
			}
		}
		return false
	case xqAdvisor:
		return abs(dr) == 1 && abs(dc) == 1 && xqInPalace(color, tr, tc)
	case xqElephant:
		if abs(dr) != 2 || abs(dc) != 2 {
			return false
		}
		// Cannot cross the river.
		if color == xqRed && tr < 5 {
			return false
		}
		if color == xqBlack && tr > 4 {
			return false
		}
		return b[fr+dr/2][fc+dc/2] == 0
	case xqHorse:
		if !((abs(dr) == 2 && abs(dc) == 1) || (abs(dr) == 1 && abs(dc) == 2)) {
			return false
		}
		var lr, lc int
		if abs(dr) == 2 {
			lr, lc = fr+dr/2, fc
		} else {
			lr, lc = fr, fc+dc/2
		}
		return b[lr][lc] == 0
	case xqChariot:
		if dr != 0 && dc != 0 {
			return false
		}
		return xqCountBetween(b, fr, fc, tr, tc) == 0
	case xqCannon:
		if dr != 0 && dc != 0 {
			return false
		}
		between := xqCountBetween(b, fr, fc, tr, tc)
		if b[tr][tc] == 0 {
			return between == 0
		}
		return between == 1
	case xqSoldier:
		riverCrossed := (color == xqRed && fr <= 4) || (color == xqBlack && fr >= 5)
		fwd := 1
		if color == xqRed {
			fwd = -1
		}
		if dr == fwd && dc == 0 {
			return true
		}
		if riverCrossed && dr == 0 && abs(dc) == 1 {
			return true
		}
		return false
	}
	return false
}

func xqFindGeneral(b *[XiangqiRows][XiangqiCols]int, color int) (int, int) {
	want := xqGeneral
	if color == xqBlack {
		want = -xqGeneral
	}
	for r := 0; r < XiangqiRows; r++ {
		for c := 0; c < XiangqiCols; c++ {
			if b[r][c] == want {
				return r, c
			}
		}
	}
	return -1, -1
}

func xqInCheck(b *[XiangqiRows][XiangqiCols]int, color int) bool {
	gr, gc := xqFindGeneral(b, color)
	if gr < 0 {
		return true
	}
	for r := 0; r < XiangqiRows; r++ {
		for c := 0; c < XiangqiCols; c++ {
			p := b[r][c]
			if p == 0 || xqPieceColor(p) == color {
				continue
			}
			if xqPieceReaches(b, r, c, gr, gc) {
				return true
			}
		}
	}
	return false
}

func xqHasLegalMove(b *[XiangqiRows][XiangqiCols]int, color int) bool {
	for r := 0; r < XiangqiRows; r++ {
		for c := 0; c < XiangqiCols; c++ {
			p := b[r][c]
			if p == 0 || xqPieceColor(p) != color {
				continue
			}
			for tr := 0; tr < XiangqiRows; tr++ {
				for tc := 0; tc < XiangqiCols; tc++ {
					if xqPieceReaches(b, r, c, tr, tc) {
						if b[tr][tc] != 0 && xqPieceColor(b[tr][tc]) == color {
							continue
						}
						nb := *b
						// If this captures the opposing general, it is legal.
						if b[tr][tc] == -xqGeneral || b[tr][tc] == xqGeneral {
							return true
						}
						nb[tr][tc] = p
						nb[r][c] = 0
						if !xqInCheck(&nb, color) {
							return true
						}
					}
				}
			}
		}
	}
	return false
}

func (XiangqiActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*XiangqiState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Players == nil {
		st.Players = map[string]XiangqiPlayer{}
	}

	switch act.Name {
	case "seat":
		var p struct {
			Color string `json:"color"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if p.Color != "red" && p.Color != "black" {
			return nil, userErr("invalid_color", "只能选择执红或执黑")
		}
		if st.Status != "waiting" {
			return nil, userErr("seat_locked", "对局已开始，不能更换座位")
		}
		if existing, taken := st.Players[p.Color]; taken && existing.UserID != act.ActorID {
			return nil, userErr("seat_taken", "这个位置已经有人了")
		}
		for _, key := range []string{"red", "black"} {
			if key != p.Color && st.Players[key].UserID == act.ActorID {
				delete(st.Players, key)
			}
		}
		st.Players[p.Color] = XiangqiPlayer{UserID: act.ActorID, Name: act.ActorName}
		if len(st.Players) == 2 {
			st.Status = "playing"
			st.Turn = xqRed
			st.StartedAt = act.Now
		}
		return st, nil

	case "move":
		var p struct {
			FromR int `json:"fromR"`
			FromC int `json:"fromC"`
			ToR   int `json:"toR"`
			ToC   int `json:"toC"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Status != "playing" {
			return nil, userErr("not_playing", "对局尚未开始或已经结束")
		}
		player, seated := st.Players[xqColorKey(st.Turn)]
		if !seated || player.UserID != act.ActorID {
			return nil, userErr("not_your_turn", "还没轮到你走棋")
		}
		if p.FromR < 0 || p.FromR >= XiangqiRows || p.FromC < 0 || p.FromC >= XiangqiCols ||
			p.ToR < 0 || p.ToR >= XiangqiRows || p.ToC < 0 || p.ToC >= XiangqiCols {
			return nil, userErr("out_of_board", "走棋位置超出棋盘")
		}
		piece := st.Board[p.FromR][p.FromC]
		if piece == 0 || xqPieceColor(piece) != st.Turn {
			return nil, userErr("not_your_piece", "请选择自己的棋子")
		}
		if p.FromR == p.ToR && p.FromC == p.ToC {
			return nil, userErr("invalid_move", "非法走法")
		}
		target := st.Board[p.ToR][p.ToC]
		if target != 0 && xqPieceColor(target) == st.Turn {
			return nil, userErr("own_piece", "目标位置已有己方棋子")
		}
		if !xqPieceReaches(&st.Board, p.FromR, p.FromC, p.ToR, p.ToC) {
			return nil, userErr("invalid_move", "非法走法")
		}
		board := st.Board
		capturedGeneral := target == xqGeneral || target == -xqGeneral
		board[p.ToR][p.ToC] = piece
		board[p.FromR][p.FromC] = 0
		if xqInCheck(&board, st.Turn) {
			return nil, userErr("self_check", "不能让自己的将帅被将军")
		}
		st.Board = board
		st.LastMove = &XiangqiMove{FromR: p.FromR, FromC: p.FromC, ToR: p.ToR, ToC: p.ToC}
		st.MoveCount++
		if capturedGeneral {
			st.Status = "won"
			st.Winner = st.Turn
			st.WinReason = "capture"
			st.Check = false
			return st, nil
		}
		opp := xqOther(st.Turn)
		check := xqInCheck(&st.Board, opp)
		if !xqHasLegalMove(&st.Board, opp) {
			st.Status = "won"
			st.Winner = st.Turn
			if check {
				st.WinReason = "checkmate"
			} else {
				st.WinReason = "stalemate"
			}
			st.Check = false
			return st, nil
		}
		st.Turn = opp
		st.Check = check
		return st, nil

	case "resign":
		seatedColor := 0
		for _, color := range []int{xqRed, xqBlack} {
			if st.Players[xqColorKey(color)].UserID == act.ActorID {
				seatedColor = color
			}
		}
		if seatedColor == 0 {
			return nil, userErr("not_seated", "只有对局中的玩家可以认输")
		}
		if st.Status != "playing" {
			return st, nil
		}
		st.Status = "won"
		st.Winner = xqOther(seatedColor)
		st.WinReason = "resign"
		st.Check = false
		return st, nil

	case "restart":
		var p struct {
			Swap bool `json:"swap"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		isPlayer := false
		for _, color := range []int{xqRed, xqBlack} {
			if st.Players[xqColorKey(color)].UserID == act.ActorID {
				isPlayer = true
			}
		}
		if !act.IsController && !isPlayer {
			return nil, userErr("forbidden", "只有控制者或对局玩家可以重新开局")
		}
		if p.Swap {
			red, hasRed := st.Players["red"]
			black, hasBlack := st.Players["black"]
			if hasRed && hasBlack {
				st.Players["red"], st.Players["black"] = black, red
			}
		}
		st.Board = xiangqiInitialBoard()
		st.Turn = xqRed
		st.Winner = 0
		st.WinReason = ""
		st.Check = false
		st.LastMove = nil
		st.MoveCount = 0
		st.StartedAt = act.Now
		if len(st.Players) == 2 {
			st.Status = "playing"
		} else {
			st.Status = "waiting"
		}
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}

var _ = strings.TrimSpace
