package activity

import (
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"sharethefun/server/internal/hongguo"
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
	// Source is "" for a normal media URL, "bilibili" when BVid/Cid are
	// resolved to a fresh stream URL at playback time, or "hongguo" when
	// DramaID/EpisodeID are resolved on demand.
	Source string `json:"source,omitempty"`
	BVid   string `json:"bvid,omitempty"`
	Cid    int64  `json:"cid,omitempty"`
	// LiveRoomID is the Bilibili live room id when Source is "bilibili" and Kind is "live".
	LiveRoomID int64 `json:"liveRoomId,omitempty"`
	// StorageType is "emby" or "jellyfin" for media-server backed stream URLs,
	// allowing the player to request an HLS transcode fallback.
	StorageType string `json:"storageType,omitempty"`
	// DramaID and EpisodeID identify a Hongguo short-drama episode.
	DramaID   string `json:"dramaId,omitempty"`
	EpisodeID string `json:"episodeId,omitempty"`
	// FileID is the room library file this source was launched from. It enables
	// server-authoritative auto-next to the following video in the same folder.
	FileID string `json:"fileId,omitempty"`
	// AutoNext marks a source started automatically after the previous video
	// finished; clients report playback failures via `autoNext.failed`.
	AutoNext bool `json:"autoNext,omitempty"`
}

// WatchState is the authoritative state of the "watch" stage activity.
type WatchState struct {
	Source   WatchSource `json:"source"`
	Playback Playback    `json:"playback"`
	// AutoNextSkipped is set once the current auto-next chain has skipped one
	// failed item; a second failure stops instead of skipping again.
	AutoNextSkipped bool `json:"autoNextSkipped,omitempty"`
}

// WatchActivity syncs a shared video timeline on the main stage.
type WatchActivity struct{}

func (WatchActivity) Kind() string { return KindWatch }

func (WatchActivity) NewState() any {
	return &WatchState{Playback: Playback{Status: StatusIdle, Anchor: Anchor{Rate: 1}}}
}

func (WatchActivity) ControlActions() map[string]bool {
	return map[string]bool{
		"source.set":      true,
		"play":            true,
		"pause":           true,
		"seek":            true,
		"ended":           false,
		"autoNext.failed": false,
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
			URL            string  `json:"url"`
			Kind           string  `json:"kind"`
			Title          string  `json:"title"`
			Duration       float64 `json:"duration"`
			Direct         bool    `json:"direct"`
			Source         string  `json:"source"`
			BVid           string  `json:"bvid"`
			Cid            int64   `json:"cid"`
			LiveRoomID     int64   `json:"liveRoomId"`
			StorageType    string  `json:"storageType"`
			FileID         string  `json:"fileId"`
			DramaID        string  `json:"dramaId"`
			EpisodeID      string  `json:"episodeId"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		kind := p.Kind
		if kind == "" {
			kind = "vod"
		}
		fileID := strings.TrimSpace(p.FileID)
		if fileID != "" {
			parsed, parseErr := uuid.Parse(fileID)
			if parseErr != nil || parsed == uuid.Nil {
				return nil, userErr("invalid_file_id", "文件信息不正确")
			}
			fileID = parsed.String()
		}
		var urlVal string
		var source, bvid, dramaID, episodeID string
		var cid, liveRoomID int64
		rawSource := strings.TrimSpace(p.Source)
		var err error
		urlVal, err = validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		if kind != "vod" && kind != "live" {
			return nil, userErr("invalid_kind", "不支持的视频类型")
		}
		if rawSource == "bilibili" && kind == "live" {
			if p.LiveRoomID <= 0 {
				return nil, userErr("invalid_bilibili", "B 站直播间信息不正确")
			}
			source = "bilibili"
			liveRoomID = p.LiveRoomID
		} else {
			source, bvid, dramaID, episodeID, cid, err = normalizeWatchSource(p.Source, p.BVid, p.DramaID, p.EpisodeID, p.Cid, kind)
			if err != nil {
				return nil, err
			}
			if source == "bilibili" && kind == "live" {
				return nil, userErr("invalid_bilibili", "B 站直播缺少直播间信息")
			}
		}
		if source == "hongguo" && p.Direct {
			return nil, userErr("invalid_hongguo", "红果短剧不支持直连播放")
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
		storageType, err := normalizeStorageType(p.StorageType)
		if err != nil {
			return nil, err
		}
		st.Source = WatchSource{
			Kind: kind, URL: urlVal, Title: title, Duration: duration, Direct: p.Direct,
			Source: source, BVid: bvid, Cid: cid, LiveRoomID: liveRoomID, StorageType: storageType,
			DramaID: dramaID, EpisodeID: episodeID, FileID: fileID,
		}
		st.AutoNextSkipped = false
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

	case "autoNext.failed":
		var p struct {
			FileID string `json:"fileId"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		if payloadFileID := strings.TrimSpace(p.FileID); payloadFileID != "" {
			if parsed, parseErr := uuid.Parse(payloadFileID); parseErr == nil {
				payloadFileID = parsed.String()
			}
			// A report about a previous (already replaced) source is stale.
			if payloadFileID != st.Source.FileID {
				return st, nil
			}
		}
		if !st.Source.AutoNext {
			return nil, userErr("no_auto_next", "当前内容不支持自动连播")
		}
		if st.AutoNextSkipped {
			return nil, userErr("auto_next_exhausted", "自动连播已跳过失败内容，不再继续")
		}
		// Without directory context the chain simply stops on the failed item.
		st.AutoNextSkipped = true
		st.Playback = idleAt(act.Now)
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}

// normalizeWatchSource validates the optional media source metadata for a
// watch source, supporting url/bilibili plus Hongguo short-drama episodes
// (vod only).
func normalizeWatchSource(source, bvid, dramaID, episodeID string, cid int64, kind string) (string, string, string, string, int64, error) {
	if strings.TrimSpace(source) == "hongguo" {
		if kind != "vod" {
			return "", "", "", "", 0, userErr("invalid_kind", "红果短剧只能作为视频点播播放")
		}
		dramaID = strings.TrimSpace(dramaID)
		episodeID = strings.TrimSpace(episodeID)
		if !hongguo.ValidID(dramaID) || !hongguo.ValidID(episodeID) {
			return "", "", "", "", 0, userErr("invalid_hongguo", "红果短剧信息不正确")
		}
		return "hongguo", "", dramaID, episodeID, 0, nil
	}
	src, bv, c, err := normalizeMediaSource(source, bvid, cid)
	if err != nil {
		return "", "", "", "", 0, err
	}
	return src, bv, "", "", c, nil
}
