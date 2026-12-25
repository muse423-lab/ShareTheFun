package activity

import (
	"math/rand/v2"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	ListenModeList    = "list"
	ListenModeOne     = "one"
	ListenModeShuffle = "shuffle"
)

// Track is one queue entry of the background listening channel.
type Track struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist,omitempty"`
	Album    string  `json:"album,omitempty"`
	URL      string  `json:"url"`
	Duration float64 `json:"duration,omitempty"`
	AddedBy  string  `json:"addedBy,omitempty"`
	// FileID links this track to its room_files entry when the playlist is
	// backed by a file-management folder.
	FileID string `json:"fileId,omitempty"`
	// Direct means clients connect to URL themselves instead of via the proxy.
	Direct bool `json:"direct,omitempty"`
	// Source is "" for a normal media URL, "bilibili" when BVid/Cid are
	// resolved at playback time, "netease" when NeteaseID is resolved, or "qq"
	// when QqMid is resolved.
	Source      string `json:"source,omitempty"`
	BVid        string `json:"bvid,omitempty"`
	Cid         int64  `json:"cid,omitempty"`
	NeteaseID   int64  `json:"neteaseId,omitempty"`
	QqMid       string `json:"qqMid,omitempty"`
	Cover       string `json:"cover,omitempty"`
	StorageType string `json:"storageType,omitempty"`
}

// ListenState is the authoritative state of the "listen" background audio channel.
type ListenState struct {
	Queue        []Track  `json:"queue"`
	CurrentIndex int      `json:"currentIndex"`
	Playback     Playback `json:"playback"`
	// Mode controls what happens when a track ends: list (default loop),
	// one (repeat current track) or shuffle.
	Mode string `json:"mode"`
	// FolderID/FolderName identify the file-management folder that currently
	// backs the playlist ("root" for the category root). Empty when the queue
	// was populated through the legacy independent-queue actions.
	FolderID   string `json:"folderId,omitempty"`
	FolderName string `json:"folderName,omitempty"`
}

type trackInput struct {
	FileID      string  `json:"fileId"`
	Title       string  `json:"title"`
	Artist      string  `json:"artist"`
	Album       string  `json:"album"`
	URL         string  `json:"url"`
	Duration    float64 `json:"duration"`
	Direct      bool    `json:"direct"`
	Source      string  `json:"source"`
	BVid        string  `json:"bvid"`
	Cid         int64   `json:"cid"`
	NeteaseID   int64   `json:"neteaseId"`
	QqMid       string  `json:"qqMid"`
	Cover       string  `json:"cover"`
	StorageType string  `json:"storageType"`
}

func validTrackCover(cover string) bool {
	if cover == "" {
		return true
	}
	if len(cover) > 2048 {
		return false
	}
	if strings.HasPrefix(cover, "http://") || strings.HasPrefix(cover, "https://") {
		return true
	}
	return strings.HasPrefix(cover, "/api/v1/rooms/") && !strings.Contains(cover, "..")
}

func buildTrack(p trackInput, actorName string) (Track, error) {
	title := strings.TrimSpace(p.Title)
	if n := utf8.RuneCountInString(title); n < 1 || n > 80 {
		return Track{}, userErr("invalid_title", "歌曲名称需为 1–80 个字符")
	}
	artist := strings.TrimSpace(p.Artist)
	if utf8.RuneCountInString(artist) > 200 {
		return Track{}, userErr("invalid_artist", "歌手名不能超过 200 个字符")
	}
	album := strings.TrimSpace(p.Album)
	if utf8.RuneCountInString(album) > 200 {
		return Track{}, userErr("invalid_album", "专辑名不能超过 200 个字符")
	}
	cover := strings.TrimSpace(p.Cover)
	if !validTrackCover(cover) {
		return Track{}, userErr("invalid_cover", "封面链接格式不正确")
	}
	storageType, err := normalizeStorageType(p.StorageType)
	if err != nil {
		return Track{}, err
	}
	urlVal, err := validateMediaURL(p.URL)
	if err != nil {
		return Track{}, err
	}
	source, bvid, qqMid, cid, neteaseID, err := normalizeTrackSource(p.Source, p.BVid, p.QqMid, p.Cid, p.NeteaseID)
	if err != nil {
		return Track{}, err
	}
	if p.Duration < 0 || p.Duration > 4*3600 {
		return Track{}, userErr("invalid_duration", "时长参数不正确")
	}
	fileID := strings.TrimSpace(p.FileID)
	if utf8.RuneCountInString(fileID) > 80 {
		return Track{}, userErr("invalid_file_id", "文件标识不正确")
	}
	return Track{
		ID:          uuid.NewString(),
		Title:       title,
		Artist:      artist,
		Album:       album,
		URL:         urlVal,
		Duration:    p.Duration,
		AddedBy:     actorName,
		FileID:      fileID,
		Direct:      p.Direct,
		Source:      source,
		BVid:        bvid,
		Cid:         cid,
		NeteaseID:   neteaseID,
		QqMid:       qqMid,
		Cover:       cover,
		StorageType: storageType,
	}, nil
}

