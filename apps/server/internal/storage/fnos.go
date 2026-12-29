package storage

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type fnosPathKind string

const (
	fnosPathRoot      fnosPathKind = "root"
	fnosPathVlib      fnosPathKind = "vlib"
	fnosPathVdir      fnosPathKind = "vdir"
	fnosPathVplay     fnosPathKind = "vplay"
	fnosPathMroot     fnosPathKind = "mroot"
	fnosPathMalbum    fnosPathKind = "malbum"
	fnosPathMplaylist fnosPathKind = "mplaylist"
	fnosPathMtrack    fnosPathKind = "mtrack"
)

type fnosParsedPath struct {
	Category      string
	Kind          fnosPathKind
	Guid          string
	LibraryGUID   string
	ContainerGUID string
	Guids         []string
	Segments      []string
	Sub           string
	Dir           string
}

func fnosEncodeGUID(guid string) string {
	if validMediaID(guid) {
		return guid
	}
	return "~" + base64.RawURLEncoding.EncodeToString([]byte(guid))
}

func fnosDecodeGUID(seg string) (string, bool) {
	if strings.HasPrefix(seg, "~") {
		raw, err := base64.RawURLEncoding.DecodeString(seg[1:])
		if err != nil || len(raw) == 0 || len(raw) > 512 {
			return "", false
		}
		guid := string(raw)
		if strings.TrimSpace(guid) == "" {
			return "", false
		}
		return guid, true
	}
	if !validMediaID(seg) {
		return "", false
	}
	return seg, true
}

func parseFnosPath(dir string) (fnosParsedPath, bool) {
	norm, err := NormalizePath(dir)
	if err != nil {
		return fnosParsedPath{}, false
	}
	if norm == "" {
		return fnosParsedPath{Kind: fnosPathRoot}, true
	}
	parts := strings.Split(norm, "/")
	p := fnosParsedPath{Dir: norm, Segments: parts}
	switch parts[0] {
	case "vlib":
		if len(parts) != 2 {
			return fnosParsedPath{}, false
		}
		guid, ok := fnosDecodeGUID(parts[1])
		if !ok {
			return fnosParsedPath{}, false
		}
		p.Category = "watch"
		p.Kind = fnosPathVlib
		p.Guid = guid
		p.LibraryGUID = guid
		return p, true
	case "vdir":
		if len(parts) < 3 {
			return fnosParsedPath{}, false
		}
		guids := make([]string, 0, len(parts)-1)
		for _, seg := range parts[1:] {
			guid, ok := fnosDecodeGUID(seg)
			if !ok {
				return fnosParsedPath{}, false
			}
			guids = append(guids, guid)
		}
		p.Category = "watch"
		p.Kind = fnosPathVdir
		p.Guids = guids
		p.LibraryGUID = guids[0]
		p.ContainerGUID = guids[len(guids)-1]
		p.Guid = p.ContainerGUID
		return p, true
	case "vplay":
		if len(parts) != 2 {
			return fnosParsedPath{}, false
		}
		guid, ok := fnosDecodeGUID(parts[1])
		if !ok {
			return fnosParsedPath{}, false
		}
		p.Category = "watch"
		p.Kind = fnosPathVplay
		p.Guid = guid
		return p, true
	case "mroot":
		if len(parts) != 2 {
			return fnosParsedPath{}, false
		}
		switch parts[1] {
		case "songs", "albums", "playlists":
		default:
			return fnosParsedPath{}, false
		}
		p.Category = "listen"
		p.Kind = fnosPathMroot
		p.Sub = parts[1]
		return p, true
	case "malbum", "mplaylist", "mtrack":
		if len(parts) != 2 {
			return fnosParsedPath{}, false
		}
		guid, ok := fnosDecodeGUID(parts[1])
		if !ok {
			return fnosParsedPath{}, false
		}
		p.Category = "listen"
		switch parts[0] {
		case "malbum":
			p.Kind = fnosPathMalbum
		case "mplaylist":
			p.Kind = fnosPathMplaylist
		default:
			p.Kind = fnosPathMtrack
		}
		p.Guid = guid
		return p, true
	default:
		return fnosParsedPath{}, false
	}
}

// ParseFnosPlayablePath parses a playable fnOS path (vplay/<guid> or
// mtrack/<guid>) and returns the decoded upstream guid and room media type.
func ParseFnosPlayablePath(rel string) (guid, mediaType string, ok bool) {
	p, ok := parseFnosPath(rel)
	if !ok {
		return "", "", false
	}
	switch p.Kind {
	case fnosPathVplay:
		return p.Guid, "vod", true
	case fnosPathMtrack:
		return p.Guid, "audio", true
	default:
		return "", "", false
	}
}

// ListCategory lists entries for a fnOS connection using the requested
// category ("watch" for 飞牛影视, "listen" for 飞牛音乐). Other storage kinds
// fall back to List and ignore the category.
func (s *Service) ListCategory(ctx context.Context, cfg Config, dir, category string) ([]Entry, error) {
	if cfg.Kind != KindFnos {
		return s.List(ctx, cfg, dir)
	}
	category = strings.TrimSpace(category)
	if category == "" {
		category = "watch"
	}
	if category != "watch" && category != "listen" {
		return nil, fmt.Errorf("%w: 分类只能是 watch 或 listen", ErrInvalidConfig)
	}
	parsed, ok := parseFnosPath(dir)
	if !ok {
		return nil, ErrInvalidPath
	}
	if parsed.Kind != fnosPathRoot && parsed.Category != category {
		return nil, ErrInvalidPath
	}
	if err := fnosValidateConfig(cfg); err != nil {
		return nil, err
	}
	if category == "watch" {
		return s.fnosWatchList(ctx, cfg, parsed)
	}
	return s.fnosMusicList(ctx, cfg, parsed)
}

// ---- text helpers ----

func fnosCleanText(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var b strings.Builder
	lastSpace := false
	for _, r := range s {
		if r == '\r' || r == '\n' || r == '\t' || r == '\f' || r == '\v' || unicode.IsControl(r) {
			r = ' '
		}
		if unicode.IsSpace(r) {
			if !lastSpace {
				b.WriteRune(' ')
			}
			lastSpace = true
			continue
		}
		lastSpace = false
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

func fnosTruncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	rs := []rune(s)
	return string(rs[:max])
}

func fnosJoinPathBase(dirBase, guid string) string {
	seg := fnosEncodeGUID(guid)
	if strings.TrimSpace(dirBase) == "" {
		return seg
	}
	return strings.TrimRight(dirBase, "/") + "/" + seg
}

// ---- MIME helpers ----

func fnosExtFromName(name string) string {
	name = strings.TrimSpace(strings.ReplaceAll(name, "\\", "/"))
	if i := strings.IndexAny(name, "?#"); i >= 0 {
		name = name[:i]
	}
	name = strings.TrimRight(name, "/")
	if name == "" {
		return ""
	}
	base := name
	if i := strings.LastIndex(base, "/"); i >= 0 {
		base = base[i+1:]
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(base), "."))
	if ext == "" || len(ext) > 16 {
		return ""
	}
	for _, r := range ext {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			continue
		}
		return ""
	}
	return ext
}

func fnosNormalizeContainer(raw, fileName string) string {
	raw = strings.ToLower(strings.TrimSpace(raw))
	if i := strings.Index(raw, ","); i >= 0 {
		raw = raw[:i]
	}
	raw = strings.TrimSpace(strings.TrimPrefix(raw, "."))
	if raw != "" && len(raw) <= 16 && !strings.ContainsAny(raw, "/\\ ?#") {
		valid := true
		for _, r := range raw {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
				continue
			}
			valid = false
			break
		}
		if valid {
			return raw
		}
	}
	return fnosExtFromName(fileName)
}

func fnosMediaMime(fileName, container string) string {
	ext := fnosExtFromName(fileName)
	if ext == "" {
		ext = fnosNormalizeContainer(container, "")
	}
	switch ext {
	case "mp4", "m4v":
		return "video/mp4"
	case "webm":
		return "video/webm"
	case "mkv":
		return "video/x-matroska"
	case "mov":
		return "video/quicktime"
	case "flv":
		return "video/x-flv"
	case "avi":
		return "video/x-msvideo"
	case "ts":
		return "video/mp2t"
	case "wmv":
		return "video/x-ms-wmv"
	case "3gp":
		return "video/3gpp"
	case "mp3", "mpeg":
		return "audio/mpeg"
	case "flac":
		return "audio/flac"
	case "m4a":
		return "audio/mp4"
	case "aac":
		return "audio/aac"
	case "ogg", "oga":
		return "audio/ogg"
	case "wav":
		return "audio/wav"
	case "opus":
		return "audio/opus"
	case "wma":
		return "audio/x-ms-wma"
	case "ape":
		return "audio/x-ape"
	default:
		return ""
	}
}

func fnosIsGenericContentType(ct string) bool {
	base := fnosContentTypeBase(ct)
	return base == "" || base == "application/octet-stream" || base == "binary/octet-stream" ||
		base == "application/binary" || strings.Contains(base, "html") || strings.Contains(base, "xhtml")
}

func fnosFinalContentType(upstream, fileName, container string) string {
	ct := strings.TrimSpace(upstream)
	base := fnosContentTypeBase(ct)
	if base != "" && !fnosIsGenericContentType(ct) && !strings.HasPrefix(base, "text/") &&
		base != "application/json" && base != "text/json" && !strings.HasSuffix(base, "+json") {
		return ct
	}
	if mimeType := fnosMediaMime(fileName, container); mimeType != "" {
		return mimeType
	}
	if ct == "" || fnosIsGenericContentType(ct) || strings.HasPrefix(base, "text/") || strings.HasSuffix(base, "+json") {
		return "application/octet-stream"
	}
	return ct
}

func fnosDispositionFilename(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if _, params, err := mime.ParseMediaType(raw); err == nil {
		if fn := strings.TrimSpace(params["filename"]); fn != "" {
			return fn
		}
	}
	lower := strings.ToLower(raw)
	if i := strings.Index(lower, "filename="); i >= 0 {
		v := strings.TrimSpace(raw[i+len("filename="):])
		if j := strings.Index(v, ";"); j >= 0 {
			v = v[:j]
		}
		return strings.Trim(strings.TrimSpace(v), `"`)
	}
	return ""
}

