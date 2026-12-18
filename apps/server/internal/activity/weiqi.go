package activity

const (
	WeiqiDefaultSize = 9
	WeiqiKomi        = 7.5

	weiqiBlack = 1
	weiqiWhite = 2
)

// WeiqiPlayer is a seated player ("black" or "white").
type WeiqiPlayer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// WeiqiMove records the most recent stone played or passed (r,c = -1 for pass).
type WeiqiMove struct {
	R     int  `json:"r"`
	C     int  `json:"c"`
	Color int  `json:"color"`
	Pass  bool `json:"pass,omitempty"`
}

// WeiqiState is the public state of Go (围棋).
type WeiqiState struct {
	Size          int                    `json:"size"`
	Board         [][]int                `json:"board"`
	Turn          int                    `json:"turn"`
	Players       map[string]WeiqiPlayer `json:"players"`
	Status        string                 `json:"status"`              // waiting | playing | won
	Result        string                 `json:"result,omitempty"`    // black | white | draw
	WinReason     string                 `json:"winReason,omitempty"` // resign | score
	BlackScore    float64                `json:"blackScore,omitempty"`
	WhiteScore    float64                `json:"whiteScore,omitempty"`
	BlackCaptures int                    `json:"blackCaptures"`
	WhiteCaptures int                    `json:"whiteCaptures"`
	LastMove      *WeiqiMove             `json:"lastMove,omitempty"`
	PassStreak    int                    `json:"passStreak"`
	MoveCount     int                    `json:"moveCount"`
	StartedAt     int64                  `json:"startedAt,omitempty"`

	// prevBoard enforces simple ko (forbids recreating the previous position).
	prevBoard [][]int
}

// WeiqiActivity is the two-player Go plugin.
type WeiqiActivity struct{}

func (WeiqiActivity) Kind() string { return KindWeiqi }

func weiqiEmptyBoard(size int) [][]int {
	b := make([][]int, size)
	for r := range b {
		b[r] = make([]int, size)
	}
	return b
}

func weiqiCopyBoard(b [][]int) [][]int {
	out := make([][]int, len(b))
	for r := range b {
		out[r] = append([]int(nil), b[r]...)
	}
	return out
}

func weiqiEqual(a, b [][]int) bool {
	if len(a) != len(b) {
		return false
	}
	for r := range a {
		if len(a[r]) != len(b[r]) {
			return false
		}
		for c := range a[r] {
			if a[r][c] != b[r][c] {
				return false
			}
		}
	}
	return true
}

func (WeiqiActivity) NewState() any {
	return &WeiqiState{
		Size:    WeiqiDefaultSize,
		Board:   weiqiEmptyBoard(WeiqiDefaultSize),
		Turn:    weiqiBlack,
		Players: map[string]WeiqiPlayer{},
		Status:  "waiting",
	}
}

func (WeiqiActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"seat":    false,
		"size":    false,
		"place":   false,
		"pass":    false,
		"resign":  false,
		"restart": false,
	}
}

func weiqiColorKey(color int) string {
	if color == weiqiWhite {
		return "white"
	}
	return "black"
}

func weiqiOther(color int) int {
	if color == weiqiBlack {
		return weiqiWhite
	}
	return weiqiBlack
}

type weiqiPoint struct{ r, c int }

var weiqiDirs = [4]weiqiPoint{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}

func weiqiNeighbors(size, r, c int) []weiqiPoint {
	out := make([]weiqiPoint, 0, 4)
	for _, d := range weiqiDirs {
		nr, nc := r+d.r, c+d.c
		if nr >= 0 && nr < size && nc >= 0 && nc < size {
			out = append(out, weiqiPoint{nr, nc})
		}
	}
	return out
}

// weiqiGroup returns the connected stones of color at (r,c) and its liberties.
func weiqiGroup(b [][]int, size, r, c int) (stones []weiqiPoint, liberties int) {
	color := b[r][c]
	if color == 0 {
		return nil, 0
	}
	seen := make(map[weiqiPoint]bool)
	libSeen := make(map[weiqiPoint]bool)
	stack := []weiqiPoint{{r, c}}
	seen[weiqiPoint{r, c}] = true
	for len(stack) > 0 {
		p := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		stones = append(stones, p)
		for _, n := range weiqiNeighbors(size, p.r, p.c) {
			v := b[n.r][n.c]
			if v == 0 {
				if !libSeen[n] {
					libSeen[n] = true
					liberties++
				}
			} else if v == color && !seen[n] {
				seen[n] = true
				stack = append(stack, n)
			}
		}
	}
	return stones, liberties
}

