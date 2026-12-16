package activity

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	DrawCanvasWidth  = 1000
	DrawCanvasHeight = 750
	DrawRoundMs      = 90_000
	DrawMaxPlayers   = 12
	DrawTotalRounds  = 3
)

// Draw phases.
const (
	DrawPhaseLobby    = "lobby"
	DrawPhaseChoosing = "choosing"
	DrawPhaseDrawing  = "drawing"
	DrawPhaseRoundEnd = "roundEnd"
	DrawPhaseEnded    = "ended"
)

type DrawPlayer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

type DrawStroke struct {
	ID     int64    `json:"id"`
	Points [][2]int `json:"points"`
	Color  string   `json:"color"`
	Width  int      `json:"width"`
}

type DrawNotice struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	At   int64  `json:"at"`
}

// DrawState is the public (broadcast) state of the draw-and-guess game.
// Secret fields are unexported so encoding/json never leaks them to clients;
// they are delivered only to the drawer via `activity.private`.
type DrawState struct {
	Phase        string         `json:"phase"`
	Round        int            `json:"round"`
	TotalRounds  int            `json:"totalRounds"`
	DrawerID     string         `json:"drawerId,omitempty"`
	DrawerName   string         `json:"drawerName,omitempty"`
	Players      []DrawPlayer   `json:"players"`
	Scores       map[string]int `json:"scores"`
	Guessed      []string       `json:"guessedUserIds"`
	Category     string         `json:"category,omitempty"`
	WordLength   int            `json:"wordLength,omitempty"`
	WordMask     string         `json:"wordMask,omitempty"`
	RevealedWord string         `json:"revealedWord,omitempty"`
	StartsAt     int64          `json:"startsAt,omitempty"`
	EndsAt       int64          `json:"endsAt,omitempty"`
	Strokes      []DrawStroke   `json:"strokes"`
	Notices      []DrawNotice   `json:"notices"`

	word         string
	candidates   []string
	nextStrokeID int64
	nextNoticeID int64
}

var (
	drawColorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	drawWordSet = []struct {
		Category string
		Words    []string
	}{
		{"水果", []string{"苹果", "香蕉", "西瓜", "葡萄", "草莓", "橘子", "柠檬", "桃子", "菠萝", "芒果"}},
		{"动物", []string{"熊猫", "长颈鹿", "企鹅", "蝴蝶", "大象", "袋鼠", "海豚", "猫头鹰", "松鼠", "螃蟹"}},
		{"日常物品", []string{"雨伞", "眼镜", "自行车", "吉他", "蛋糕", "城堡", "火箭", "灯塔", "相机", "闹钟"}},
	}
)

// DrawActivity is the draw-and-guess party game plugin.
type DrawActivity struct{}

func (DrawActivity) Kind() string { return KindDraw }

func (DrawActivity) NewState() any {
	return &DrawState{
		Phase:       DrawPhaseLobby,
		TotalRounds: DrawTotalRounds,
		Players:     []DrawPlayer{},
		Scores:      map[string]int{},
		Guessed:     []string{},
		Strokes:     []DrawStroke{},
		Notices:     []DrawNotice{},
	}
}

func (DrawActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"join":    false,
		"start":   false,
		"choose":  false,
		"stroke":  false,
		"undo":    false,
		"clear":   false,
		"guess":   false,
		"timeout": false,
		"next":    false,
	}
}

// PrivateState returns the secret payload for the drawer only.
func (DrawActivity) PrivateState(state any) map[string]any {
	st, ok := state.(*DrawState)
	if !ok || st == nil || st.DrawerID == "" {
		return nil
	}
	switch st.Phase {
	case DrawPhaseChoosing:
		if len(st.candidates) > 0 {
			return map[string]any{st.DrawerID: map[string]any{"candidates": st.candidates}}
		}
	case DrawPhaseDrawing:
		if st.word != "" {
			return map[string]any{st.DrawerID: map[string]any{"word": st.word, "category": st.Category}}
		}
	}
	return nil
}

func randomInt(n int) int {
	if n <= 1 {
		return 0
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0
	}
	return int(v.Int64())
}

func pickCandidates() (category string, words []string) {
	set := drawWordSet[randomInt(len(drawWordSet))]
	pool := append([]string(nil), set.Words...)
	// Fisher-Yates partial shuffle for 3 distinct words.
	for i := 0; i < 3 && i < len(pool); i++ {
		j := i + randomInt(len(pool)-i)
		pool[i], pool[j] = pool[j], pool[i]
	}
	if len(pool) > 3 {
		pool = pool[:3]
	}
	return set.Category, pool
}