// ---- video (watch) ----

type fnosMediaLib struct {
	GUID     string
	Title    string
	Category string
	Poster   string
}

func fnosMapPoster(m map[string]any) string {
	groups := [][]string{
		{"poster", "posterPath", "poster_path", "posterUrl", "poster_url", "posterGuid", "poster_guid"},
		{"cover", "coverPath", "cover_path", "coverUrl", "cover_url", "coverId", "cover_id"},
		{"image", "thumb", "thumbnail", "backdrop", "backdropPath", "backdrop_path"},
	}
	for _, keys := range groups {
		for _, key := range keys {
			v, ok := fnosGet(m, key)
			if !ok {
				continue
			}
			if s := fnosAnyString(v); s != "" {
				return s
			}
			if inner, ok := v.(map[string]any); ok {
				if s := fnosStr(inner, "path", "url", "guid", "id", "poster", "posterPath", "poster_path"); s != "" {
					return s
				}
			}
		}
	}
	return ""
}

func fnosMapFileName(m map[string]any) string {
	return fnosStr(m, "fileName", "file_name", "filename", "filePath", "file_path",
		"path", "mediaPath", "media_path", "videoPath", "video_path")
}

func fnosVideoType(m map[string]any) string {
	raw := strings.ToLower(strings.TrimSpace(fnosStr(m, "type", "itemType", "item_type", "mediaType", "media_type", "kind", "category")))
	switch raw {
	case "movie", "film":
		return "movie"
	case "tv", "series", "show", "tvshow", "tv_show", "tvseries", "tv_series":
		return "series"
	case "season":
		return "season"
	case "episode", "ep":
		return "episode"
	case "video", "videofile", "video_file", "file":
		return "video"
	case "directory", "folder", "dir":
		return "folder"
	}
	if b, ok := fnosBool(m, "isFolder", "is_folder", "folder"); ok && b {
		return "folder"
	}
	return ""
}

func fnosVideoSize(m map[string]any) int64 {
	if f, ok := fnosNum(m, "size", "fileSize", "file_size"); ok && f > 0 {
		return int64(f)
	}
	return 0
}

func fnosVideoContainerFor(m map[string]any) string {
	fileName := fnosMapFileName(m)
	raw := fnosStr(m, "container", "ext", "extension", "format", "videoType", "video_type")
	return fnosNormalizeContainer(raw, fileName)
}

func fnosVideoDurationSeconds(m map[string]any, typ string) float64 {
	dur, _ := fnosNum(m, "duration", "durationSeconds", "duration_seconds", "durationSec", "duration_sec")
	runtime, _ := fnosNum(m, "runtime", "runtimeMinutes", "runtime_minutes", "runtimeMin")
	if typ == "episode" {
		if dur > 0 {
			return dur
		}
		if runtime > 0 {
			return runtime * 60
		}
		return 0
	}
	if runtime > 0 {
		return runtime * 60
	}
	if dur > 0 {
		return dur
	}
	return 0
}

func fnosVideoSeriesTitle(m map[string]any, fallback string) string {
	if s := fnosCleanText(fnosStr(m, "tvTitle", "tv_title", "seriesTitle", "series_title",
		"seriesName", "series_name", "tvName", "tv_name", "showTitle", "show_title",
		"parentTitle", "parent_title")); s != "" {
		return s
	}
	for _, key := range []string{"tv", "series", "show", "parent"} {
		if inner, ok := fnosGetMap(m, key); ok {
			if s := fnosCleanText(fnosStr(inner, "title", "name", "tvTitle", "tv_title", "seriesTitle", "series_title")); s != "" {
				return s
			}
		}
	}
	return fnosCleanText(fallback)
}

func fnosVideoSeasonNumber(m map[string]any) int {
	for _, key := range []string{"seasonNumber", "season_number", "seasonNo", "season_no", "seasonIndex", "season_index", "season"} {
		v, ok := fnosGet(m, key)
		if !ok {
			continue
		}
		if n, okInt := fnosAnyInt(v); okInt && n > 0 {
			return n
		}
		if inner, ok := v.(map[string]any); ok {
			if n, okInt := fnosInt(inner, "number", "seasonNumber", "season_number", "index"); okInt && n > 0 {
				return n
			}
		}
	}
	return 0
}

func fnosVideoEpisodeNumber(m map[string]any) int {
	for _, key := range []string{"episodeNumber", "episode_number", "episodeNo", "episode_no",
		"episodeIndex", "episode_index", "episodeNum", "episode_num", "episode", "episodeSort", "episode_sort"} {
		v, ok := fnosGet(m, key)
		if !ok {
			continue
		}
		if n, okInt := fnosAnyInt(v); okInt && n > 0 {
			return n
		}
	}
	return 0
}

func fnosVideoSeasonDisplayName(m map[string]any) string {
	title := fnosCleanText(fnosStr(m, "title", "name", "seasonTitle", "season_title", "seasonName", "season_name"))
	if title != "" {
		return fnosTruncateRunes(title, 80)
	}
	if n := fnosVideoSeasonNumber(m); n > 0 {
		return fmt.Sprintf("第%d季", n)
	}
	return "季"
}

func fnosVideoDisplayName(m map[string]any, typ, seriesFallback, seasonFallback string) string {
	if typ == "episode" {
		series := fnosVideoSeriesTitle(m, seriesFallback)
		if series == "" {
			series = "剧集"
		}
		season := fnosVideoSeasonNumber(m)
		if season <= 0 {
			season = 1
		}
		ep := fnosVideoEpisodeNumber(m)
		if ep > 0 {
			var suffix string
			if season <= 1 {
				suffix = fmt.Sprintf(" 第%d集", ep)
			} else {
				suffix = fmt.Sprintf(" S%02dE%02d", season, ep)
			}
			if utf8.RuneCountInString(suffix) >= 80 {
				return fnosTruncateRunes(strings.TrimSpace(suffix), 80)
			}
			maxSeries := 80 - utf8.RuneCountInString(suffix)
			sr := []rune(series)
			if len(sr) > maxSeries {
				series = string(sr[:maxSeries])
			}
			series = strings.TrimRight(series, " ")
			name := series + suffix
			if utf8.RuneCountInString(name) > 80 {
				name = fnosTruncateRunes(name, 80)
			}
			return name
		}
		title := fnosCleanText(fnosStr(m, "title", "name", "episodeTitle", "episode_title"))
		if title == "" {
			title = "未命名"
		}
		return fnosTruncateRunes(title, 80)
	}
	title := fnosCleanText(fnosMapTitle(m))
	if title == "" {
		title = "未命名"
	}
	return fnosTruncateRunes(title, 80)
}

func fnosVideoMetaFromItem(m map[string]any) fnosMeta {
	typ := fnosVideoType(m)
	title := ""
	switch typ {
	case "season":
		title = fnosVideoSeasonDisplayName(m)
	case "episode":
		title = fnosVideoDisplayName(m, typ, "", "")
	default:
		title = fnosCleanText(fnosMapTitle(m))
	}
	if title != "" {
		title = fnosTruncateRunes(title, 80)
	}
	fileName := fnosMapFileName(m)
	return fnosMeta{
		title:        title,
		poster:       fnosMapPoster(m),
		fileName:     fileName,
		container:    fnosVideoContainerFor(m),
		size:         fnosVideoSize(m),
		typ:          typ,
		seasonNumber: fnosVideoSeasonNumber(m),
	}
}

func (s *Service) fnosVideoPlayableEntry(cfg Config, m map[string]any, typ, seriesFallback, seasonFallback string) (Entry, bool) {
	guid := fnosMapGUID(m)
	if guid == "" {
		return Entry{}, false
	}
	name := fnosVideoDisplayName(m, typ, seriesFallback, seasonFallback)
	meta := fnosVideoMetaFromItem(m)
	meta.title = name
	if meta.typ == "" {
		meta.typ = typ
	}
	s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, meta)
	display := ""
	if typ == "episode" {
		seriesTitle := fnosVideoSeriesTitle(m, seriesFallback)
		seasonTitle := fnosCleanText(seasonFallback)
		if inner, ok := fnosGetMap(m, "season"); ok {
			if st := fnosVideoSeasonDisplayName(inner); st != "" {
				seasonTitle = st
			}
		}
		parts := make([]string, 0, 2)
		if seriesTitle != "" {
			parts = append(parts, seriesTitle)
		}
		if seasonTitle != "" && !strings.EqualFold(seasonTitle, seriesTitle) {
			parts = append(parts, seasonTitle)
		}
		display = strings.Join(parts, " · ")
	}
	return Entry{
		Name:         name,
		Path:         "vplay/" + fnosEncodeGUID(guid),
		IsDir:        false,
		Size:         fnosVideoSize(m),
		MediaType:    "vod",
		ItemType:     typ,
		HasThumbnail: meta.poster != "",
		DisplayPath:  display,
		Duration:     fnosVideoDurationSeconds(m, typ),
		Container:    meta.container,
	}, true
}

func fnosVideoDirItemType(typ string) string {
	switch typ {
	case "series":
		return "series"
	case "season":
		return "season"
	default:
		return "folder"
	}
}

func (s *Service) fnosMapVideoChildren(cfg Config, items []map[string]any, dirBase, seriesFallback, seasonFallback string) []Entry {
	out := make([]Entry, 0, len(items))
	for _, raw := range items {
		m := fnosUnwrapEntity(raw, "item", "media")
		guid := fnosMapGUID(m)
		if guid == "" {
			continue
		}
		typ := fnosVideoType(m)
		switch typ {
		case "series", "folder", "season":
			name := ""
			if typ == "season" {
				name = fnosVideoSeasonDisplayName(m)
			} else {
				name = fnosCleanText(fnosMapTitle(m))
				if name == "" {
					if typ == "series" {
						name = "剧集"
					} else {
						name = "目录"
					}
				}
				name = fnosTruncateRunes(name, 80)
			}
			meta := fnosVideoMetaFromItem(m)
			meta.title = name
			if meta.typ == "" {
				meta.typ = typ
			}
			s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, meta)
			out = append(out, Entry{
				Name:         name,
				Path:         fnosJoinPathBase(dirBase, guid),
				IsDir:        true,
				ItemType:     fnosVideoDirItemType(typ),
				HasThumbnail: meta.poster != "",
			})
		case "movie", "video", "episode":
			if e, ok := s.fnosVideoPlayableEntry(cfg, m, typ, seriesFallback, seasonFallback); ok {
				out = append(out, e)
			}
		default:
			// Ignore non-video / unknown item types.
		}
	}
	return out
}

