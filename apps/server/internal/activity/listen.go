package activity

import (
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Track is one queue entry of the background listening channel.
type Track struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist,omitempty"`
	URL      string  `json:"url"`
	Duration float64 `json:"duration,omitempty"`
	AddedBy  string  `json:"addedBy,omitempty"`
}

// ListenState is the authoritative state of the "listen" background audio channel.
type ListenState struct {
	Queue        []Track  `json:"queue"`
	CurrentIndex int      `json:"currentIndex"`
	Playback     Playback `json:"playback"`
}

// ListenActivity syncs a background music queue independently of the stage.
type ListenActivity struct{}

func (ListenActivity) Kind() string { return KindListen }

func (ListenActivity) NewState() any {
	return &ListenState{
		Queue:        []Track{},
		CurrentIndex: -1,
		Playback:     Playback{Status: StatusIdle, Anchor: Anchor{Rate: 1}},
	}
}

func (ListenActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"play":         true,
		"pause":        true,
		"seek":         true,
		"next":         true,
		"prev":         true,
		"queue.add":    true,
		"playNow":      true,
		"queue.remove": true,
		"queue.clear":  true,
		"track.ended":  false,
	}
}

func (ListenActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*ListenState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	if st.Queue == nil {
		st.Queue = []Track{}
	}
	if st.CurrentIndex >= len(st.Queue) {
		st.CurrentIndex = -1
	}

	currentDuration := func() float64 {
		if st.CurrentIndex < 0 || st.CurrentIndex >= len(st.Queue) {
			return 0
		}
		return st.Queue[st.CurrentIndex].Duration
	}

	switch act.Name {
	case "play":
		var p struct {
			Index *int `json:"index"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if p.Index != nil {
			idx := *p.Index
			if idx < 0 || idx >= len(st.Queue) {
				return nil, userErr("invalid_index", "歌曲不存在")
			}
			pos := 0.0
			if idx == st.CurrentIndex && st.Playback.Status == StatusPaused {
				pos = clampPos(st.Playback.Anchor.Pos, st.Queue[idx].Duration)
			}
			st.CurrentIndex = idx
			st.Playback = playingAt(pos, act.Now)
			return st, nil
		}
		if len(st.Queue) == 0 {
			return nil, userErr("empty_queue", "播放队列还是空的")
		}
		if st.CurrentIndex < 0 {
			st.CurrentIndex = 0
		}
		switch st.Playback.Status {
		case StatusPaused:
			st.Playback = playingAt(clampPos(st.Playback.Anchor.Pos, currentDuration()), act.Now)
		case StatusIdle:
			st.Playback = playingAt(0, act.Now)
		}
		return st, nil

	case "pause":
		if st.Playback.Status != StatusPlaying || st.CurrentIndex < 0 {
			return st, nil
		}
		pos := clampPos(st.Playback.Anchor.Target(act.Now), currentDuration())
		st.Playback = pausedAt(pos, act.Now)
		return st, nil

	case "seek":
		if len(st.Queue) == 0 || st.CurrentIndex < 0 {
			return nil, userErr("empty_queue", "播放队列还是空的")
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
		pos := clampPos(p.Position, currentDuration())
		rate := 0.0
		if st.Playback.Status == StatusPlaying {
			rate = 1
		}
		st.Playback.Anchor = Anchor{Pos: pos, ServerTime: act.Now, Rate: rate}
		return st, nil

	case "next":
		if len(st.Queue) == 0 {
			return nil, userErr("empty_queue", "播放队列还是空的")
		}
		if st.CurrentIndex+1 >= len(st.Queue) {
			return nil, userErr("no_next_track", "已经是最后一首了")
		}
		st.CurrentIndex++
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "prev":
		if len(st.Queue) == 0 {
			return nil, userErr("empty_queue", "播放队列还是空的")
		}
		if st.CurrentIndex < 0 {
			st.CurrentIndex = 0
			st.Playback = playingAt(0, act.Now)
			return st, nil
		}
		if st.CurrentIndex == 0 || st.Playback.Anchor.Target(act.Now) > 3 {
			st.Playback = playingAt(0, act.Now)
			return st, nil
		}
		st.CurrentIndex--
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "queue.add":
		var p struct {
			Title    string  `json:"title"`
			Artist   string  `json:"artist"`
			URL      string  `json:"url"`
			Duration float64 `json:"duration"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(p.Title)
		if n := utf8.RuneCountInString(title); n < 1 || n > 80 {
			return nil, userErr("invalid_title", "歌曲名称需为 1–80 个字符")
		}
		artist := strings.TrimSpace(p.Artist)
		if utf8.RuneCountInString(artist) > 60 {
			return nil, userErr("invalid_artist", "歌手名不能超过 60 个字符")
		}
		urlVal, err := validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		if p.Duration < 0 || p.Duration > 4*3600 {
			return nil, userErr("invalid_duration", "时长参数不正确")
		}
		if len(st.Queue) >= 200 {
			return nil, userErr("queue_full", "播放队列已满")
		}
		track := Track{
			ID:       uuid.NewString(),
			Title:    title,
			Artist:   artist,
			URL:      urlVal,
			Duration: p.Duration,
			AddedBy:  act.ActorName,
		}
		wasEmpty := len(st.Queue) == 0
		st.Queue = append(st.Queue, track)
		if wasEmpty {
			st.CurrentIndex = 0
			st.Playback = playingAt(0, act.Now)
		}
		return st, nil

	case "playNow":
		// Append a file to the queue and immediately switch playback to it
		// (used by "文件管理" to switch the currently playing song/audio).
		var p struct {
			Title    string  `json:"title"`
			Artist   string  `json:"artist"`
			URL      string  `json:"url"`
			Duration float64 `json:"duration"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(p.Title)
		if n := utf8.RuneCountInString(title); n < 1 || n > 80 {
			return nil, userErr("invalid_title", "歌曲名称需为 1–80 个字符")
		}
		artist := strings.TrimSpace(p.Artist)
		if utf8.RuneCountInString(artist) > 60 {
			return nil, userErr("invalid_artist", "歌手名不能超过 60 个字符")
		}
		urlVal, err := validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		if p.Duration < 0 || p.Duration > 4*3600 {
			return nil, userErr("invalid_duration", "时长参数不正确")
		}
		// A song already in the playlist is switched to in place instead of
		// appending a duplicate queue entry.
		for i, existing := range st.Queue {
			if existing.URL == urlVal {
				st.CurrentIndex = i
				st.Playback = playingAt(0, act.Now)
				return st, nil
			}
		}
		if len(st.Queue) >= 200 {
			return nil, userErr("queue_full", "播放队列已满")
		}
		track := Track{
			ID:       uuid.NewString(),
			Title:    title,
			Artist:   artist,
			URL:      urlVal,
			Duration: p.Duration,
			AddedBy:  act.ActorName,
		}
		st.Queue = append(st.Queue, track)
		st.CurrentIndex = len(st.Queue) - 1
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "queue.remove":
		var p struct {
			TrackID string `json:"trackId"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		idx := -1
		for i, tr := range st.Queue {
			if tr.ID == p.TrackID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, userErr("track_not_found", "歌曲不存在")
		}
		st.Queue = append(st.Queue[:idx], st.Queue[idx+1:]...)
		if len(st.Queue) == 0 {
			st.CurrentIndex = -1
			st.Playback = idleAt(act.Now)
			return st, nil
		}
		switch {
		case idx < st.CurrentIndex:
			st.CurrentIndex--
		case idx == st.CurrentIndex:
			if st.CurrentIndex >= len(st.Queue) {
				st.CurrentIndex = 0
			}
			st.Playback = playingAt(0, act.Now)
		}
		return st, nil

	case "queue.clear":
		st.Queue = []Track{}
		st.CurrentIndex = -1
		st.Playback = idleAt(act.Now)
		return st, nil

	case "track.ended":
		var p struct {
			TrackID string `json:"trackId"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if st.Playback.Status != StatusPlaying || st.CurrentIndex < 0 || st.CurrentIndex >= len(st.Queue) {
			return st, nil
		}
		if st.Queue[st.CurrentIndex].ID != p.TrackID {
			return st, nil
		}
		if st.CurrentIndex+1 < len(st.Queue) {
			st.CurrentIndex++
			st.Playback = playingAt(0, act.Now)
		} else {
			st.Playback = idleAt(act.Now)
		}
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}