func (d DrawActivity) addNotice(st *DrawState, now int64, text string) {
	st.nextNoticeID++
	st.Notices = append(st.Notices, DrawNotice{
		ID:   fmt.Sprintf("n%d", st.nextNoticeID),
		Text: text,
		At:   now,
	})
	if len(st.Notices) > 30 {
		st.Notices = st.Notices[len(st.Notices)-30:]
	}
}

func (d DrawActivity) inPlayers(st *DrawState, userID string) bool {
	for _, p := range st.Players {
		if p.UserID == userID {
			return true
		}
	}
	return false
}

func (d DrawActivity) playerName(st *DrawState, userID string) string {
	for _, p := range st.Players {
		if p.UserID == userID {
			return p.Name
		}
	}
	return "玩家"
}

func (d DrawActivity) beginRound(st *DrawState, round int, now int64) {
	st.Round = round
	st.Phase = DrawPhaseChoosing
	drawer := st.Players[(round-1)%len(st.Players)]
	st.DrawerID = drawer.UserID
	st.DrawerName = drawer.Name
	category, candidates := pickCandidates()
	st.Category = category
	st.candidates = candidates
	st.word = ""
	st.WordLength = 0
	st.WordMask = ""
	st.RevealedWord = ""
	st.Strokes = []DrawStroke{}
	st.Guessed = []string{}
	st.EndsAt = 0
	d.addNotice(st, now, fmt.Sprintf("第 %d 轮开始，请 %s 选词", round, drawer.Name))
}

func (d DrawActivity) finishRound(st *DrawState, now int64, reveal bool) {
	st.Phase = DrawPhaseRoundEnd
	st.RevealedWord = st.word
	st.EndsAt = 0
	if reveal {
		d.addNotice(st, now, fmt.Sprintf("全员猜中！答案是：%s", st.word))
	} else {
		d.addNotice(st, now, fmt.Sprintf("时间到！答案是：%s", st.word))
	}
}