func fnosVideoLibraryBody(guid string) map[string]any {
	return map[string]any{
		"ancestor_guid":         guid,
		"tags":                  map[string]any{"type": []string{"Movie", "TV", "Directory", "Video"}},
		"exclude_grouped_video": 1,
		"sort_type":             "DESC",
		"sort_column":           "create_time",
	}
}

func fnosVideoDirBody(guid string) map[string]any {
	return map[string]any{"parent_guid": guid}
}

func (s *Service) fnosVideoLibraries(ctx context.Context, cfg Config) ([]fnosMediaLib, error) {
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodGet, "/v/api/v1/mediadb/list", nil, nil)
	if err != nil {
		return nil, err
	}
	items, _, err := fnosExtractObjects(data)
	if err != nil {
		return nil, err
	}
	libs := make([]fnosMediaLib, 0, len(items))
	for _, raw := range items {
		m := fnosUnwrapEntity(raw, "library", "media", "item")
		guid := fnosMapGUID(m)
		if guid == "" {
			continue
		}
		title := fnosCleanText(fnosMapTitle(m))
		poster := fnosMapPoster(m)
		category := fnosStr(m, "category", "type")
		s.fnosStoreMeta(cfg, fnosSideVideo, "vlib", guid, fnosMeta{title: title, poster: poster, typ: "library"})
		libs = append(libs, fnosMediaLib{GUID: guid, Title: title, Category: category, Poster: poster})
	}
	return libs, nil
}

func (s *Service) fnosLibraryMeta(ctx context.Context, cfg Config, guid string) (fnosMeta, error) {
	if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vlib", guid); ok && meta.title != "" && meta.poster != "" {
		return meta, nil
	}
	libs, err := s.fnosVideoLibraries(ctx, cfg)
	if err != nil {
		return fnosMeta{}, err
	}
	for _, lib := range libs {
		if lib.GUID == guid {
			return fnosMeta{title: lib.Title, poster: lib.Poster, typ: "library"}, nil
		}
	}
	return fnosMeta{}, fmt.Errorf("%w: fnOS 媒体库不存在", ErrNotFound)
}

func (s *Service) fnosPagedPostItems(ctx context.Context, cfg Config, apiPath string, baseBody map[string]any, maxItems int) ([]map[string]any, error) {
	if maxItems <= 0 {
		maxItems = 2000
	}
	all := make([]map[string]any, 0, 64)
	seen := make(map[string]bool)
	for page := 1; page <= fnosMaxPages; page++ {
		body := make(map[string]any, len(baseBody)+2)
		for k, v := range baseBody {
			body[k] = v
		}
		body["page"] = page
		body["page_size"] = fnosVideoPageSize
		rawBody, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("%w: 飞牛请求构造失败", ErrInvalidConfig)
		}
		data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodPost, apiPath, nil, rawBody)
		if err != nil {
			return nil, err
		}
		items, info, err := fnosExtractObjects(data)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			break
		}
		added := 0
		for _, item := range items {
			key := fnosRawItemKey(item)
			if seen[key] {
				continue
			}
			seen[key] = true
			all = append(all, item)
			added++
			if len(all) >= maxItems {
				return all, nil
			}
		}
		if added == 0 {
			break
		}
		if info.HasMoreSet && !info.HasMore {
			break
		}
		if info.HasTotal && info.Total > 0 && len(all) >= info.Total {
			break
		}
	}
	return all, nil
}

func (s *Service) fnosVideoChildItems(ctx context.Context, cfg Config, apiPath string) ([]map[string]any, error) {
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodGet, apiPath, nil, nil)
	if err != nil {
		return nil, err
	}
	items, _, err := fnosExtractObjects(data)
	if err != nil {
		return nil, err
	}
	return items, nil
}

func (s *Service) fnosVideoItemDetail(ctx context.Context, cfg Config, guid string) (map[string]any, error) {
	if guid == "" {
		return nil, ErrInvalidPath
	}
	apiPath := "/v/api/v1/item/" + url.PathEscape(guid)
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodGet, apiPath, nil, nil)
	if err != nil {
		return nil, err
	}
	m, err := fnosDecodeMap(data)
	if err != nil {
		return nil, fmt.Errorf("%w: fnOS 条目详情无法解析", ErrUpstream)
	}
	if len(m) == 0 {
		return nil, fmt.Errorf("%w: fnOS 条目详情为空", ErrUpstream)
	}
	m = fnosUnwrapEntity(m, "item", "media")
	meta := fnosVideoMetaFromItem(m)
	cachedGUID := fnosMapGUID(m)
	if cachedGUID == "" {
		cachedGUID = guid
	}
	s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", cachedGUID, meta)
	if cachedGUID != guid {
		s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, meta)
	}
	return m, nil
}

func (s *Service) fnosListSeasons(ctx context.Context, cfg Config, seriesGuid, seriesPath, seriesTitle string) ([]Entry, error) {
	items, err := s.fnosVideoChildItems(ctx, cfg, "/v/api/v1/season/list/"+url.PathEscape(seriesGuid))
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(items))
	for _, raw := range items {
		m := fnosUnwrapEntity(raw, "season", "item")
		guid := fnosMapGUID(m)
		if guid == "" {
			continue
		}
		name := fnosVideoSeasonDisplayName(m)
		meta := fnosVideoMetaFromItem(m)
		meta.typ = "season"
		meta.title = name
		s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, meta)
		entries = append(entries, Entry{
			Name:         name,
			Path:         fnosJoinPathBase(seriesPath, guid),
			IsDir:        true,
			ItemType:     "season",
			HasThumbnail: meta.poster != "",
		})
	}
	return entries, nil
}

func (s *Service) fnosListEpisodes(ctx context.Context, cfg Config, seasonGuid, seriesTitle, seasonTitle string, seasonNumber int) ([]Entry, error) {
	items, err := s.fnosVideoChildItems(ctx, cfg, "/v/api/v1/episode/list/"+url.PathEscape(seasonGuid))
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(items))
	for _, raw := range items {
		m := fnosUnwrapEntity(raw, "episode", "item")
		fnosApplySeasonFallback(m, seasonNumber)
		if e, ok := s.fnosVideoPlayableEntry(cfg, m, "episode", seriesTitle, seasonTitle); ok {
			entries = append(entries, e)
		}
	}
	return entries, nil
}

func fnosApplySeasonFallback(m map[string]any, seasonNumber int) {
	if m == nil || seasonNumber <= 0 {
		return
	}
	if fnosVideoSeasonNumber(m) == 0 {
		m["season_number"] = seasonNumber
	}
}

func (s *Service) fnosResolveVideoDisplayTitle(ctx context.Context, cfg Config, guid string) string {
	if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", guid); ok && meta.title != "" {
		return meta.title
	}
	if _, err := s.fnosVideoItemDetail(ctx, cfg, guid); err == nil {
		if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", guid); ok {
			return meta.title
		}
	}
	return ""
}

func (s *Service) fnosWatchVdir(ctx context.Context, cfg Config, p fnosParsedPath) ([]Entry, error) {
	typ := ""
	if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", p.ContainerGUID); ok {
		typ = meta.typ
	}
	var detail map[string]any
	if typ == "" {
		d, err := s.fnosVideoItemDetail(ctx, cfg, p.ContainerGUID)
		if err != nil {
			return nil, err
		}
		detail = d
		typ = fnosVideoType(d)
	}
	switch typ {
	case "series":
		seriesTitle := ""
		if detail != nil {
			seriesTitle = fnosCleanText(fnosMapTitle(detail))
		}
		if seriesTitle == "" {
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", p.ContainerGUID); ok {
				seriesTitle = meta.title
			}
		}
		if seriesTitle == "" {
			seriesTitle = s.fnosResolveVideoDisplayTitle(ctx, cfg, p.ContainerGUID)
		}
		return s.fnosListSeasons(ctx, cfg, p.ContainerGUID, p.Dir, seriesTitle)
	case "season":
		seasonTitle := ""
		seasonNumber := 0
		if detail != nil {
			seasonTitle = fnosVideoSeasonDisplayName(detail)
			seasonNumber = fnosVideoSeasonNumber(detail)
		}
		if seasonTitle == "" || seasonNumber == 0 {
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", p.ContainerGUID); ok {
				if seasonTitle == "" {
					seasonTitle = meta.title
				}
				if seasonNumber == 0 {
					seasonNumber = meta.seasonNumber
				}
			}
		}
		seriesTitle := ""
		if len(p.Guids) >= 2 {
			parentGUID := p.Guids[len(p.Guids)-2]
			if parentGUID != p.LibraryGUID || len(p.Guids) > 2 {
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", parentGUID); ok && meta.typ == "series" {
					seriesTitle = meta.title
				}
				if seriesTitle == "" {
					if pd, err := s.fnosVideoItemDetail(ctx, cfg, parentGUID); err == nil && fnosVideoType(pd) == "series" {
						seriesTitle = fnosCleanText(fnosMapTitle(pd))
					}
				}
			}
		}
		return s.fnosListEpisodes(ctx, cfg, p.ContainerGUID, seriesTitle, seasonTitle, seasonNumber)
	case "folder":
		items, err := s.fnosPagedPostItems(ctx, cfg, "/v/api/v1/item/list", fnosVideoDirBody(p.ContainerGUID), 2000)
		if err != nil {
			return nil, err
		}
		return s.fnosMapVideoChildren(cfg, items, p.Dir, "", ""), nil
	default:
		return nil, ErrInvalidPath
	}
}

