package activity

import "strings"

const (
	GomokuSize  = 15
	gomokuEmpty = 0
	gomokuBlack = 1
	gomokuWhite = 2
)

// GomokuPlayer is a seated player ("black" or "white" key in the state map).
type GomokuPlayer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// GomokuMove records the most recent stone placed.
type GomokuMove struct {
	R     int `json:"r"`
	C     int `json:"c"`
	Color int `json:"color"`
}

// GomokuState is the public state of the gomoku (five-in-a-row) game.
type GomokuState struct {
	Board       [GomokuSize][GomokuSize]int `json:"board"`
	Turn        int                         `json:"turn"`
	Players     map[string]GomokuPlayer     `json:"players"`
	Status      string                      `json:"status"` // waiting | playing | won | draw
	Winner      int                         `json:"winner,omitempty"`
	WinningLine [][2]int                    `json:"winningLine,omitempty"`
	LastMove    *GomokuMove                 `json:"lastMove,omitempty"`
	MoveCount   int                         `json:"moveCount"`
	StartedAt   int64                       `json:"startedAt,omitempty"`
}

// GomokuActivity is the turn-based five-in-a-row game plugin.
type GomokuActivity struct{}

func (GomokuActivity) Kind() string { return KindGomoku }

func (GomokuActivity) NewState() any {
	return &GomokuState{
		Turn:    gomokuBlack,
		Players: map[string]GomokuPlayer{},
		Status:  "waiting",
	}
}

// Seat and move actions are open to all members; the plugin enforces its own
// rules (whose turn it is, who is seated) inside Apply.
func (GomokuActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"seat":    false,
		"move":    false,
		"resign":  false,
		"restart": false,
	}
}

func colorKey(color int) string {
	if color == gomokuWhite {
		return "white"
	}
	return "black"
}

func otherColor(color int) int {
	if color == gomokuBlack {
		return gomokuWhite
	}
	return gomokuBlack
}

func (GomokuActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*GomokuState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Players == nil {
		st.Players = map[string]GomokuPlayer{}
	}

	switch act.Name {
	case "seat":
		var p struct {
			Color string `json:"color"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if p.Color != "black" && p.Color != "white" {
			return nil, userErr("invalid_color", "只能选择执黑或执白")
		}
		if existing, taken := st.Players[p.Color]; taken && existing.UserID != act.ActorID {
			return nil, userErr("seat_taken", "这个位置已经有人了")
		}
		// Switching seats: free the old seat first.
		for _, key := range []string{"black", "white"} {
			if key != p.Color && st.Players[key].UserID == act.ActorID {
				delete(st.Players, key)
			}
		}
		st.Players[p.Color] = GomokuPlayer{UserID: act.ActorID, Name: act.ActorName}
		if st.Status == "waiting" && len(st.Players) == 2 {
			st.Status = "playing"
			st.Turn = gomokuBlack
			st.StartedAt = act.Now
		}
		return st, nil

	case "move":
		var p struct {
			R int `json:"r"`
			C int `json:"c"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Status != "playing" {
			return nil, userErr("not_playing", "游戏尚未开始或已经结束")
		}
		player, seated := st.Players[colorKey(st.Turn)]
		if !seated || player.UserID != act.ActorID {
			return nil, userErr("not_your_turn", "还没轮到你落子哦")
		}
		if p.R < 0 || p.R >= GomokuSize || p.C < 0 || p.C >= GomokuSize {
			return nil, userErr("out_of_board", "落子位置超出棋盘")
		}
		if st.Board[p.R][p.C] != gomokuEmpty {
			return nil, userErr("cell_taken", "这个位置已经有棋子了")
		}
		color := st.Turn
		st.Board[p.R][p.C] = color
		st.MoveCount++
		st.LastMove = &GomokuMove{R: p.R, C: p.C, Color: color}

		if line := gomokuWinningLine(st.Board, p.R, p.C, color); len(line) > 0 {
			st.Status = "won"
			st.Winner = color
			st.WinningLine = line
			return st, nil
		}
		if st.MoveCount >= GomokuSize*GomokuSize {
			st.Status = "draw"
			return st, nil
		}
		st.Turn = otherColor(color)
		return st, nil

	case "resign":
		seatedColor := 0
		for _, color := range []int{gomokuBlack, gomokuWhite} {
			if st.Players[colorKey(color)].UserID == act.ActorID {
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
		st.Winner = otherColor(seatedColor)
		st.WinningLine = nil
		return st, nil

	case "restart":
		var p struct {
			Swap bool `json:"swap"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		isPlayer := false
		for _, color := range []int{gomokuBlack, gomokuWhite} {
			if st.Players[colorKey(color)].UserID == act.ActorID {
				isPlayer = true
			}
		}
		if !act.IsController && !isPlayer {
			return nil, userErr("forbidden", "只有控制者或对局玩家可以重新开局")
		}
		if p.Swap {
			// Swap first mover: exchange seated colors before resetting.
			black, hasBlack := st.Players["black"]
			white, hasWhite := st.Players["white"]
			if hasBlack && hasWhite {
				st.Players["black"], st.Players["white"] = white, black
			}
		}
		for r := 0; r < GomokuSize; r++ {
			for c := 0; c < GomokuSize; c++ {
				st.Board[r][c] = gomokuEmpty
			}
		}
		st.Turn = gomokuBlack
		st.Winner = 0
		st.WinningLine = nil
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

var gomokuDirections = [][2]int{{1, 0}, {0, 1}, {1, 1}, {1, -1}}

// gomokuWinningLine returns the consecutive stones (>=5) through (r,c) or nil.
func gomokuWinningLine(board [GomokuSize][GomokuSize]int, r, c, color int) [][2]int {
	for _, dir := range gomokuDirections {
		cells := [][2]int{{r, c}}
		for sign := -1; sign <= 1; sign += 2 {
			rr, cc := r+dir[0]*sign, c+dir[1]*sign
			for rr >= 0 && rr < GomokuSize && cc >= 0 && cc < GomokuSize && board[rr][cc] == color {
				if sign < 0 {
					cells = append([][2]int{{rr, cc}}, cells...)
				} else {
					cells = append(cells, [2]int{rr, cc})
				}
				rr += dir[0] * sign
				cc += dir[1] * sign
			}
		}
		if len(cells) >= 5 {
			return cells
		}
	}
	return nil
}

var _ = strings.TrimSpace