func (d DrawActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*DrawState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Players == nil {
		st.Players = []DrawPlayer{}
	}
	if st.Scores == nil {
		st.Scores = map[string]int{}
	}
	if st.Guessed == nil {
		st.Guessed = []string{}
	}
	if st.Strokes == nil {
		st.Strokes = []DrawStroke{}
	}
	if st.Notices == nil {
		st.Notices = []DrawNotice{}
	}
	if st.TotalRounds == 0 {
		st.TotalRounds = DrawTotalRounds
	}

	switch act.Name {
	case "join":
		if d.inPlayers(st, act.ActorID) {
			return st, nil
		}
		if len(st.Players) >= DrawMaxPlayers {
			return nil, userErr("players_full", "游戏人数已满")
		}
		st.Players = append(st.Players, DrawPlayer{UserID: act.ActorID, Name: act.ActorName})
		if _, ok := st.Scores[act.ActorID]; !ok {
			st.Scores[act.ActorID] = 0
		}
		return st, nil

	case "start":
		if !act.IsController {
			return nil, userErr("forbidden", "只有控制者可以开始游戏")
		}
		if st.Phase != DrawPhaseLobby && st.Phase != DrawPhaseEnded {
			return nil, userErr("already_running", "游戏已经在进行中")
		}
		if len(st.Players) < 2 {
			return nil, userErr("not_enough_players", "至少需要 2 名玩家加入")
		}
		for _, p := range st.Players {
			st.Scores[p.UserID] = 0
		}
		st.Notices = []DrawNotice{}
		st.Guessed = []string{}
		st.RevealedWord = ""
		st.Round = 0
		d.beginRound(st, 1, act.Now)
		return st, nil

	case "choose":
		if st.Phase != DrawPhaseChoosing {
			return nil, userErr("not_choosing", "现在不是选词阶段")
		}
		if act.ActorID != st.DrawerID {
			return nil, userErr("not_drawer", "只有画手可以选词")
		}
		var p struct {
			Word string `json:"word"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		word := strings.TrimSpace(p.Word)
		valid := false
		for _, c := range st.candidates {
			if c == word {
				valid = true
				break
			}
		}
		if !valid {
			return nil, userErr("invalid_word", "请从候选词中选择一个")
		}
		st.word = word
		st.WordLength = utf8.RuneCountInString(word)
		st.WordMask = strings.Repeat("＿", st.WordLength)
		st.Phase = DrawPhaseDrawing
		st.StartsAt = act.Now
		st.EndsAt = act.Now + DrawRoundMs
		st.Strokes = []DrawStroke{}
		st.Guessed = []string{}
		st.RevealedWord = ""
		d.addNotice(st, act.Now, "画手已选好词，开始作画！")
		return st, nil

	case "stroke":
		if st.Phase != DrawPhaseDrawing {
			return nil, userErr("not_drawing", "当前不在作画阶段")
		}
		if act.ActorID != st.DrawerID {
			return nil, userErr("not_drawer", "只有画手可以画")
		}
		var p struct {
			Points [][2]int `json:"points"`
			Color  string   `json:"color"`
			Width  int      `json:"width"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if len(p.Points) == 0 || len(p.Points) > 200 {
			return nil, userErr("invalid_stroke", "笔画数据不正确")
		}
		for _, pt := range p.Points {
			if pt[0] < 0 || pt[0] > DrawCanvasWidth || pt[1] < 0 || pt[1] > DrawCanvasHeight {
				return nil, userErr("invalid_stroke", "笔画超出画布")
			}
		}
		color := p.Color
		if color == "" {
			color = "#3b2328"
		}
		if !drawColorRe.MatchString(color) {
			return nil, userErr("invalid_color", "颜色格式不正确")
		}
		width := p.Width
		if width <= 0 {
			width = 6
		}
		if width > 40 {
			return nil, userErr("invalid_width", "笔画太粗了")
		}
		if len(st.Strokes) >= 600 {
			return nil, userErr("canvas_full", "画布太满了，先清空一下吧")
		}
		st.nextStrokeID++
		st.Strokes = append(st.Strokes, DrawStroke{
			ID:     st.nextStrokeID,
			Points: p.Points,
			Color:  color,
			Width:  width,
		})
		return st, nil

	case "undo":
		if st.Phase != DrawPhaseDrawing || act.ActorID != st.DrawerID {
			return nil, userErr("not_drawer", "只有画手可以撤销笔画")
		}
		if len(st.Strokes) > 0 {
			st.Strokes = st.Strokes[:len(st.Strokes)-1]
		}
		return st, nil

	case "clear":
		if st.Phase != DrawPhaseDrawing || act.ActorID != st.DrawerID {
			return nil, userErr("not_drawer", "只有画手可以清空画布")
		}
		st.Strokes = []DrawStroke{}
		return st, nil

	case "guess":
		if !d.inPlayers(st, act.ActorID) {
			return nil, userErr("not_joined", "先加入游戏再猜哦")
		}
		if act.ActorID == st.DrawerID {
			return nil, userErr("drawer_cannot_guess", "画手不能猜自己的词")
		}
		if st.Phase != DrawPhaseDrawing {
			return nil, userErr("not_drawing", "当前不在猜词阶段")
		}
		var p struct {
			Text string `json:"text"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		text := strings.TrimSpace(p.Text)
		if n := utf8.RuneCountInString(text); n < 1 || n > 40 {
			return nil, userErr("invalid_guess", "猜词内容需为 1–40 个字符")
		}
		for _, g := range st.Guessed {
			if g == act.ActorID {
				return st, nil
			}
		}
		if strings.ToLower(text) != strings.ToLower(st.word) {
			return nil, userErr("wrong_guess", "不对哦，再想想！")
		}
		st.Guessed = append(st.Guessed, act.ActorID)
		remaining := st.EndsAt - act.Now
		if remaining < 0 {
			remaining = 0
		}
		points := 100 + int(remaining/1000)
		st.Scores[act.ActorID] += points
		st.Scores[st.DrawerID] += 50
		d.addNotice(st, act.Now, fmt.Sprintf("%s 猜中了！+%d 分", act.ActorName, points))

		allGuessed := true
		for _, p := range st.Players {
			if p.UserID == st.DrawerID {
				continue
			}
			found := false
			for _, g := range st.Guessed {
				if g == p.UserID {
					found = true
					break
				}
			}
			if !found {
				allGuessed = false
				break
			}
		}
		if allGuessed {
			d.finishRound(st, act.Now, true)
		}
		return st, nil

	case "timeout":
		if st.Phase != DrawPhaseDrawing || act.Now < st.EndsAt {
			return st, nil
		}
		d.finishRound(st, act.Now, false)
		return st, nil

	case "next":
		if !act.IsController {
			return nil, userErr("forbidden", "只有控制者可以进入下一轮")
		}
		if st.Phase != DrawPhaseRoundEnd {
			return nil, userErr("not_round_end", "当前还不能进入下一轮")
		}
		if st.Round >= st.TotalRounds {
			st.Phase = DrawPhaseEnded
			st.DrawerID = ""
			st.DrawerName = ""
			d.addNotice(st, act.Now, "游戏结束！"+drawWinnerSummary(st))
			return st, nil
		}
		d.beginRound(st, st.Round+1, act.Now)
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}

func drawWinnerSummary(st *DrawState) string {
	bestScore := -1
	var best []string
	for _, p := range st.Players {
		score := st.Scores[p.UserID]
		if score > bestScore {
			bestScore = score
			best = []string{p.Name}
		} else if score == bestScore {
			best = append(best, p.Name)
		}
	}
	if bestScore <= 0 || len(best) == 0 {
		return "本局平局～"
	}
	return fmt.Sprintf("最高分：%s（%d 分）", strings.Join(best, "、"), bestScore)
}