func (s *Service) fnosWatchList(ctx context.Context, cfg Config, p fnosParsedPath) ([]Entry, error) {
	switch p.Kind {
	case fnosPathRoot:
		libs, err := s.fnosVideoLibraries(ctx, cfg)
		if err != nil {
			return nil, err
		}
		out := make([]Entry, 0, len(libs))
		for _, lib := range libs {
			name := lib.Title
			if name == "" {
				name = "媒体库"
			}
			out = append(out, Entry{
				Name:         fnosTruncateRunes(name, 80),
				Path:         "vlib/" + fnosEncodeGUID(lib.GUID),
				IsDir:        true,
				ItemType:     "library",
				HasThumbnail: lib.Poster != "",
			})
		}
		return out, nil
	case fnosPathVlib:
		items, err := s.fnosPagedPostItems(ctx, cfg, "/v/api/v1/item/list", fnosVideoLibraryBody(p.Guid), 2000)
		if err != nil {
			return nil, err
		}
		dirBase := "vdir/" + fnosEncodeGUID(p.LibraryGUID)
		return s.fnosMapVideoChildren(cfg, items, dirBase, "", ""), nil
	case fnosPathVdir:
		return s.fnosWatchVdir(ctx, cfg, p)
	default:
		return nil, ErrInvalidPath
	}
}

// ---- music (listen) ----

type fnosTrackInfo struct {
	Guid      string
	Title     string
	Artist    string
	Album     string
	CoverID   string
	FileName  string
	Container string
	Duration  float64
	Size      int64
}

type fnosAlbumInfo struct {
	Guid    string
	Name    string
	CoverID string
}

func fnosTrackArtists(m map[string]any) []string {
	keys := []string{"artists", "artist", "artistNames", "artist_names", "singers", "singer", "artistName", "artist_name"}
	for _, key := range keys {
		v, ok := fnosGet(m, key)
		if !ok {
			continue
		}
		list := fnosAnyStringList(v, "name", "title", "nickname", "artistName", "artist_name")
		if len(list) > 0 {
			return list
		}
	}
	return nil
}

func fnosTrackCoverID(m map[string]any) string {
	keys := []string{"coverId", "cover_id", "cover", "coverGuid", "cover_guid", "albumCoverId", "album_cover_id"}
	for _, key := range keys {
		v, ok := fnosGet(m, key)
		if !ok {
			continue
		}
		if s := fnosAnyString(v); s != "" {
			return s
		}
		if inner, ok := v.(map[string]any); ok {
			if s := fnosStr(inner, "id", "guid", "coverId", "cover_id", "path", "url"); s != "" {
				return s
			}
		}
	}
	return ""
}

func fnosTrackAlbum(m map[string]any) (string, string) {
	name := ""
	cover := ""
	if v, ok := fnosGet(m, "album"); ok {
		switch x := v.(type) {
		case string:
			name = fnosCleanText(x)
		case map[string]any:
			name = fnosCleanText(fnosMapTitle(x))
			cover = fnosStr(x, "coverId", "cover_id", "cover", "coverGuid", "cover_guid")
			if cover == "" {
				if inner, ok := fnosGetMap(x, "cover"); ok {
					cover = fnosStr(inner, "id", "guid", "coverId", "cover_id")
				}
			}
		}
	}
	if name == "" {
		name = fnosCleanText(fnosStr(m, "albumName", "album_name"))
	}
	if cover == "" {
		cover = fnosStr(m, "albumCoverId", "album_cover_id")
	}
	return name, cover
}

func fnosTrackDurationSeconds(m map[string]any) float64 {
	for _, key := range []string{"durationSeconds", "duration_seconds", "durationSec", "duration_sec"} {
		if v, ok := fnosGet(m, key); ok {
			if f, okFloat := fnosAnyFloat(v); okFloat && f >= 0 {
				return f
			}
		}
	}
	if f, ok := fnosNum(m, "duration", "durationMs", "duration_ms", "durationMillis"); ok && f > 0 {
		return f / 1000.0
	}
	return 0
}

func fnosTrackAudioSpec(m map[string]any) map[string]any {
	if spec, ok := fnosGetMap(m, "audioSpec", "audio_spec", "audioInfo", "audio_info", "spec"); ok {
		return spec
	}
	return nil
}

func fnosParseTrack(raw map[string]any) fnosTrackInfo {
	m := fnosUnwrapMusicEntity(raw, "track", "song", "music", "media", "item")
	info := fnosTrackInfo{}
	info.Guid = fnosMapGUID(m)
	info.Title = fnosCleanText(fnosStr(m, "title", "name", "trackName", "track_name", "songName", "song_name"))
	if artists := fnosTrackArtists(m); len(artists) > 0 {
		info.Artist = fnosTruncateRunes(fnosCleanText(strings.Join(artists, " / ")), 200)
	}
	albumName, albumCover := fnosTrackAlbum(m)
	info.Album = fnosTruncateRunes(albumName, 200)
	info.CoverID = fnosTrackCoverID(m)
	if info.CoverID == "" {
		info.CoverID = albumCover
	}
	info.Duration = fnosTrackDurationSeconds(m)
	info.FileName = fnosMapFileName(m)
	info.Size = fnosVideoSize(m)
	containerRaw := fnosStr(m, "container", "ext", "extension", "format",
		"audioType", "audio_type", "audioFormat", "audio_format",
		"suffix", "fileExt", "file_ext", "fileType", "file_type")
	if spec := fnosTrackAudioSpec(m); spec != nil {
		if info.FileName == "" {
			info.FileName = fnosMapFileName(spec)
		}
		if info.Size <= 0 {
			info.Size = fnosVideoSize(spec)
		}
		if containerRaw == "" {
			containerRaw = fnosStr(spec, "container", "ext", "extension", "format",
				"audioType", "audio_type", "audioFormat", "audio_format",
				"suffix", "fileExt", "file_ext", "fileType", "file_type", "codec")
		}
	}
	info.Container = fnosNormalizeContainer(containerRaw, info.FileName)
	return info
}

func (s *Service) fnosTrackEntry(cfg Config, raw map[string]any) (Entry, bool) {
	info := fnosParseTrack(raw)
	if info.Guid == "" {
		return Entry{}, false
	}
	title := info.Title
	if title == "" {
		title = "未命名歌曲"
	}
	title = fnosTruncateRunes(title, 80)
	s.fnosStoreMeta(cfg, fnosSideMusic, "track", info.Guid, fnosMeta{
		title:     title,
		coverID:   info.CoverID,
		fileName:  info.FileName,
		container: info.Container,
		size:      info.Size,
	})
	parts := make([]string, 0, 2)
	if info.Artist != "" {
		parts = append(parts, info.Artist)
	}
	if info.Album != "" {
		parts = append(parts, info.Album)
	}
	return Entry{
		Name:         title,
		Path:         "mtrack/" + fnosEncodeGUID(info.Guid),
		IsDir:        false,
		Size:         info.Size,
		MediaType:    "audio",
		ItemType:     "audio",
		HasThumbnail: info.CoverID != "",
		DisplayPath:  strings.Join(parts, " · "),
		Artist:       info.Artist,
		Album:        info.Album,
		Duration:     info.Duration,
		Container:    info.Container,
	}, true
}

func fnosParseAlbum(raw map[string]any) fnosAlbumInfo {
	m := fnosUnwrapMusicEntity(raw, "album", "item")
	return fnosAlbumInfo{
		Guid:    fnosMapGUID(m),
		Name:    fnosCleanText(fnosStr(m, "name", "title", "albumName", "album_name")),
		CoverID: fnosTrackCoverID(m),
	}
}

func fnosParsePlaylist(raw map[string]any) fnosAlbumInfo {
	m := fnosUnwrapMusicEntity(raw, "playlist", "item")
	return fnosAlbumInfo{
		Guid:    fnosMapGUID(m),
		Name:    fnosCleanText(fnosStr(m, "name", "title", "playlistName", "playlist_name")),
		CoverID: fnosTrackCoverID(m),
	}
}

func (s *Service) fnosAlbumEntry(cfg Config, raw map[string]any) (Entry, bool) {
	info := fnosParseAlbum(raw)
	if info.Guid == "" {
		return Entry{}, false
	}
	name := info.Name
	if name == "" {
		name = "未命名专辑"
	}
	name = fnosTruncateRunes(name, 80)
	s.fnosStoreMeta(cfg, fnosSideMusic, "album", info.Guid, fnosMeta{title: name, coverID: info.CoverID, typ: "musicAlbum"})
	return Entry{
		Name:         name,
		Path:         "malbum/" + fnosEncodeGUID(info.Guid),
		IsDir:        true,
		ItemType:     "musicAlbum",
		HasThumbnail: info.CoverID != "",
	}, true
}

func (s *Service) fnosPlaylistEntry(cfg Config, raw map[string]any) (Entry, bool) {
	info := fnosParsePlaylist(raw)
	if info.Guid == "" {
		return Entry{}, false
	}
	name := info.Name
	if name == "" {
		name = "未命名歌单"
	}
	name = fnosTruncateRunes(name, 80)
	s.fnosStoreMeta(cfg, fnosSideMusic, "playlist", info.Guid, fnosMeta{title: name, coverID: info.CoverID, typ: "musicPlaylist"})
	return Entry{
		Name:         name,
		Path:         "mplaylist/" + fnosEncodeGUID(info.Guid),
		IsDir:        true,
		ItemType:     "musicPlaylist",
		HasThumbnail: info.CoverID != "",
	}, true
}

