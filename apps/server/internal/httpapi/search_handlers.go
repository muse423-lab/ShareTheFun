package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bilibili"
	"sharethefun/server/internal/netease"
	"sharethefun/server/internal/qqmusic"
	"sharethefun/server/internal/storage"
)

const (
	searchCacheTTL       = 2 * time.Minute
	searchCacheMaxItems  = 256
	cloudSearchMaxTotal  = 200
	cloudSearchPageLimit = 50
)

type searchCacheEntry struct {
	data    []byte
	expires time.Time
}

func (s *Server) serveCachedSearch(c *gin.Context, key string, build func() (any, error), writeErr func(error)) {
	now := time.Now()
	s.searchMu.Lock()
	if entry, ok := s.searchCache[key]; ok && now.Before(entry.expires) {
		data := entry.data
		s.searchMu.Unlock()
		c.Data(http.StatusOK, "application/json; charset=utf-8", data)
		return
	}
	s.searchMu.Unlock()

	payload, err := build()
	if err != nil {
		writeErr(err)
		return
	}
	data, err := json.Marshal(payload)
	if err != nil {
		s.log.Error("marshal search response", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	s.searchMu.Lock()
	if len(s.searchCache) >= searchCacheMaxItems {
		for k, v := range s.searchCache {
			if now.After(v.expires) {
				delete(s.searchCache, k)
			}
		}
		if len(s.searchCache) >= searchCacheMaxItems {
			for k := range s.searchCache {
				delete(s.searchCache, k)
				break
			}
		}
	}
	s.searchCache[key] = searchCacheEntry{data: data, expires: now.Add(searchCacheTTL)}
	s.searchMu.Unlock()
	c.Data(http.StatusOK, "application/json; charset=utf-8", data)
}

func parsePlatformSearchQuery(c *gin.Context) (q string, page int, ok bool) {
	q = strings.TrimSpace(c.Query("q"))
	if q == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入搜索关键词")
		return "", 0, false
	}
	if utf8.RuneCountInString(q) > 80 {
		abortError(c, http.StatusBadRequest, "invalid_input", "搜索关键词不能超过 80 个字符")
		return "", 0, false
	}
	page = 1
	if raw := strings.TrimSpace(c.Query("page")); raw != "" {
		n, err := strconvAtoiPositive(raw)
		if err != nil {
			abortError(c, http.StatusBadRequest, "invalid_page", "页码不正确")
			return "", 0, false
		}
		page = n
	}
	if page > 50 {
		page = 50
	}
	return q, page, true
}

func (s *Server) handleBilibiliSearch(c *gin.Context) {
	q, page, ok := parsePlatformSearchQuery(c)
	if !ok {
		return
	}
	kind := strings.ToLower(strings.TrimSpace(c.Query("type")))
	if kind == "" {
		kind = "all"
	}
	if kind != "all" && kind != "video" && kind != "bangumi" && kind != "live" {
		abortError(c, http.StatusBadRequest, "invalid_type", "搜索类型只能是 all、video、bangumi 或 live")
		return
	}
	cacheKey := "bili:" + kind + ":" + strings.ToLower(q) + ":" + strconvItoa(page)
	s.serveCachedSearch(c, cacheKey, func() (any, error) {
		items, hasMore, err := s.bilibili.Search(c.Request.Context(), q, kind, page)
		if err != nil {
			return nil, err
		}
		resp := api.BilibiliSearchResponse{
			Items:   make([]api.BilibiliSearchItem, 0, len(items)),
			Page:    page,
			HasMore: hasMore,
		}
		for _, item := range items {
			row := api.BilibiliSearchItem{
				Kind:   api.BilibiliSearchItemKind(item.Kind),
				Title:  item.Title,
				Cover:  item.Cover,
				Author: item.Author,
			}
			if item.Bvid != "" {
				v := item.Bvid
				row.Bvid = &v
			}
			if item.SeasonID > 0 {
				v := item.SeasonID
				row.SeasonId = &v
			}
			if item.LiveRoom > 0 {
				v := item.LiveRoom
				row.LiveRoomId = &v
			}
			if item.Duration > 0 {
				v := float32(item.Duration)
				row.Duration = &v
			}
			if item.Online > 0 {
				v := item.Online
				row.Online = &v
			}
			if item.IndexShow != "" {
				v := item.IndexShow
				row.IndexShow = &v
			}
			resp.Items = append(resp.Items, row)
		}
		return resp, nil
	}, func(err error) {
		if errors.Is(err, bilibili.ErrInvalidInput) {
			s.writeBilibiliError(c, err, "搜索关键词不正确")
			return
		}
		s.writeBilibiliError(c, err, "搜索 B 站内容失败，请稍后重试")
	})
}

func (s *Server) handleNeteaseSearch(c *gin.Context) {
	q, page, ok := parsePlatformSearchQuery(c)
	if !ok {
		return
	}
	kind := strings.ToLower(strings.TrimSpace(c.Query("type")))
	if kind == "" {
		kind = "song"
	}
	if kind != "song" && kind != "playlist" {
		abortError(c, http.StatusBadRequest, "invalid_type", "搜索类型只能是 song 或 playlist")
		return
	}
	cacheKey := "netease:" + kind + ":" + strings.ToLower(q) + ":" + strconvItoa(page)
	s.serveCachedSearch(c, cacheKey, func() (any, error) {
		items, hasMore, err := s.netease.Search(c.Request.Context(), q, kind, page)
		if err != nil {
			return nil, err
		}
		resp := api.NeteaseSearchResponse{
			Items:   make([]api.NeteaseSearchItem, 0, len(items)),
			Page:    page,
			HasMore: hasMore,
		}
		for _, item := range items {
			row := api.NeteaseSearchItem{Kind: api.NeteaseSearchItemKind(item.Kind)}
			if item.Song != nil {
				sg := item.Song
				row.Song = &api.NeteaseSong{
					Id:       sg.ID,
					Name:     sg.Name,
					Artists:  sg.Artists,
					Album:    sg.Album,
					Cover:    sg.Cover,
					Duration: float32(sg.Duration),
					Fee:      sg.Fee,
					Vip:      sg.Vip,
					// Playback privileges are resolved at play time using the
					// user's own or room owner's binding.
					Playable: true,
				}
			}
			if item.Playlist != nil {
				pl := item.Playlist
				row.Playlist = &api.NeteaseSearchPlaylist{
					Id:         pl.ID,
					Name:       pl.Name,
					Cover:      pl.Cover,
					Creator:    pl.Creator,
					TrackCount: pl.TrackCount,
				}
			}
			resp.Items = append(resp.Items, row)
		}
		return resp, nil
	}, func(err error) {
		if errors.Is(err, netease.ErrInvalidInput) {
			s.writeNeteaseError(c, err, "搜索关键词不正确")
			return
		}
		s.writeNeteaseError(c, err, "搜索网易云内容失败，请稍后重试")
	})
}

func (s *Server) handleQQMusicSearch(c *gin.Context) {
	q, page, ok := parsePlatformSearchQuery(c)
	if !ok {
		return
	}
	kind := strings.ToLower(strings.TrimSpace(c.Query("type")))
	if kind == "" {
		kind = "song"
	}
	if kind != "song" && kind != "playlist" {
		abortError(c, http.StatusBadRequest, "invalid_type", "搜索类型只能是 song 或 playlist")
		return
	}
	user, _ := currentUser(c)
	cookie := s.bindingCookie(c.Request.Context(), user.ID, "qq")
	cacheKey := "qqmusic:" + kind + ":" + strings.ToLower(q) + ":" + strconvItoa(page)
	if cookie != "" {
		cacheKey += ":bound:" + user.ID.String()
	}
	s.serveCachedSearch(c, cacheKey, func() (any, error) {
		items, hasMore, err := s.qqmusic.SearchWithCookie(c.Request.Context(), q, kind, page, cookie)
		if err != nil {
			return nil, err
		}
		resp := api.QqSearchResponse{
			Items:   make([]api.QqSearchItem, 0, len(items)),
			Page:    page,
			HasMore: hasMore,
		}
		for _, item := range items {
			row := api.QqSearchItem{Kind: api.QqSearchItemKind(item.Kind)}
			if item.Song != nil {
				sg := item.Song
				row.Song = &api.QqSong{
					Mid:      sg.Mid,
					Name:     sg.Name,
					Artists:  sg.Artists,
					Album:    sg.Album,
					Cover:    sg.Cover,
					Duration: float32(sg.Duration),
					Vip:      sg.Vip,
				}
			}
			if item.Playlist != nil {
				pl := item.Playlist
				row.Playlist = &api.QqSearchPlaylist{
					Id:        pl.ID,
					Name:      pl.Name,
					Cover:     pl.Cover,
					Creator:   pl.Creator,
					SongCount: pl.SongCount,
				}
			}
			resp.Items = append(resp.Items, row)
		}
		return resp, nil
	}, func(err error) {
		if errors.Is(err, qqmusic.ErrInvalidInput) {
			s.writeQQMusicError(c, err, "搜索关键词不正确")
			return
		}
		s.writeQQMusicError(c, err, "搜索 QQ 音乐内容失败，请稍后重试")
	})
}

func strconvItoa(n int) string {
	// small local formatter avoiding another strconv import in this file
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func (s *Server) handleSearchCloudStorageMedia(c *gin.Context) {
	_, row, ok := s.loadOwnedCloudStorage(c)
	if !ok {
		return
	}
	q := strings.TrimSpace(c.Query("q"))
	if q == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入搜索关键词")
		return
	}
	if utf8.RuneCountInString(q) > 80 {
		abortError(c, http.StatusBadRequest, "invalid_input", "搜索关键词不能超过 80 个字符")
		return
	}
	category := strings.TrimSpace(c.Query("category"))
	if category == "" {
		category = libraryCategoryWatch
	}
	if category != libraryCategoryWatch && category != libraryCategoryListen {
		abortError(c, http.StatusBadRequest, "invalid_category", "分类只能是 watch 或 listen")
		return
	}
	limit := cloudSearchPageLimit
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		if n, err := strconvAtoiPositive(raw); err == nil {
			if n > cloudSearchPageLimit {
				n = cloudSearchPageLimit
			}
			limit = n
		}
	}
	offset := 0
	if raw := strings.TrimSpace(c.Query("offset")); raw != "" {
		n, err := strconvAtoiPositive(raw)
		if err != nil {
			// offset 0 is valid; parse with a permissive Atoi fallback.
			n = 0
			for _, r := range raw {
				if r < '0' || r > '9' {
					abortError(c, http.StatusBadRequest, "invalid_offset", "offset 参数不正确")
					return
				}
				n = n*10 + int(r-'0')
				if n > cloudSearchMaxTotal {
					n = cloudSearchMaxTotal
				}
			}
		}
		offset = n
	}
	if offset >= cloudSearchMaxTotal {
		c.JSON(http.StatusOK, api.CloudStorageSearchResponse{
			Query:      q,
			Category:   api.CloudStorageSearchResponseCategory(category),
			Offset:     offset,
			NextOffset: offset,
			HasMore:    false,
			Items:      []api.CloudStorageEntry{},
		})
		return
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
		return
	}
	needle := strings.ToLower(q)
	ctx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageScanTimeout)
	defer cancel()

	if storage.IsMediaServer(row.Kind) {
		entries, hasMore, searchErr := s.storages.SearchMedia(ctx, cfg, q, category, offset, limit)
		if searchErr != nil {
			writeCloudStorageError(c, s, searchErr)
			return
		}
		items := make([]api.CloudStorageEntry, 0, len(entries))
		for _, entry := range entries {
			items = append(items, cloudEntryToAPI(entry, true))
		}
		nextOffset := offset + len(items)
		if nextOffset >= cloudSearchMaxTotal {
			hasMore = false
		}
		c.JSON(http.StatusOK, api.CloudStorageSearchResponse{
			Query:      q,
			Category:   api.CloudStorageSearchResponseCategory(category),
			Offset:     offset,
			NextOffset: nextOffset,
			HasMore:    hasMore,
			Items:      items,
		})
		return
	}

	found := make([]api.CloudStorageEntry, 0, limit)
	totalMatches := 0
	hasMore := false
	queue := []string{""}
	visited := 0
	for len(queue) > 0 && totalMatches < cloudSearchMaxTotal {
		dir := queue[0]
		queue = queue[1:]
		if visited >= cloudStorageMaxScanDirs {
			break
		}
		visited++
		entries, listErr := s.storages.List(ctx, cfg, dir)
		if listErr != nil {
			writeCloudStorageError(c, s, listErr)
			return
		}
		sortCloudEntries(entries)
		for _, entry := range entries {
			if entry.IsDir {
				queue = append(queue, entry.Path)
				continue
			}
			mt := storage.EntryMediaType(entry)
			accept := (category == libraryCategoryWatch && mt == libraryMediaVOD) ||
				(category == libraryCategoryListen && (mt == libraryMediaAudio || mt == libraryMediaLyric))
			if !accept {
				continue
			}
			if !strings.Contains(strings.ToLower(entry.Name), needle) &&
				!strings.Contains(strings.ToLower(entry.Path), needle) {
				continue
			}
			if totalMatches >= offset {
				if len(found) < limit {
					found = append(found, cloudEntryToAPI(entry, true))
				} else {
					hasMore = true
					break
				}
			}
			totalMatches++
		}
		if hasMore {
			break
		}
	}
	nextOffset := offset + len(found)
	if len(found) == 0 || !hasMore {
		hasMore = hasMore && nextOffset < cloudSearchMaxTotal
	}
	c.JSON(http.StatusOK, api.CloudStorageSearchResponse{
		Query:      q,
		Category:   api.CloudStorageSearchResponseCategory(category),
		Offset:     offset,
		NextOffset: nextOffset,
		HasMore:    hasMore,
		Items:      found,
	})
}
