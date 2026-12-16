package activity

import "strings"
import "unicode/utf8"

// ScreenState tracks who is currently presenting their screen on the stage.
// The actual media flows peer-to-peer over the WebRTC mesh; the server only
// enforces "one presenter at a time" and cleans up if the presenter drops.
type ScreenState struct {
	PresenterID   string `json:"presenterId"`
	PresenterName string `json:"presenterName"`
	Title         string `json:"title,omitempty"`
	StartedAt     int64  `json:"startedAt"`
}

// ScreenActivity guards the single-presenter screen sharing stage activity.
type ScreenActivity struct{}

func (ScreenActivity) Kind() string { return KindScreen }

func (ScreenActivity) NewState() any { return &ScreenState{} }

func (ScreenActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"start": true,
		"stop":  true,
	}
}

func (ScreenActivity) Apply(state any, act Action) (any, error) {
	st, ok := state.(*ScreenState)
	if !ok {
		return nil, userErr("invalid_state", "活动状态异常")
	}
	switch act.Name {
	case "start":
		if st.PresenterID != "" {
			return nil, userErr("screen_busy", "已经有成员正在共享屏幕")
		}
		var p struct {
			Title string `json:"title"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(p.Title)
		if utf8.RuneCountInString(title) > 100 {
			return nil, userErr("invalid_title", "标题不能超过 100 个字符")
		}
		st.PresenterID = act.ActorID
		st.PresenterName = act.ActorName
		st.Title = title
		st.StartedAt = act.Now
		return st, nil
	case "stop":
		// Stopping when nobody is sharing is a harmless no-op.
		*st = ScreenState{}
		return st, nil
	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}