func (s *Service) fnosMusicPagedItems(ctx context.Context, cfg Config, apiPath string, baseQuery url.Values, maxItems int) ([]map[string]any, error) {
	if maxItems <= 0 {
		maxItems = 2000
	}
	all := make([]map[string]any, 0, 64)
	seen := make(map[string]bool)
	for page := 1; page <= fnosMaxPages; page++ {
		q := url.Values{}
		for k, vals := range baseQuery {
			q[k] = append([]string(nil), vals...)
		}
		q.Set("page", strconv.Itoa(page))
		q.Set("size", strconv.Itoa(fnosMusicPageSize))
		data, err := s.fnosJSONData(ctx, cfg, fnosSideMusic, http.MethodGet, apiPath, q, nil)
		if err != nil {
			return nil, err
		}
		items, info, err := fnosExtractObjects(data)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			break
		}
		added := 0
		for _, item := range items {
			key := fnosRawItemKey(item)
			if seen[key] {
				continue
			}
			seen[key] = true
			all = append(all, item)
			added++
			if len(all) >= maxItems {
				return all, nil
			}
		}
		if added == 0 {
			break
		}
		if info.HasMoreSet && !info.HasMore {
			break
		}
		if info.HasTotal && info.Total > 0 && len(all) >= info.Total {
			break
		}
	}
	return all, nil
}

func (s *Service) fnosMusicTrackEntries(cfg Config, items []map[string]any) []Entry {
	out := make([]Entry, 0, len(items))
	for _, raw := range items {
		if e, ok := s.fnosTrackEntry(cfg, raw); ok {
			out = append(out, e)
		}
	}
	return out
}

func (s *Service) fnosMusicAlbumDetail(ctx context.Context, cfg Config, guid string) (map[string]any, error) {
	q := url.Values{}
	q.Set("guid", guid)
	data, err := s.fnosJSONData(ctx, cfg, fnosSideMusic, http.MethodGet, "/music/api/v1/album/detail", q, nil)
	if err != nil {
		return nil, err
	}
	m, err := fnosDecodeMap(data)
	if err != nil {
		return nil, fmt.Errorf("%w: fnOS 专辑详情无法解析", ErrUpstream)
	}
	if len(m) == 0 {
		return map[string]any{}, nil
	}
	m = fnosUnwrapMusicEntity(m, "album", "item")
	info := fnosParseAlbum(m)
	if info.Guid == "" {
		info.Guid = guid
	}
	meta := fnosMeta{title: info.Name, coverID: info.CoverID, typ: "musicAlbum"}
	if meta.title == "" && meta.coverID == "" {
		meta.title = "专辑"
	}
	s.fnosStoreMeta(cfg, fnosSideMusic, "album", guid, meta)
	if info.Guid != guid {
		s.fnosStoreMeta(cfg, fnosSideMusic, "album", info.Guid, meta)
	}
	return m, nil
}

func (s *Service) fnosMusicPlaylistDetail(ctx context.Context, cfg Config, guid string) (map[string]any, error) {
	q := url.Values{}
	q.Set("guid", guid)
	data, err := s.fnosJSONData(ctx, cfg, fnosSideMusic, http.MethodGet, "/music/api/v1/playlist/detail", q, nil)
	if err != nil {
		return nil, err
	}
	m, err := fnosDecodeMap(data)
	if err != nil {
		return nil, fmt.Errorf("%w: fnOS 歌单详情无法解析", ErrUpstream)
	}
	if len(m) == 0 {
		return map[string]any{}, nil
	}
	m = fnosUnwrapMusicEntity(m, "playlist", "item")
	info := fnosParsePlaylist(m)
	if info.Guid == "" {
		info.Guid = guid
	}
	meta := fnosMeta{title: info.Name, coverID: info.CoverID, typ: "musicPlaylist"}
	if meta.title == "" && meta.coverID == "" {
		meta.title = "歌单"
	}
	s.fnosStoreMeta(cfg, fnosSideMusic, "playlist", guid, meta)
	if info.Guid != guid {
		s.fnosStoreMeta(cfg, fnosSideMusic, "playlist", info.Guid, meta)
	}
	return m, nil
}

func (s *Service) fnosBestEffortTrackDetail(ctx context.Context, cfg Config, guid string) {
	q := url.Values{}
	q.Set("guid", guid)
	data, detailErr := s.fnosJSONData(ctx, cfg, fnosSideMusic, http.MethodGet, "/music/api/v1/track/detail", q, nil)
	if detailErr == nil {
		if m, decodeErr := fnosDecodeMap(data); decodeErr == nil && len(m) > 0 {
			m = fnosUnwrapMusicEntity(m, "track", "song", "music", "media", "item")
			info := fnosParseTrack(m)
			if info.Guid == "" {
				info.Guid = guid
			}
			s.fnosStoreMeta(cfg, fnosSideMusic, "track", guid, fnosMeta{
				title:     info.Title,
				coverID:   info.CoverID,
				fileName:  info.FileName,
				container: info.Container,
				size:      info.Size,
			})
			if info.CoverID != "" || info.FileName != "" || info.Container != "" || info.Size > 0 {
				return
			}
		}
	} else if !errors.Is(detailErr, ErrNotFound) {
		return
	}
	// Fallback for upstreams without a track detail endpoint: scan the documented
	// library track list for the guid so covers/containers still resolve.
	items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/track/list", nil, 2000)
	if err != nil {
		return
	}
	for _, raw := range items {
		info := fnosParseTrack(raw)
		if info.Guid != guid {
			continue
		}
		s.fnosStoreMeta(cfg, fnosSideMusic, "track", guid, fnosMeta{
			title:     info.Title,
			coverID:   info.CoverID,
			fileName:  info.FileName,
			container: info.Container,
			size:      info.Size,
		})
		return
	}
}

func fnosEmbeddedListItems(m map[string]any) []map[string]any {
	for _, key := range []string{"tracks", "songs", "list", "items", "records", "trackList", "track_list"} {
		v, ok := fnosGet(m, key)
		if !ok {
			continue
		}
		switch x := v.(type) {
		case []any:
			out := make([]map[string]any, 0, len(x))
			for _, item := range x {
				if mm, ok := item.(map[string]any); ok {
					out = append(out, mm)
				}
			}
			return out
		case map[string]any:
			if out, found := fnosObjectsFromMap(x, &fnosPageInfo{}, 0); found {
				return out
			}
		}
	}
	return nil
}

func (s *Service) fnosMusicAlbumDir(ctx context.Context, cfg Config, guid string) ([]Entry, error) {
	detail, err := s.fnosMusicAlbumDetail(ctx, cfg, guid)
	if err != nil {
		return nil, err
	}
	q := url.Values{}
	q.Set("albumGUID", guid)
	items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/track/album-detail/list", q, 2000)
	if err != nil {
		if !errors.Is(err, ErrNotFound) {
			return nil, err
		}
		items = fnosEmbeddedListItems(detail)
	}
	return s.fnosMusicTrackEntries(cfg, items), nil
}

func (s *Service) fnosMusicPlaylistDir(ctx context.Context, cfg Config, guid string) ([]Entry, error) {
	detail, err := s.fnosMusicPlaylistDetail(ctx, cfg, guid)
	if err != nil {
		return nil, err
	}
	q := url.Values{}
	q.Set("playlistGUID", guid)
	items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/track/playlist-detail/list", q, 2000)
	if err != nil {
		if !errors.Is(err, ErrNotFound) {
			return nil, err
		}
		items = fnosEmbeddedListItems(detail)
	}
	return s.fnosMusicTrackEntries(cfg, items), nil
}

func (s *Service) fnosMusicList(ctx context.Context, cfg Config, p fnosParsedPath) ([]Entry, error) {
	switch p.Kind {
	case fnosPathRoot:
		return []Entry{
			{Name: "歌曲", Path: "mroot/songs", IsDir: true, ItemType: "folder"},
			{Name: "专辑", Path: "mroot/albums", IsDir: true, ItemType: "folder"},
			{Name: "歌单", Path: "mroot/playlists", IsDir: true, ItemType: "folder"},
		}, nil
	case fnosPathMroot:
		switch p.Sub {
		case "songs":
			items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/track/list", nil, 2000)
			if err != nil {
				return nil, err
			}
			return s.fnosMusicTrackEntries(cfg, items), nil
		case "albums":
			items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/album/list", nil, 2000)
			if err != nil {
				return nil, err
			}
			out := make([]Entry, 0, len(items))
			for _, raw := range items {
				if e, ok := s.fnosAlbumEntry(cfg, raw); ok {
					out = append(out, e)
				}
			}
			return out, nil
		case "playlists":
			items, err := s.fnosMusicPagedItems(ctx, cfg, "/music/api/v1/playlist/list", nil, 2000)
			if err != nil {
				return nil, err
			}
			out := make([]Entry, 0, len(items))
			for _, raw := range items {
				if e, ok := s.fnosPlaylistEntry(cfg, raw); ok {
					out = append(out, e)
				}
			}
			return out, nil
		default:
			return nil, ErrInvalidPath
		}
	case fnosPathMalbum:
		return s.fnosMusicAlbumDir(ctx, cfg, p.Guid)
	case fnosPathMplaylist:
		return s.fnosMusicPlaylistDir(ctx, cfg, p.Guid)
	default:
		return nil, ErrInvalidPath
	}
}

// ---- search ----