func weiqiScore(b [][]int, size int) (black, white float64) {
	visited := make([][]bool, size)
	for r := range visited {
		visited[r] = make([]bool, size)
	}
	for r := 0; r < size; r++ {
		for c := 0; c < size; c++ {
			switch b[r][c] {
			case weiqiBlack:
				black++
			case weiqiWhite:
				white++
			}
		}
	}
	for r := 0; r < size; r++ {
		for c := 0; c < size; c++ {
			if b[r][c] != 0 || visited[r][c] {
				continue
			}
			touchBlack, touchWhite := false, false
			count := 0
			stack := []weiqiPoint{{r, c}}
			visited[r][c] = true
			for len(stack) > 0 {
				p := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				count++
				for _, n := range weiqiNeighbors(size, p.r, p.c) {
					switch b[n.r][n.c] {
					case 0:
						if !visited[n.r][n.c] {
							visited[n.r][n.c] = true
							stack = append(stack, n)
						}
					case weiqiBlack:
						touchBlack = true
					case weiqiWhite:
						touchWhite = true
					}
				}
			}
			if touchBlack && !touchWhite {
				black += float64(count)
			} else if touchWhite && !touchBlack {
				white += float64(count)
			}
		}
	}
	white += WeiqiKomi
	return black, white
}

func weiqiFindSeated(st *WeiqiState, userID string) (string, int) {
	for _, color := range []int{weiqiBlack, weiqiWhite} {
		if p, ok := st.Players[weiqiColorKey(color)]; ok && p.UserID == userID {
			return weiqiColorKey(color), color
		}
	}
	return "", 0
}

