package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/bilibili"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

// watchNextResolver resolves the next playable video in the same room folder
// as the current library file for server-authoritative auto-next.
type watchNextResolver struct {
	queries *db.Queries
	log     *slog.Logger
}

func newWatchNextResolver(queries *db.Queries, log *slog.Logger) *watchNextResolver {
	return &watchNextResolver{queries: queries, log: log}
}

func (r *watchNextResolver) NextWatchSource(ctx context.Context, roomID, currentFileID uuid.UUID) (*activity.WatchNextSource, error) {
	current, err := r.queries.GetRoomFile(ctx, db.GetRoomFileParams{ID: currentFileID, RoomID: roomID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	files, err := r.queries.ListRoomFiles(ctx, roomID)
	if err != nil {
		return nil, err
	}
	next := nextWatchSibling(files, current)
	if next == nil {
		return nil, nil
	}
	src := watchNextSourceFromFile(*next)
	return &src, nil
}

// nextWatchSibling picks the entry immediately after current among playable
// video siblings in the same folder. It never recurses into folders and never
// wraps around.
func nextWatchSibling(files []db.RoomFile, current db.RoomFile) *db.RoomFile {
	candidates := make([]db.RoomFile, 0, len(files))
	for _, f := range files {
		if !isPlayableWatchSibling(f, current.ParentID) {
			continue
		}
		candidates = append(candidates, f)
	}
	sortRoomFiles(candidates)
	for i := range candidates {
		if candidates[i].ID != current.ID {
			continue
		}
		if i+1 < len(candidates) {
			next := candidates[i+1]
			return &next
		}
		return nil
	}
	return nil
}

func sameParent(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// isPlayableWatchSibling reports whether f is a video item directly inside the
// folder identified by parentID that auto-next can play.
func isPlayableWatchSibling(f db.RoomFile, parentID *uuid.UUID) bool {
	if f.Kind != libraryKindItem || f.Category != libraryCategoryWatch {
		return false
	}
	if !sameParent(f.ParentID, parentID) {
		return false
	}
	if f.MediaType == nil || strings.TrimSpace(*f.MediaType) != libraryMediaVOD {
		return false
	}
	if f.Url == nil || !activity.ValidWatchMediaURL(*f.Url) {
		return false
	}
	switch strings.TrimSpace(f.Source) {
	case "", librarySourceURL, librarySourceStorage:
	case librarySourceBilibili:
		if f.Bvid == nil || !bilibili.ValidBvid(strings.TrimSpace(*f.Bvid)) || f.Cid == nil || *f.Cid <= 0 {
			return false
		}
	case librarySourceHongguo:
		if f.HongguoDramaID == nil || f.HongguoEpisodeID == nil ||
			!hongguo.ValidID(*f.HongguoDramaID) || !hongguo.ValidID(*f.HongguoEpisodeID) {
			return false
		}
	default:
		return false
	}
	return true
}

func watchNextSourceFromFile(f db.RoomFile) activity.WatchNextSource {
	src := activity.WatchNextSource{
		FileID:   f.ID.String(),
		URL:      strings.TrimSpace(derefString(f.Url)),
		Title:    f.Name,
		Duration: f.Duration,
		Direct:   f.Direct,
	}
	if f.StorageKind != nil {
		switch kind := strings.TrimSpace(*f.StorageKind); kind {
		case "emby", "jellyfin":
			src.StorageType = kind
		}
	}
	switch strings.TrimSpace(f.Source) {
	case librarySourceBilibili:
		src.Source = "bilibili"
		src.BVid = strings.TrimSpace(derefString(f.Bvid))
		if f.Cid != nil {
			src.Cid = *f.Cid
		}
		if f.LiveRoomID != nil {
			src.LiveRoomID = *f.LiveRoomID
		}
	case librarySourceHongguo:
		src.Source = "hongguo"
		src.HongguoDramaID = strings.TrimSpace(derefString(f.HongguoDramaID))
		src.HongguoEpisodeID = strings.TrimSpace(derefString(f.HongguoEpisodeID))
		src.Direct = false
	default:
		src.Source = ""
	}
	return src
}

func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}