func (s *Service) fnosWatchSearchEntries(ctx context.Context, cfg Config, query string, maxItems int) ([]Entry, error) {
	q := url.Values{}
	q.Set("q", query)
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodGet, "/v/api/v1/search/list", q, nil)
	if err != nil {
		return nil, err
	}
	items, _, err := fnosExtractObjects(data)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, 32)
	seen := make(map[string]bool)
	add := func(e Entry) bool {
		if e.IsDir || e.MediaType != "vod" || seen[e.Path] {
			return len(out) >= maxItems
		}
		seen[e.Path] = true
		out = append(out, e)
		return len(out) >= maxItems
	}
	expandSeries := func(m map[string]any, title string) error {
		guid := fnosMapGUID(m)
		if guid == "" {
			return nil
		}
		if title == "" {
			title = fnosCleanText(fnosMapTitle(m))
		}
		seasons, err := s.fnosVideoChildItems(ctx, cfg, "/v/api/v1/season/list/"+url.PathEscape(guid))
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil
			}
			return err
		}
		for _, sraw := range seasons {
			if len(out) >= maxItems {
				return nil
			}
			sm := fnosUnwrapEntity(sraw, "season", "item")
			sguid := fnosMapGUID(sm)
			if sguid == "" {
				continue
			}
			seasonTitle := fnosVideoSeasonDisplayName(sm)
			seasonNumber := fnosVideoSeasonNumber(sm)
			meta := fnosVideoMetaFromItem(sm)
			meta.typ = "season"
			meta.title = seasonTitle
			s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", sguid, meta)
			episodes, err := s.fnosVideoChildItems(ctx, cfg, "/v/api/v1/episode/list/"+url.PathEscape(sguid))
			if err != nil {
				if errors.Is(err, ErrNotFound) {
					continue
				}
				return err
			}
			for _, eraw := range episodes {
				em := fnosUnwrapEntity(eraw, "episode", "item")
				fnosApplySeasonFallback(em, seasonNumber)
				if e, ok := s.fnosVideoPlayableEntry(cfg, em, "episode", title, seasonTitle); ok {
					if add(e) {
						return nil
					}
				}
			}
		}
		return nil
	}
	for _, raw := range items {
		if len(out) >= maxItems {
			break
		}
		m := fnosUnwrapEntity(raw, "item", "media")
		guid := fnosMapGUID(m)
		if guid == "" {
			continue
		}
		typ := fnosVideoType(m)
		switch typ {
		case "movie", "video":
			if e, ok := s.fnosVideoPlayableEntry(cfg, m, typ, "", ""); ok {
				if add(e) {
					return out, nil
				}
			}
		case "episode":
			if e, ok := s.fnosVideoPlayableEntry(cfg, m, "episode", "", ""); ok {
				if add(e) {
					return out, nil
				}
			}
		case "series":
			title := fnosCleanText(fnosMapTitle(m))
			meta := fnosVideoMetaFromItem(m)
			meta.typ = "series"
			if meta.title == "" {
				meta.title = title
			}
			s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, meta)
			if err := expandSeries(m, title); err != nil {
				return nil, err
			}
		case "season":
			seasonTitle := fnosVideoSeasonDisplayName(m)
			seasonNumber := fnosVideoSeasonNumber(m)
			seriesTitle := fnosVideoSeriesTitle(m, "")
			episodes, err := s.fnosVideoChildItems(ctx, cfg, "/v/api/v1/episode/list/"+url.PathEscape(guid))
			if err != nil {
				if errors.Is(err, ErrNotFound) {
					continue
				}
				return nil, err
			}
			for _, eraw := range episodes {
				em := fnosUnwrapEntity(eraw, "episode", "item")
				fnosApplySeasonFallback(em, seasonNumber)
				if e, ok := s.fnosVideoPlayableEntry(cfg, em, "episode", seriesTitle, seasonTitle); ok {
					if add(e) {
						return out, nil
					}
				}
			}
		default:
			// Directories and unknown containers are never returned as playable results.
		}
	}
	return out, nil
}

func (s *Service) fnosMusicSearchEntries(ctx context.Context, cfg Config, query string, maxItems int) ([]Entry, error) {
	q := url.Values{}
	q.Set("q", query)
	data, err := s.fnosJSONData(ctx, cfg, fnosSideMusic, http.MethodGet, "/music/api/v1/search/track", q, nil)
	if err != nil {
		return nil, err
	}
	items, _, err := fnosExtractObjects(data)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(items))
	seen := make(map[string]bool)
	for _, raw := range items {
		e, ok := s.fnosTrackEntry(cfg, raw)
		if !ok || e.MediaType != "audio" || seen[e.Path] {
			continue
		}
		seen[e.Path] = true
		out = append(out, e)
		if len(out) >= maxItems {
			break
		}
	}
	return out, nil
}

func (s *Service) fnosSearchMedia(ctx context.Context, cfg Config, query, category string, offset, limit int) ([]Entry, bool, error) {
	if err := fnosValidateConfig(cfg); err != nil {
		return nil, false, err
	}
	category = strings.TrimSpace(category)
	if category == "" {
		category = "watch"
	}
	if category != "watch" && category != "listen" {
		return nil, false, fmt.Errorf("%w: 分类只能是 watch 或 listen", ErrInvalidConfig)
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 50
	}
	const maxResults = 200
	var collect []Entry
	var err error
	if category == "watch" {
		collect, err = s.fnosWatchSearchEntries(ctx, cfg, query, maxResults)
	} else {
		collect, err = s.fnosMusicSearchEntries(ctx, cfg, query, maxResults)
	}
	if err != nil {
		return nil, false, err
	}
	if len(collect) > maxResults {
		collect = collect[:maxResults]
	}
	if offset >= len(collect) {
		return []Entry{}, false, nil
	}
	end := offset + limit
	if end > len(collect) {
		end = len(collect)
	}
	page := collect[offset:end]
	if page == nil {
		page = []Entry{}
	}
	hasMore := end < len(collect)
	return page, hasMore, nil
}

// ---- image ----

func fnosPosterAPIPath(poster string) string {
	p := strings.TrimSpace(poster)
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	lower := strings.ToLower(p)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		if u, err := url.Parse(p); err == nil {
			p = u.Path
		}
	}
	if p == "" {
		return "/v/api/v1/sys/img"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	lower = strings.ToLower(p)
	switch {
	case strings.HasPrefix(lower, "/v/api/v1/sys/img"):
		return p
	case strings.HasPrefix(lower, "/api/v1/sys/img"):
		return "/v" + p
	case strings.HasPrefix(lower, "/sys/img"):
		return "/v/api/v1" + p
	default:
		return "/v/api/v1/sys/img" + p
	}
}

func (s *Service) fnosFetchImage(ctx context.Context, cfg Config, rel string, maxWidth int) ([]byte, string, error) {
	if err := fnosValidateConfig(cfg); err != nil {
		return nil, "", err
	}
	if _, err := NormalizePath(rel); err != nil {
		return nil, "", ErrInvalidConfig
	}
	p, ok := parseFnosPath(rel)
	if !ok {
		return nil, "", ErrInvalidConfig
	}
	switch p.Category {
	case "watch":
		poster := ""
		switch p.Kind {
		case fnosPathVlib:
			meta, err := s.fnosLibraryMeta(ctx, cfg, p.Guid)
			if err != nil {
				return nil, "", err
			}
			poster = meta.poster
		case fnosPathVdir:
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", p.ContainerGUID); ok {
				poster = meta.poster
			}
			if poster == "" {
				m, err := s.fnosVideoItemDetail(ctx, cfg, p.ContainerGUID)
				if err != nil {
					return nil, "", err
				}
				poster = fnosMapPoster(m)
			}
		case fnosPathVplay:
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", p.Guid); ok {
				poster = meta.poster
			}
			if poster == "" {
				m, err := s.fnosVideoItemDetail(ctx, cfg, p.Guid)
				if err != nil {
					return nil, "", err
				}
				poster = fnosMapPoster(m)
			}
		default:
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		if poster == "" {
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		q := url.Values{}
		q.Set("w", "400")
		return s.fnosFetchImageBytes(ctx, cfg, fnosSideVideo, fnosPosterAPIPath(poster), q)
	case "listen":
		coverID := ""
		switch p.Kind {
		case fnosPathMalbum:
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "album", p.Guid); ok {
				coverID = meta.coverID
			}
			if coverID == "" {
				if _, err := s.fnosMusicAlbumDetail(ctx, cfg, p.Guid); err != nil {
					return nil, "", err
				}
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "album", p.Guid); ok {
					coverID = meta.coverID
				}
			}
		case fnosPathMplaylist:
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "playlist", p.Guid); ok {
				coverID = meta.coverID
			}
			if coverID == "" {
				if _, err := s.fnosMusicPlaylistDetail(ctx, cfg, p.Guid); err != nil {
					return nil, "", err
				}
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "playlist", p.Guid); ok {
					coverID = meta.coverID
				}
			}
		case fnosPathMtrack:
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "track", p.Guid); ok {
				coverID = meta.coverID
			}
			if coverID == "" {
				s.fnosBestEffortTrackDetail(ctx, cfg, p.Guid)
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "track", p.Guid); ok {
					coverID = meta.coverID
				}
			}
		default:
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		if coverID == "" {
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		px := maxWidth
		if px <= 0 || px > 640 {
			px = 400
		}
		q := url.Values{}
		q.Set("coverId", coverID)
		q.Set("size", strconv.Itoa(px))
		return s.fnosFetchImageBytes(ctx, cfg, fnosSideMusic, "/music/api/v1/static/cover", q)
	default:
		return nil, "", ErrInvalidConfig
	}
}

// ---- breadcrumbs ----

func fnosMusicRootName(sub string) string {
	switch sub {
	case "songs":
		return "歌曲"
	case "albums":
		return "专辑"
	case "playlists":
		return "歌单"
	default:
		return sub
	}
}

