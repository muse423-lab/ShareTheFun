package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"sort"
	"strings"
	"unicode"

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
	sort.SliceStable(candidates, func(i, j int) bool {
		if c := naturalCompare(candidates[i].Name, candidates[j].Name); c != 0 {
			return c < 0
		}
		// All natural-order segments equal: file id ascending is the stable tiebreaker.
		return candidates[i].ID.String() < candidates[j].ID.String()
	})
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

// naturalCompare compares two names case-insensitively, treating runs of ASCII
// digits as decimal numbers ("第2集" < "第10集"). Leading zeros are ignored for
// numeric comparison; equal values continue with the following segments.
func naturalCompare(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	ia, ib := 0, 0
	for ia < len(ra) && ib < len(rb) {
		ca, cb := ra[ia], rb[ib]
		da, dbDigit := isASCIIDigit(ca), isASCIIDigit(cb)
		if da && dbDigit {
			ja := ia
			for ja < len(ra) && isASCIIDigit(ra[ja]) {
				ja++
			}
			jb := ib
			for jb < len(rb) && isASCIIDigit(rb[jb]) {
				jb++
			}
			if c := compareDigitRuns(ra[ia:ja], rb[ib:jb]); c != 0 {
				return c
			}
			ia, ib = ja, jb
			continue
		}
		fa, fb := unicode.ToLower(ca), unicode.ToLower(cb)
		if fa != fb {
			if fa < fb {
				return -1
			}
			return 1
		}
		ia++
		ib++
	}
	switch {
	case ia < len(ra):
		return 1
	case ib < len(rb):
		return -1
	default:
		return 0
	}
}

func isASCIIDigit(r rune) bool { return r >= '0' && r <= '9' }

func compareDigitRuns(a, b []rune) int {
	i, j := 0, 0
	for i < len(a) && a[i] == '0' {
		i++
	}
	for j < len(b) && b[j] == '0' {
		j++
	}
	da, dbDigits := a[i:], b[j:]
	if len(da) != len(dbDigits) {
		if len(da) < len(dbDigits) {
			return -1
		}
		return 1
	}
	for k := range da {
		if da[k] != dbDigits[k] {
			if da[k] < dbDigits[k] {
				return -1
			}
			return 1
		}
	}
	return 0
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