func clampFolderName(raw string) string {
	name := strings.TrimSpace(raw)
	if utf8.RuneCountInString(name) > 80 {
		name = string([]rune(name)[:80])
	}
	return name
}

// ListenActivity syncs a background music queue independently of the stage.
type ListenActivity struct{}

func (ListenActivity) Kind() string { return KindListen }

func (ListenActivity) NewState() any {
	return &ListenState{
		Queue:        []Track{},
		CurrentIndex: -1,
		Playback:     Playback{Status: StatusIdle, Anchor: Anchor{Rate: 1}},
		Mode:         ListenModeList,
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
		"playFolder":   true,
		"queue.sync":   true,
		"queue.remove": true,
		"queue.clear":  true,
		"mode.set":     true,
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
	if st.Mode == "" {
		st.Mode = ListenModeList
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
			Title       string  `json:"title"`
			Artist      string  `json:"artist"`
			Album       string  `json:"album"`
			URL         string  `json:"url"`
			Duration    float64 `json:"duration"`
			Direct      bool    `json:"direct"`
			Source      string  `json:"source"`
			BVid        string  `json:"bvid"`
			Cid         int64   `json:"cid"`
			NeteaseID   int64   `json:"neteaseId"`
			QqMid       string  `json:"qqMid"`
			Cover       string  `json:"cover"`
			StorageType string  `json:"storageType"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(p.Title)
		if n := utf8.RuneCountInString(title); n < 1 || n > 80 {
			return nil, userErr("invalid_title", "歌曲名称需为 1–80 个字符")
		}
		artist := strings.TrimSpace(p.Artist)
		if utf8.RuneCountInString(artist) > 200 {
			return nil, userErr("invalid_artist", "歌手名不能超过 200 个字符")
		}
		album := strings.TrimSpace(p.Album)
		if utf8.RuneCountInString(album) > 200 {
			return nil, userErr("invalid_album", "专辑名不能超过 200 个字符")
		}
		cover := strings.TrimSpace(p.Cover)
		if !validTrackCover(cover) {
			return nil, userErr("invalid_cover", "封面链接格式不正确")
		}
		storageType, err := normalizeStorageType(p.StorageType)
		if err != nil {
			return nil, err
		}
		urlVal, err := validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		source, bvid, qqMid, cid, neteaseID, err := normalizeTrackSource(p.Source, p.BVid, p.QqMid, p.Cid, p.NeteaseID)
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
			ID:          uuid.NewString(),
			Title:       title,
			Artist:      artist,
			Album:       album,
			URL:         urlVal,
			Duration:    p.Duration,
			AddedBy:     act.ActorName,
			Direct:      p.Direct,
			Source:      source,
			BVid:        bvid,
			Cid:         cid,
			NeteaseID:   neteaseID,
			QqMid:       qqMid,
			Cover:       cover,
			StorageType: storageType,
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
			Title       string  `json:"title"`
			Artist      string  `json:"artist"`
			Album       string  `json:"album"`
			URL         string  `json:"url"`
			Duration    float64 `json:"duration"`
			Direct      bool    `json:"direct"`
			Source      string  `json:"source"`
			BVid        string  `json:"bvid"`
			Cid         int64   `json:"cid"`
			NeteaseID   int64   `json:"neteaseId"`
			QqMid       string  `json:"qqMid"`
			Cover       string  `json:"cover"`
			StorageType string  `json:"storageType"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(p.Title)
		if n := utf8.RuneCountInString(title); n < 1 || n > 80 {
			return nil, userErr("invalid_title", "歌曲名称需为 1–80 个字符")
		}
		artist := strings.TrimSpace(p.Artist)
		if utf8.RuneCountInString(artist) > 200 {
			return nil, userErr("invalid_artist", "歌手名不能超过 200 个字符")
		}
		album := strings.TrimSpace(p.Album)
		if utf8.RuneCountInString(album) > 200 {
			return nil, userErr("invalid_album", "专辑名不能超过 200 个字符")
		}
		cover := strings.TrimSpace(p.Cover)
		if !validTrackCover(cover) {
			return nil, userErr("invalid_cover", "封面链接格式不正确")
		}
		storageType, err := normalizeStorageType(p.StorageType)
		if err != nil {
			return nil, err
		}
		urlVal, err := validateMediaURL(p.URL)
		if err != nil {
			return nil, err
		}
		source, bvid, qqMid, cid, neteaseID, err := normalizeTrackSource(p.Source, p.BVid, p.QqMid, p.Cid, p.NeteaseID)
		if err != nil {
			return nil, err
		}
		if p.Duration < 0 || p.Duration > 4*3600 {
			return nil, userErr("invalid_duration", "时长参数不正确")
		}
		// A song already in the playlist is switched to in place instead of
		// appending a duplicate queue entry.
		for i, existing := range st.Queue {
			sameBili := source == "bilibili" && existing.Source == "bilibili" && existing.BVid == bvid && existing.Cid == cid
			sameNetease := source == "netease" && existing.Source == "netease" && existing.NeteaseID == neteaseID
			sameQQ := source == "qq" && existing.Source == "qq" && existing.QqMid == qqMid
			if existing.URL == urlVal || sameBili || sameNetease || sameQQ {
				st.CurrentIndex = i
				st.Playback = playingAt(0, act.Now)
				return st, nil
			}
		}
		if len(st.Queue) >= 200 {
			return nil, userErr("queue_full", "播放队列已满")
		}
		track := Track{
			ID:          uuid.NewString(),
			Title:       title,
			Artist:      artist,
			Album:       album,
			URL:         urlVal,
			Duration:    p.Duration,
			AddedBy:     act.ActorName,
			Direct:      p.Direct,
			Source:      source,
			BVid:        bvid,
			Cid:         cid,
			NeteaseID:   neteaseID,
			QqMid:       qqMid,
			Cover:       cover,
			StorageType: storageType,
		}
		st.Queue = append(st.Queue, track)
		st.CurrentIndex = len(st.Queue) - 1
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "playFolder":
		// Replace the playlist with the contents of a file-management folder
		// and start playing the chosen file inside it.
		var p struct {
			FolderID    string       `json:"folderId"`
			FolderName  string       `json:"folderName"`
			StartFileID string       `json:"startFileId"`
			Tracks      []trackInput `json:"tracks"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		folderID := strings.TrimSpace(p.FolderID)
		if folderID == "" || utf8.RuneCountInString(folderID) > 80 {
			return nil, userErr("invalid_folder", "播放列表不正确")
		}
		if len(p.Tracks) == 0 {
			return nil, userErr("empty_playlist", "播放列表还是空的")
		}
		if len(p.Tracks) > 200 {
			return nil, userErr("queue_full", "播放队列已满")
		}
		tracks := make([]Track, 0, len(p.Tracks))
		for _, in := range p.Tracks {
			tr, err := buildTrack(in, act.ActorName)
			if err != nil {
				return nil, err
			}
			tracks = append(tracks, tr)
		}
		start := 0
		if startID := strings.TrimSpace(p.StartFileID); startID != "" {
			for i, tr := range tracks {
				if tr.FileID == startID {
					start = i
					break
				}
			}
		}
		st.Queue = tracks
		st.CurrentIndex = start
		st.FolderID = folderID
		st.FolderName = clampFolderName(p.FolderName)
		st.Playback = playingAt(0, act.Now)
		return st, nil

	case "queue.sync":
		// Refresh a folder-backed playlist after the folder's files change,
		// keeping the current track (and its playback position) when possible.
		var p struct {
			FolderID   string       `json:"folderId"`
			FolderName string       `json:"folderName"`
			Tracks     []trackInput `json:"tracks"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		folderID := strings.TrimSpace(p.FolderID)
		if folderID == "" || utf8.RuneCountInString(folderID) > 80 {
			return nil, userErr("invalid_folder", "播放列表不正确")
		}
		if len(p.Tracks) > 200 {
			return nil, userErr("queue_full", "播放队列已满")
		}
		tracks := make([]Track, 0, len(p.Tracks))
		for _, in := range p.Tracks {
			tr, err := buildTrack(in, act.ActorName)
			if err != nil {
				return nil, err
			}
			tracks = append(tracks, tr)
		}
		var (
			hasCurrent bool
			current    Track
		)
		if st.CurrentIndex >= 0 && st.CurrentIndex < len(st.Queue) {
			hasCurrent = true
			current = st.Queue[st.CurrentIndex]
		}
		oldByFile := make(map[string]Track, len(st.Queue))
		oldByURL := make(map[string]Track, len(st.Queue))
		for _, tr := range st.Queue {
			if tr.FileID != "" {
				oldByFile[tr.FileID] = tr
			}
			oldByURL[tr.URL] = tr
		}
		for i := range tracks {
			old, ok := oldByFile[tracks[i].FileID]
			if !ok && tracks[i].FileID == "" {
				old, ok = oldByURL[tracks[i].URL]
			}
			if ok {
				if old.ID != "" {
					tracks[i].ID = old.ID
				}
				if tracks[i].AddedBy == "" {
					tracks[i].AddedBy = old.AddedBy
				}
			}
		}
		st.FolderID = folderID
		st.FolderName = clampFolderName(p.FolderName)
		st.Queue = tracks
		if len(tracks) == 0 {
			st.CurrentIndex = -1
			st.Playback = idleAt(act.Now)
			return st, nil
		}
		if hasCurrent {
			for i, tr := range tracks {
				if current.FileID != "" && tr.FileID == current.FileID {
					st.CurrentIndex = i
					return st, nil
				}
				if tr.URL == current.URL {
					st.CurrentIndex = i
					return st, nil
				}
			}
		}
		st.CurrentIndex = 0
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
		st.FolderID = ""
		st.FolderName = ""
		st.Playback = idleAt(act.Now)
		return st, nil

	case "mode.set":
		var p struct {
			Mode string `json:"mode"`
		}
		if err := decodePayload(act.Payload, &p); err != nil {
			return nil, err
		}
		switch p.Mode {
		case ListenModeList, ListenModeOne, ListenModeShuffle:
			st.Mode = p.Mode
			return st, nil
		default:
			return nil, userErr("invalid_mode", "播放模式不正确")
		}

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
		switch st.Mode {
		case ListenModeOne:
			// Repeat the current track from the start.
			st.Playback = playingAt(0, act.Now)
		case ListenModeShuffle:
			if len(st.Queue) > 1 {
				next := rand.IntN(len(st.Queue) - 1)
				if next >= st.CurrentIndex {
					next++
				}
				st.CurrentIndex = next
			}
			st.Playback = playingAt(0, act.Now)
		default:
			// List loop: advance and wrap from the last track to the first.
			if st.CurrentIndex+1 < len(st.Queue) {
				st.CurrentIndex++
			} else {
				st.CurrentIndex = 0
			}
			st.Playback = playingAt(0, act.Now)
		}
		return st, nil

	default:
		return nil, userErr("unknown_action", "未知操作")
	}
}