func (s *Service) fnosBreadcrumbs(ctx context.Context, cfg Config, dir string) ([]Breadcrumb, error) {
	norm, err := NormalizePath(dir)
	if err != nil {
		return nil, ErrInvalidPath
	}
	if norm == "" {
		return nil, nil
	}
	p, ok := parseFnosPath(norm)
	if !ok {
		return nil, ErrInvalidPath
	}
	switch p.Category {
	case "watch":
		switch p.Kind {
		case fnosPathVlib:
			name := "媒体库"
			if meta, err := s.fnosLibraryMeta(ctx, cfg, p.Guid); err == nil && meta.title != "" {
				name = meta.title
			}
			return []Breadcrumb{{Name: name, Path: "vlib/" + fnosEncodeGUID(p.Guid)}}, nil
		case fnosPathVdir:
			crumbs := make([]Breadcrumb, 0, len(p.Segments))
			libName := "媒体库"
			if meta, err := s.fnosLibraryMeta(ctx, cfg, p.LibraryGUID); err == nil && meta.title != "" {
				libName = meta.title
			}
			crumbs = append(crumbs, Breadcrumb{Name: libName, Path: "vlib/" + fnosEncodeGUID(p.LibraryGUID)})
			for i := 2; i < len(p.Segments); i++ {
				guid, ok := fnosDecodeGUID(p.Segments[i])
				if !ok {
					continue
				}
				name := s.fnosResolveVideoDisplayTitle(ctx, cfg, guid)
				if name == "" {
					name = "目录"
				}
				crumbs = append(crumbs, Breadcrumb{Name: name, Path: strings.Join(p.Segments[:i+1], "/")})
			}
			return crumbs, nil
		default:
			return nil, nil
		}
	case "listen":
		switch p.Kind {
		case fnosPathMroot:
			return []Breadcrumb{{Name: fnosMusicRootName(p.Sub), Path: "mroot/" + p.Sub}}, nil
		case fnosPathMalbum:
			title := "专辑"
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "album", p.Guid); ok && meta.title != "" {
				title = meta.title
			} else if _, err := s.fnosMusicAlbumDetail(ctx, cfg, p.Guid); err == nil {
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "album", p.Guid); ok && meta.title != "" {
					title = meta.title
				}
			}
			return []Breadcrumb{
				{Name: "专辑", Path: "mroot/albums"},
				{Name: title, Path: "malbum/" + fnosEncodeGUID(p.Guid)},
			}, nil
		case fnosPathMplaylist:
			title := "歌单"
			if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "playlist", p.Guid); ok && meta.title != "" {
				title = meta.title
			} else if _, err := s.fnosMusicPlaylistDetail(ctx, cfg, p.Guid); err == nil {
				if meta, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "playlist", p.Guid); ok && meta.title != "" {
					title = meta.title
				}
			}
			return []Breadcrumb{
				{Name: "歌单", Path: "mroot/playlists"},
				{Name: title, Path: "mplaylist/" + fnosEncodeGUID(p.Guid)},
			}, nil
		default:
			return nil, nil
		}
	default:
		return nil, nil
	}
}

// ---- streaming ----

// fnosDirectURL builds a browser-accessible fnOS video media range URL when
// the connection kind is fnos and rel is a playable video path. Music paths,
// directories and upstream failures return false so callers fall back to the
// server-side stream proxy.
func (s *Service) fnosDirectURL(ctx context.Context, cfg Config, rel string) (string, bool) {
	guid, mediaType, ok := ParseFnosPlayablePath(rel)
	if !ok || mediaType != "vod" || strings.TrimSpace(guid) == "" {
		return "", false
	}
	play, err := s.fnosPlayInfo(ctx, cfg, guid)
	if err != nil || strings.TrimSpace(play.MediaGUID) == "" {
		return "", false
	}
	token, err := s.fnosAuth(ctx, cfg, fnosSideVideo)
	if err != nil || strings.TrimSpace(token) == "" {
		return "", false
	}
	q := url.Values{}
	q.Set("authorization", token)
	u, err := fnosBuildURL(cfg, "/v/api/v1/media/range/"+url.PathEscape(play.MediaGUID), q)
	if err != nil {
		return "", false
	}
	return u.String(), true
}

func (s *Service) openFnos(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	if err := fnosValidateConfig(cfg); err != nil {
		return nil, err
	}
	norm, err := NormalizePath(rel)
	if err != nil {
		return nil, ErrInvalidConfig
	}
	guid, mediaType, ok := ParseFnosPlayablePath(norm)
	if !ok || guid == "" {
		return nil, ErrInvalidConfig
	}
	if mediaType == "vod" {
		return s.openFnosVideo(ctx, cfg, guid, rangeHeader)
	}
	return s.openFnosAudio(ctx, cfg, guid, rangeHeader)
}

type fnosPlayInfo struct {
	MediaGUID string
	FileName  string
	Container string
	Size      int64
}

func (s *Service) fnosPlayInfo(ctx context.Context, cfg Config, itemGuid string) (fnosPlayInfo, error) {
	body, err := json.Marshal(map[string]any{"item_guid": itemGuid})
	if err != nil {
		return fnosPlayInfo{}, fmt.Errorf("%w: 飞牛请求构造失败", ErrInvalidConfig)
	}
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodPost, "/v/api/v1/play/info", nil, body)
	if err != nil {
		return fnosPlayInfo{}, err
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return fnosPlayInfo{}, fmt.Errorf("%w: fnOS 播放信息为空", ErrUpstream)
	}
	info := fnosPlayInfo{}
	if trimmed[0] == '"' {
		var guid string
		if err := json.Unmarshal(trimmed, &guid); err == nil {
			info.MediaGUID = strings.TrimSpace(guid)
		}
	} else {
		m, err := fnosDecodeMap(trimmed)
		if err != nil {
			return fnosPlayInfo{}, fmt.Errorf("%w: fnOS 播放信息无法解析", ErrUpstream)
		}
		info.MediaGUID = fnosStr(m, "mediaGuid", "media_guid", "guid", "id")
		info.FileName = fnosMapFileName(m)
		info.Container = fnosNormalizeContainer(fnosStr(m, "container", "ext", "extension", "format", "videoType", "video_type"), info.FileName)
		info.Size = fnosVideoSize(m)
		for _, key := range []string{"media", "play", "info", "file", "video", "file_stream", "fileStream"} {
			inner, ok := fnosGetMap(m, key)
			if !ok {
				continue
			}
			if info.MediaGUID == "" {
				info.MediaGUID = fnosStr(inner, "mediaGuid", "media_guid", "guid", "id")
			}
			if info.FileName == "" {
				info.FileName = fnosMapFileName(inner)
			}
			if info.Container == "" {
				info.Container = fnosNormalizeContainer(fnosStr(inner, "container", "ext", "extension", "format"), info.FileName)
			}
			if info.Size <= 0 {
				info.Size = fnosVideoSize(inner)
			}
		}
		if info.FileName == "" {
			for _, key := range []string{"name", "title"} {
				if candidate := fnosStr(m, key); candidate != "" && fnosMediaMime(candidate, "") != "" {
					info.FileName = candidate
					break
				}
			}
		}
	}
	if info.MediaGUID == "" {
		return fnosPlayInfo{}, fmt.Errorf("%w: fnOS 播放信息缺少媒体标识", ErrUpstream)
	}
	s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", itemGuid, fnosMeta{
		fileName:  info.FileName,
		container: info.Container,
		size:      info.Size,
	})
	return info, nil
}

func fnosFirstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

type fnosVideoFileInfo struct {
	FileName  string
	Container string
	Size      int64
}

func fnosFileInfoFromMap(m map[string]any, depth int) fnosVideoFileInfo {
	if m == nil || depth > 2 {
		return fnosVideoFileInfo{}
	}
	info := fnosVideoFileInfo{
		FileName:  fnosMapFileName(m),
		Container: fnosVideoContainerFor(m),
		Size:      fnosVideoSize(m),
	}
	if info.FileName == "" {
		for _, key := range []string{"name", "title"} {
			if candidate := fnosStr(m, key); candidate != "" && fnosMediaMime(candidate, "") != "" {
				info.FileName = candidate
				break
			}
		}
	}
	for _, key := range []string{"file", "media", "stream", "fileStream", "file_stream", "info"} {
		inner, ok := fnosGetMap(m, key)
		if !ok {
			continue
		}
		sub := fnosFileInfoFromMap(inner, depth+1)
		if info.FileName == "" {
			info.FileName = sub.FileName
		}
		if info.Container == "" {
			info.Container = sub.Container
		}
		if info.Size <= 0 {
			info.Size = sub.Size
		}
	}
	if info.Container == "" && info.FileName != "" {
		info.Container = fnosNormalizeContainer("", info.FileName)
	}
	return info
}

func fnosParseStreamListInfo(data json.RawMessage) fnosVideoFileInfo {
	m, err := fnosDecodeMap(data)
	if err != nil || len(m) == 0 {
		return fnosVideoFileInfo{}
	}
	candidates := make([]map[string]any, 0, 4)
	if v, ok := fnosGet(m, "files", "fileList", "file_list", "list", "items"); ok {
		switch x := v.(type) {
		case []any:
			for _, item := range x {
				if mm, ok := item.(map[string]any); ok {
					candidates = append(candidates, mm)
				}
			}
		case map[string]any:
			if inner, ok := fnosGet(x, "files", "fileList", "file_list", "list", "items"); ok {
				if arr, okArr := inner.([]any); okArr {
					for _, item := range arr {
						if mm, ok := item.(map[string]any); ok {
							candidates = append(candidates, mm)
						}
					}
				}
			} else {
				candidates = append(candidates, x)
			}
		}
	}
	fallback := fnosVideoFileInfo{}
	for _, candidate := range candidates {
		info := fnosFileInfoFromMap(candidate, 0)
		if info.FileName != "" {
			return info
		}
		if fallback.FileName == "" && fallback.Container == "" && fallback.Size <= 0 && (info.Container != "" || info.Size > 0) {
			fallback = info
		}
	}
	if fallback.FileName != "" || fallback.Container != "" || fallback.Size > 0 {
		return fallback
	}
	if len(candidates) == 0 {
		if info := fnosFileInfoFromMap(m, 0); info.FileName != "" || info.Size > 0 {
			return info
		}
	}
	return fnosVideoFileInfo{}
}

func (s *Service) fnosVideoStreamListInfo(ctx context.Context, cfg Config, itemGuid string) (fnosVideoFileInfo, error) {
	if strings.TrimSpace(itemGuid) == "" {
		return fnosVideoFileInfo{}, ErrInvalidConfig
	}
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodGet, "/v/api/v1/stream/list/"+url.PathEscape(itemGuid), nil, nil)
	if err != nil {
		return fnosVideoFileInfo{}, err
	}
	info := fnosParseStreamListInfo(data)
	if info.FileName == "" && info.Size <= 0 {
		return fnosVideoFileInfo{}, fmt.Errorf("%w: fnOS 文件信息为空", ErrNotFound)
	}
	return info, nil
}