func (WeiqiActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*WeiqiState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Players == nil {
		st.Players = map[string]WeiqiPlayer{}
	}
	if st.Size == 0 {
		st.Size = WeiqiDefaultSize
	}
	if st.Board == nil {
		st.Board = weiqiEmptyBoard(st.Size)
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
		if st.Status != "waiting" {
			return nil, userErr("seat_locked", "对局已开始，不能更换座位")
		}
		if existing, taken := st.Players[p.Color]; taken && existing.UserID != act.ActorID {
			return nil, userErr("seat_taken", "这个位置已经有人了")
		}
		for _, key := range []string{"black", "white"} {
			if key != p.Color && st.Players[key].UserID == act.ActorID {
				delete(st.Players, key)
			}
		}
		st.Players[p.Color] = WeiqiPlayer{UserID: act.ActorID, Name: act.ActorName}
		if len(st.Players) == 2 {
			st.Status = "playing"
			st.Turn = weiqiBlack
			st.StartedAt = act.Now
		}
		return st, nil

	case "size":
		var p struct {
			Size int `json:"size"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if p.Size != 9 && p.Size != 13 && p.Size != 19 {
			return nil, userErr("invalid_size", "棋盘只能是 9、13 或 19 路")
		}
		isPlayer := false
		for _, color := range []int{weiqiBlack, weiqiWhite} {
			if st.Players[weiqiColorKey(color)].UserID == act.ActorID {
				isPlayer = true
			}
		}
		if !act.IsController && !isPlayer {
			return nil, userErr("forbidden", "只有控制者或对局玩家可以调整棋盘")
		}
		if st.MoveCount > 0 || st.PassStreak > 0 {
			return nil, userErr("moves_started", "已经落子，不能修改棋盘大小")
		}
		st.Size = p.Size
		st.Board = weiqiEmptyBoard(p.Size)
		st.Turn = weiqiBlack
		st.Result = ""
		st.WinReason = ""
		st.BlackScore = 0
		st.WhiteScore = 0
		st.BlackCaptures = 0
		st.WhiteCaptures = 0
		st.LastMove = nil
		st.prevBoard = nil
		if len(st.Players) == 2 {
			st.Status = "playing"
		}
		return st, nil

	case "place":
		var p struct {
			R int `json:"r"`
			C int `json:"c"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Status != "playing" {
			return nil, userErr("not_playing", "对局尚未开始或已经结束")
		}
		player, seated := st.Players[weiqiColorKey(st.Turn)]
		if !seated || player.UserID != act.ActorID {
			return nil, userErr("not_your_turn", "还没轮到你落子")
		}
		if p.R < 0 || p.R >= st.Size || p.C < 0 || p.C >= st.Size {
			return nil, userErr("out_of_board", "落子位置超出棋盘")
		}
		if st.Board[p.R][p.C] != 0 {
			return nil, userErr("cell_taken", "这个位置已经有棋子了")
		}
		oldBoard := weiqiCopyBoard(st.Board)
		board := weiqiCopyBoard(st.Board)
		color := st.Turn
		opp := weiqiOther(color)
		board[p.R][p.C] = color
		captured := 0
		for _, n := range weiqiNeighbors(st.Size, p.R, p.C) {
			if board[n.r][n.c] != opp {
				continue
			}
			stones, libs := weiqiGroup(board, st.Size, n.r, n.c)
			if libs == 0 {
				for _, s := range stones {
					board[s.r][s.c] = 0
				}
				captured += len(stones)
			}
		}
		_, libs := weiqiGroup(board, st.Size, p.R, p.C)
		if libs == 0 {
			return nil, userErr("suicide", "不能下在无气的位置")
		}
		if st.prevBoard != nil && weiqiEqual(board, st.prevBoard) {
			return nil, userErr("ko", "打劫期间不能立即回提")
		}
		st.prevBoard = oldBoard
		st.Board = board
		if color == weiqiBlack {
			st.BlackCaptures += captured
		} else {
			st.WhiteCaptures += captured
		}
		st.LastMove = &WeiqiMove{R: p.R, C: p.C, Color: color}
		st.MoveCount++
		st.PassStreak = 0
		st.Turn = opp
		return st, nil

	case "pass":
		if st.Status != "playing" {
			return nil, userErr("not_playing", "对局尚未开始或已经结束")
		}
		player, seated := st.Players[weiqiColorKey(st.Turn)]
		if !seated || player.UserID != act.ActorID {
			return nil, userErr("not_your_turn", "还没轮到你")
		}
		st.PassStreak++
		st.LastMove = &WeiqiMove{R: -1, C: -1, Color: st.Turn, Pass: true}
		if st.PassStreak >= 2 {
			black, white := weiqiScore(st.Board, st.Size)
			st.BlackScore = black
			st.WhiteScore = white
			st.Status = "won"
			st.WinReason = "score"
			switch {
			case black > white:
				st.Result = "black"
			case white > black:
				st.Result = "white"
			default:
				st.Result = "draw"
			}
			return st, nil
		}
		st.Turn = weiqiOther(st.Turn)
		return st, nil

	case "resign":
		_, color := weiqiFindSeated(st, act.ActorID)
		if color == 0 {
			return nil, userErr("not_seated", "只有对局中的玩家可以认输")
		}
		if st.Status != "playing" {
			return st, nil
		}
		st.Status = "won"
		st.WinReason = "resign"
		if color == weiqiBlack {
			st.Result = "white"
		} else {
			st.Result = "black"
		}
		return st, nil

	case "restart":
		var p struct {
			Swap bool `json:"swap"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		_, color := weiqiFindSeated(st, act.ActorID)
		if !act.IsController && color == 0 {
			return nil, userErr("forbidden", "只有控制者或对局玩家可以重新开局")
		}
		if p.Swap {
			black, hasBlack := st.Players["black"]
			white, hasWhite := st.Players["white"]
			if hasBlack && hasWhite {
				st.Players["black"], st.Players["white"] = white, black
			}
		}
		st.Board = weiqiEmptyBoard(st.Size)
		st.Turn = weiqiBlack
		st.Result = ""
		st.WinReason = ""
		st.BlackScore = 0
		st.WhiteScore = 0
		st.BlackCaptures = 0
		st.WhiteCaptures = 0
		st.LastMove = nil
		st.PassStreak = 0
		st.MoveCount = 0
		st.prevBoard = nil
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
