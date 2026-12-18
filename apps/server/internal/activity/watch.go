package activity

import (
	"strings"
	"unicode/utf8"
)

// WatchSource describes the media shown on the main stage.
type WatchSource struct {
	// Kind is "vod" (seekable) or "live" (no pause/seek).
	Kind string `json:"kind"`
	URL  string `json:"url"`
	// Title is an optional display name.
	Title string `json:"title,omitempty"`
	// Duration in seconds; 0 means unknown.
	Duration float64 `json:"duration,omitempty"`
	// Direct means clients connect to URL themselves instead of via the proxy.
	Direct bool `json:"direct,omitempty"`
	// Source is "" for a normal media URL, or "bilibili" when BVid/Cid are
	// resolved to a fresh stream URL at playback time.
	Source string `json:"source,omitempty"`
	BVid   string `json:"bvid,omitempty"`
	Cid    int64  `json:"cid,omitempty"`
	// LiveRoomID is the Bilibili live room id when Source is "bilibili" and Kind is "live".
	LiveRoomID int64 `json:"liveRoomId,omitempty"`
}

// WatchState is the authoritative state of the "watch" stage activity.
type WatchState struct {
	Source   WatchSource `json:"source"`
	Playback Playback    `json:"playback"`
}

// WatchActivity syncs a shared video timeline on the main stage.
type WatchActivity struct{}

func (WatchActivity) Kind() string { return KindWatch }

func (WatchActivity) NewState() any {
	return &WatchState{Playback: Playback{Status: StatusIdle, Anchor: Anchor{Rate: 1}}}
}

func (WatchActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"source.set": true,
		"play":       true,
		"pause":      true,
		"seek":       true,
		"ended":      false,
	}
}

func (WatchActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*WatchState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}

	switch act.Name {
	case "source.set":
		var p struct {
			URL        string  `json:"url"`
			Kind       string  `json:"kind"`
			Title      string  `json:"title"`
			Duration   float64 `json:"duration"`
			Direct     bool    `json:"direct"`
			Source     string  `json:"source"`
			BVid       string  `json:"bvid"`
			Cid        int64   `json:"cid"`
			LiveRoomID int64   `json:"liveRoomId"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		urlVal, err := validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		kind := p.Kind
		if kind == "" {
			kind = "vod"
		}
		if kind != "vod" && kind != "live" {
			return nil, userErr("invalid_kind", "不支持的视频类型")
		}
		var source, bvid string
		var cid, liveRoomID int64
		if strings.TrimSpace(p.Source) == "bilibili" && kind == "live" {
			if p.LiveRoomID <= 0 {
				return nil, userErr("invalid_bilibili", "B 站直播间信息不正确")
			}
			source = "bilibili"
			liveRoomID = p.LiveRoomID
		} else {
			source, bvid, cid, err = normalizeMediaSource(p.Source, p.BVid, p.Cid)
			if err != nil {
				return nil, err
			}
			if source == "bilibili" && kind == "live" {
				return nil, userErr("invalid_bilibili", "B 站直播缺少直播间信息")
			}
		}
		title := strings.TrimSpace(p.Title)
		if utf8.RuneCountInString(title) > 100 {
			return nil, userErr("invalid_title", "标题不能超过 100 个字符")
		}
		if p.Duration < 0 || p.Duration > 24*3600 {
			return nil, userErr("invalid_duration", "时长参数不正确")
		}
		duration := p.Duration
		if kind == "live" {
			duration = 0
		}
		st.Source = WatchSource{
			Kind: kind, URL: urlVal, Title: title, Duration: duration, Direct: p.Direct,
			Source: source, BVid: bvid, Cid: cid, LiveRoomID: liveRoomID,
		}
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "play":
		if st.Source.URL == "" {
			return nil, userErr("no_source", "还没有设置视频")
		}
		if st.Playback.Status == StatusPlaying {
			return st, nil
		}
		pos := 0.0
		if st.Playback.Status == StatusPaused {
			pos = clampPos(st.Playback.Anchor.Pos, st.Source.Duration)
		}
		st.Playback = playingAt(pos, act.Now)
		return st, nil

	case "pause":
		if st.Playback.Status != StatusPlaying {
			return st, nil
		}
		if st.Source.Kind == "live" {
			return nil, userErr("live_not_supported", "直播中不支持暂停")
		}
		pos := clampPos(st.Playback.Anchor.Target(act.Now), st.Source.Duration)
		st.Playback = pausedAt(pos, act.Now)
		return st, nil

	case "seek":
		if st.Source.URL == "" {
			return nil, userErr("no_source", "还没有设置视频")
		}
		if st.Source.Kind == "live" {
			return nil, userErr("live_not_supported", "直播中不支持拖动进度")
		}
		var p struct {
			Position float64 `json:"position"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if !validPosition(p.Position) {
			return nil, userErr("invalid_position", "进度参数不正确")
		}
		pos := clampPos(p.Position, st.Source.Duration)
		rate := 0.0
		if st.Playback.Status == StatusPlaying {
			rate = 1
		}
		st.Playback.Anchor = Anchor{Pos: pos, ServerTime: act.Now, Rate: rate}
		return st, nil

	case "ended":
		if st.Source.URL == "" || st.Source.Kind == "live" {
			return st, nil
		}
		st.Playback = idleAt(act.Now)
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}