func (s *Service) fnosVideoCreateStreamInfo(ctx context.Context, cfg Config, mediaGuid string) (fnosVideoFileInfo, error) {
	if strings.TrimSpace(mediaGuid) == "" {
		return fnosVideoFileInfo{}, ErrInvalidConfig
	}
	body, err := json.Marshal(map[string]any{
		"media_guid": mediaGuid,
		"ip":         "127.0.0.1",
		"header": map[string]any{
			"User-Agent": []string{"Mozilla/5.0"},
		},
	})
	if err != nil {
		return fnosVideoFileInfo{}, fmt.Errorf("%w: 飞牛请求构造失败", ErrInvalidConfig)
	}
	data, err := s.fnosJSONData(ctx, cfg, fnosSideVideo, http.MethodPost, "/v/api/v1/stream", nil, body)
	if err != nil {
		return fnosVideoFileInfo{}, err
	}
	m, err := fnosDecodeMap(data)
	if err != nil {
		return fnosVideoFileInfo{}, fmt.Errorf("%w: fnOS 文件信息无法解析", ErrUpstream)
	}
	info := fnosVideoFileInfo{}
	if fs, ok := fnosGetMap(m, "file_stream", "fileStream"); ok {
		info = fnosFileInfoFromMap(fs, 0)
	}
	if info.FileName == "" && info.Size <= 0 {
		info = fnosFileInfoFromMap(m, 0)
	}
	if info.FileName == "" && info.Size <= 0 {
		return fnosVideoFileInfo{}, fmt.Errorf("%w: fnOS 文件信息为空", ErrNotFound)
	}
	return info, nil
}

func (s *Service) fnosFetchVideoFileInfo(ctx context.Context, cfg Config, itemGuid, mediaGuid string) (fnosVideoFileInfo, error) {
	best := fnosVideoFileInfo{}
	hadResult := false
	if info, err := s.fnosVideoStreamListInfo(ctx, cfg, itemGuid); err == nil {
		best = info
		hadResult = true
		if best.FileName != "" {
			s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", itemGuid, fnosMeta{
				fileName: best.FileName, container: best.Container, size: best.Size,
			})
			return best, nil
		}
	}
	if strings.TrimSpace(mediaGuid) != "" {
		if info, err := s.fnosVideoCreateStreamInfo(ctx, cfg, mediaGuid); err == nil {
			if best.FileName == "" {
				best.FileName = info.FileName
			}
			if best.Container == "" {
				best.Container = info.Container
			}
			if best.Size <= 0 {
				best.Size = info.Size
			}
			hadResult = true
		}
	}
	if best.FileName == "" && best.Container == "" && best.Size <= 0 {
		if !hadResult {
			return fnosVideoFileInfo{}, fmt.Errorf("%w: fnOS 文件信息为空", ErrNotFound)
		}
		return fnosVideoFileInfo{}, fmt.Errorf("%w: fnOS 文件信息为空", ErrNotFound)
	}
	if best.Container == "" && best.FileName != "" {
		best.Container = fnosNormalizeContainer("", best.FileName)
	}
	s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", itemGuid, fnosMeta{
		fileName: best.FileName, container: best.Container, size: best.Size,
	})
	return best, nil
}

func fnosParseContentRangeTotal(header string) int64 {
	header = strings.TrimSpace(header)
	if header == "" {
		return 0
	}
	i := strings.LastIndex(header, "/")
	if i < 0 || i == len(header)-1 {
		return 0
	}
	totalStr := strings.TrimSpace(header[i+1:])
	if totalStr == "" || totalStr == "*" {
		return 0
	}
	n, err := strconv.ParseInt(totalStr, 10, 64)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

func fnosStreamTotalSize(st *Stream) int64 {
	if st == nil {
		return 0
	}
	if st.StatusCode == http.StatusPartialContent {
		return fnosParseContentRangeTotal(st.ContentRange)
	}
	if st.StatusCode == http.StatusOK && st.Size > 0 {
		return st.Size
	}
	return 0
}

func (s *Service) fnosProbeStreamTotalSize(ctx context.Context, cfg Config, side, apiPath string, query url.Values, nameHint, containerHint string) int64 {
	st, err := s.fnosOpenStream(ctx, cfg, side, http.MethodGet, apiPath, query, "bytes=0-0", "*/*", nameHint, containerHint)
	if err != nil || st == nil {
		if st != nil {
			_ = st.Body.Close()
		}
		return 0
	}
	_ = st.Body.Close()
	if st.StatusCode == http.StatusPartialContent {
		return fnosParseContentRangeTotal(st.ContentRange)
	}
	if st.StatusCode == http.StatusOK && st.Size > 0 {
		return st.Size
	}
	return 0
}

func (s *Service) fnosResolveStream416(
	ctx context.Context,
	cfg Config,
	side, ns, guid, apiPath string,
	query url.Values,
	st *Stream,
	knownSize int64,
	fileName, container string,
	fetchMeta func() int64,
) {
	if st == nil {
		return
	}
	if st.ContentRange != "" {
		if total := fnosParseContentRangeTotal(st.ContentRange); total > 0 {
			s.fnosStoreMeta(cfg, side, ns, guid, fnosMeta{fileName: fileName, container: container, size: total})
		}
		return
	}
	total := knownSize
	if total <= 0 && fetchMeta != nil {
		total = fetchMeta()
	}
	if total <= 0 {
		total = s.fnosProbeStreamTotalSize(ctx, cfg, side, apiPath, query, fileName, container)
	}
	if total > 0 {
		st.ContentRange = fmt.Sprintf("bytes */%d", total)
		s.fnosStoreMeta(cfg, side, ns, guid, fnosMeta{fileName: fileName, container: container, size: total})
	}
}

func (s *Service) openFnosVideo(ctx context.Context, cfg Config, guid, rangeHeader string) (*Stream, error) {
	play, err := s.fnosPlayInfo(ctx, cfg, guid)
	if err != nil {
		return nil, err
	}
	meta, _ := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", guid)
	fileName := fnosFirstNonEmpty(play.FileName, meta.fileName)
	container := fnosFirstNonEmpty(play.Container, meta.container)
	size := play.Size
	if size <= 0 {
		size = meta.size
	}
	if fnosMediaMime(fileName, container) == "" {
		if info, infoErr := s.fnosFetchVideoFileInfo(ctx, cfg, guid, play.MediaGUID); infoErr == nil {
			if info.FileName != "" && (fileName == "" || fnosMediaMime(fileName, container) == "") {
				fileName = info.FileName
			}
			if info.Container != "" && (container == "" || fnosMediaMime(fileName, container) == "") {
				container = info.Container
			}
			if info.Size > 0 {
				size = info.Size
			}
		}
		if fnosMediaMime(fileName, container) == "" && fileName == "" && container == "" {
			if _, detailErr := s.fnosVideoItemDetail(ctx, cfg, guid); detailErr == nil {
				if meta2, ok := s.fnosLookupMeta(cfg, fnosSideVideo, "vitem", guid); ok {
					fileName = fnosFirstNonEmpty(fileName, meta2.fileName)
					container = fnosFirstNonEmpty(container, meta2.container)
					if size <= 0 {
						size = meta2.size
					}
				}
			}
		}
		if fileName != "" || container != "" || size > 0 {
			s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, fnosMeta{
				fileName: fileName, container: container, size: size,
			})
		}
	}
	apiPath := "/v/api/v1/media/range/" + url.PathEscape(play.MediaGUID)
	st, err := s.fnosOpenStream(ctx, cfg, fnosSideVideo, http.MethodGet, apiPath, nil, rangeHeader, "*/*", fileName, container)
	if err != nil {
		return nil, err
	}
	if st.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		s.fnosResolveStream416(ctx, cfg, fnosSideVideo, "vitem", guid, apiPath, nil, st, size, fileName, container,
			func() int64 {
				info, infoErr := s.fnosFetchVideoFileInfo(ctx, cfg, guid, play.MediaGUID)
				if infoErr != nil {
					return 0
				}
				if info.FileName != "" && st.Name == "" {
					st.Name = info.FileName
				}
				if fnosIsGenericContentType(st.ContentType) {
					if mimeType := fnosMediaMime(info.FileName, info.Container); mimeType != "" {
						st.ContentType = mimeType
					}
				}
				return info.Size
			})
		return st, nil
	}
	if total := fnosStreamTotalSize(st); total > 0 {
		s.fnosStoreMeta(cfg, fnosSideVideo, "vitem", guid, fnosMeta{
			fileName: fileName, container: container, size: total,
		})
	}
	return st, nil
}

func (s *Service) openFnosAudio(ctx context.Context, cfg Config, guid, rangeHeader string) (*Stream, error) {
	meta, _ := s.fnosLookupMeta(cfg, fnosSideMusic, "track", guid)
	fileName := meta.fileName
	container := meta.container
	size := meta.size
	if fnosMediaMime(fileName, container) == "" {
		s.fnosBestEffortTrackDetail(ctx, cfg, guid)
		if meta2, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "track", guid); ok {
			fileName = fnosFirstNonEmpty(fileName, meta2.fileName)
			container = fnosFirstNonEmpty(container, meta2.container)
			if size <= 0 {
				size = meta2.size
			}
		}
	}
	q := url.Values{}
	q.Set("guid", guid)
	st, err := s.fnosOpenStream(ctx, cfg, fnosSideMusic, http.MethodGet, "/music/api/v1/track/stream", q, rangeHeader, "*/*", fileName, container)
	if err != nil {
		return nil, err
	}
	if st.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		s.fnosResolveStream416(ctx, cfg, fnosSideMusic, "track", guid, "/music/api/v1/track/stream", q, st, size, fileName, container,
			func() int64 {
				s.fnosBestEffortTrackDetail(ctx, cfg, guid)
				if meta2, ok := s.fnosLookupMeta(cfg, fnosSideMusic, "track", guid); ok {
					if meta2.fileName != "" && st.Name == "" {
						st.Name = meta2.fileName
					}
					if fnosIsGenericContentType(st.ContentType) {
						if mimeType := fnosMediaMime(meta2.fileName, meta2.container); mimeType != "" {
							st.ContentType = mimeType
						}
					}
					return meta2.size
				}
				return 0
			})
		return st, nil
	}
	if total := fnosStreamTotalSize(st); total > 0 {
		s.fnosStoreMeta(cfg, fnosSideMusic, "track", guid, fnosMeta{
			fileName: fileName, container: container, size: total,
		})
	}
	return st, nil
}
