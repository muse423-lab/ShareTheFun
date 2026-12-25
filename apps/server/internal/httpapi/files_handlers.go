package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bilibili"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
	"sharethefun/server/internal/qqmusic"
	"sharethefun/server/internal/storage"
)

const (
	maxLibraryNameLen         = 80
	maxLibraryURLBytes        = 2048
	maxLibraryDuration        = 24 * 3600
	libraryKindFolder         = "folder"
	libraryKindItem           = "item"
	libraryMediaVOD           = "vod"
	libraryMediaLive          = "live"
	libraryMediaAudio         = "audio"
	libraryMediaLyric         = "lyric"
	libraryCategoryWatch      = "watch"
	libraryCategoryListen     = "listen"
	librarySourceURL          = "url"
	librarySourceBilibili     = "bilibili"
	librarySourceNetease      = "netease"
	librarySourceQQ           = "qq"
	librarySourceStorage      = "storage"
	librarySourceHongguo      = "hongguo"
	relayURLPrefix            = "/api/v1/relay/"
	maxListenDirectoryEntries = 500
)

func cloudStreamURL(roomCode string, fileID uuid.UUID, fileName string) string {
	raw := "/api/v1/rooms/" + roomCode + "/files/" + fileID.String() + "/stream"
	if strings.TrimSpace(fileName) != "" {
		raw += "?name=" + url.QueryEscape(fileName)
	}
	return raw
}

func cloudCoverURL(roomCode string, fileID uuid.UUID) string {
	return "/api/v1/rooms/" + roomCode + "/files/" + fileID.String() + "/cover"
}

func normalizeLibraryName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if strings.ContainsAny(name, "\r\n\t") {
		return "", errors.New("名称需为 1–80 个字符")
	}
	if n := utf8.RuneCountInString(name); n < 1 || n > maxLibraryNameLen {
		return "", errors.New("名称需为 1–80 个字符")
	}
	return name, nil
}

// validateLibraryURL accepts http(s) URLs or same-origin temporary relay paths.
func validateLibraryURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxLibraryURLBytes {
		return "", errors.New("媒体链接格式不正确")
	}
	if strings.HasPrefix(raw, relayURLPrefix) {
		return raw, nil
	}
	u, err := url.ParseRequestURI(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New("只支持 http/https 链接或本地上传的临时文件")
	}
	return raw, nil
}

// relayFileID extracts the relay id from a stored /api/v1/relay/<id>.<ext> URL.
func relayFileID(fileURL string) (string, bool) {
	if !strings.HasPrefix(fileURL, relayURLPrefix) {
		return "", false
	}
	name := strings.TrimPrefix(fileURL, relayURLPrefix)
	if i := strings.IndexAny(name, "?#"); i >= 0 {
		name = name[:i]
	}
	if i := strings.Index(name, "/"); i >= 0 {
		return "", false
	}
	id := name
	if i := strings.Index(name, "."); i >= 0 {
		id = name[:i]
	}
	if id == "" {
		return "", false
	}
	return id, true
}

func toAPIRoomFile(f db.RoomFile) api.RoomFile {
	var parentID *string
	if f.ParentID != nil {
		v := f.ParentID.String()
		parentID = &v
	}
	mediaType := ""
	if f.MediaType != nil {
		mediaType = *f.MediaType
	}
	fileURL := ""
	if f.Url != nil {
		fileURL = *f.Url
	}
	source := f.Source
	if source == "" {
		source = librarySourceURL
	}
	return api.RoomFile{
		Id:               f.ID.String(),
		RoomId:           f.RoomID.String(),
		ParentId:         parentID,
		Kind:             f.Kind,
		Name:             f.Name,
		Category:         f.Category,
		MediaType:        mediaType,
		Url:              fileURL,
		Duration:         f.Duration,
		Direct:           f.Direct,
		Source:           source,
		Bvid:             f.Bvid,
		Cid:              f.Cid,
		NeteaseId:        f.NeteaseID,
		QqMid:            f.QqMid,
		LiveRoomId:       f.LiveRoomID,
		Artist:           f.Artist,
		Album:            f.Album,
		Cover:            f.Cover,
		StorageId:        uuidPtrString(f.StorageID),
		StorageName:      f.StorageName,
		StorageType:      f.StorageKind,
		RemotePath:       f.RemotePath,
		HongguoDramaId:   f.HongguoDramaID,
		HongguoEpisodeId: f.HongguoEpisodeID,
		CreatedAt:        f.CreatedAt.UTC(),
	}
}

func uuidPtrString(id *uuid.UUID) *string {
	if id == nil {
		return nil
	}
	v := id.String()
	return &v
}

// requireController ensures the caller is a room controller (owner, admin or
// granted controller), writing 403/500 responses otherwise.
func (s *Server) requireController(c *gin.Context, roomID, userID uuid.UUID) bool {
	m, ok, err := s.membership(c.Request.Context(), roomID, userID)
	if err != nil {
		s.log.Error("controller membership check", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return false
	}
	if !ok {
		abortError(c, http.StatusForbidden, "not_member", "加入房间后才能执行此操作")
		return false
	}
	if m.Role != "owner" && m.Role != "admin" && !m.IsController {
		abortError(c, http.StatusForbidden, "forbidden", "只有控制者可以管理文件")
		return false
	}
	return true
}

// resolveLibraryParent validates an optional parent folder id.
func (s *Server) resolveLibraryParent(c *gin.Context, roomID uuid.UUID, raw *string, category string) (*uuid.UUID, bool) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil, true
	}
	id, err := uuid.Parse(strings.TrimSpace(*raw))
	if err != nil {
		abortError(c, http.StatusBadRequest, "folder_not_found", "目标文件夹不存在")
		return nil, false
	}
	node, err := s.queries.GetRoomFile(c.Request.Context(), db.GetRoomFileParams{ID: id, RoomID: roomID})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (node.Kind != libraryKindFolder || node.Category != category)) {
		abortError(c, http.StatusBadRequest, "folder_not_found", "目标文件夹不存在")
		return nil, false
	}
	if err != nil {
		s.log.Error("resolve library parent", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return nil, false
	}
	return &id, true
}

func (s *Server) handleListRoomFiles(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return
	}
	rows, err := s.queries.ListRoomFiles(c.Request.Context(), r.ID)
	if err != nil {
		s.log.Error("list room files", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.RoomFile, 0, len(rows))
	for _, row := range rows {
		// Relay uploads are ephemeral (room-scoped temp files). Drop library
		// entries whose relay file has expired or disappeared after a restart so
		// the file list never advertises files that can no longer be played.
		if row.Kind == libraryKindItem && row.Url != nil && s.relay != nil {
			if relayID, ok := relayFileID(*row.Url); ok {
				if _, live := s.relay.Get(relayID); !live {
					if _, delErr := s.queries.DeleteRoomFile(c.Request.Context(), db.DeleteRoomFileParams{
						ID: row.ID, RoomID: row.RoomID,
					}); delErr != nil {
						s.log.Warn("prune expired relay library item", "error", delErr)
					}
					continue
				}
			}
		}
		items = append(items, toAPIRoomFile(row))
	}
	c.JSON(http.StatusOK, api.RoomFileListResponse{Items: items})
}

// listenDirectoryFull reports whether a music directory with `children`
// direct entries (files and subfolders alike) has reached its capacity.
func listenDirectoryFull(children int32) bool {
	return int(children) >= maxListenDirectoryEntries
}

// ensureListenDirectoryCapacity enforces the 500-entry limit for a music
// (listen) directory, counting both files and subfolders directly inside it.
func (s *Server) ensureListenDirectoryCapacity(c *gin.Context, roomID uuid.UUID, category string, parentID *uuid.UUID) bool {
	if category != libraryCategoryListen {
		return true
	}
	count, err := s.queries.CountRoomFileChildren(c.Request.Context(), db.CountRoomFileChildrenParams{
		RoomID:   roomID,
		Category: category,
		ParentID: parentID,
	})
	if err != nil {
		s.log.Error("count listen directory children", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return false
	}
	if listenDirectoryFull(count) {
		abortError(c, http.StatusConflict, "directory_full", "当前目录最多只能包含 500 个文件或文件夹，请先清理后再添加")
		return false
	}
	return true
}

func (s *Server) handleCreateRoomFolder(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if !s.requireController(c, r.ID, user.ID) {
		return
	}
	var req api.RoomFolderCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	name, err := normalizeLibraryName(req.Name)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}
	category := libraryCategoryWatch
	if req.Category != nil && strings.TrimSpace(*req.Category) != "" {
		category = strings.TrimSpace(*req.Category)
	}
	if category != libraryCategoryWatch && category != libraryCategoryListen {
		abortError(c, http.StatusBadRequest, "invalid_category", "分类只能是 watch 或 listen")
		return
	}
	parentID, ok := s.resolveLibraryParent(c, r.ID, req.ParentId, category)
	if !ok {
		return
	}
	if !s.ensureListenDirectoryCapacity(c, r.ID, category, parentID) {
		return
	}
	createdBy := user.ID
	folder, err := s.queries.CreateRoomFolder(c.Request.Context(), db.CreateRoomFolderParams{
		RoomID:    r.ID,
		ParentID:  parentID,
		Name:      name,
		Category:  category,
		CreatedBy: &createdBy,
	})
	if err != nil {
		s.log.Error("create room folder", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusCreated, toAPIRoomFile(folder))
}

// normalizeHongguoItemSource validates a Hongguo room item creation request.
// It returns normalized drama/episode ids and the canonical page URL, or a 400
// error code/message. The request url is ignored: Hongguo room items must
// never persist a resolved playback address, only the stable page URL
// generated from the drama and episode ids.
func normalizeHongguoItemSource(req api.RoomItemCreateRequest, mediaType string) (dramaID, episodeID, mediaURL, code, message string) {
	if mediaType != libraryMediaVOD {
		return "", "", "", "invalid_media_type", "红果短剧只能作为视频点播添加"
	}
	if req.Direct != nil && *req.Direct {
		return "", "", "", "invalid_input", "红果短剧不支持直连播放"
	}
	if req.HongguoDramaId != nil {
		dramaID = strings.TrimSpace(*req.HongguoDramaId)
	}
	if req.HongguoEpisodeId != nil {
		episodeID = strings.TrimSpace(*req.HongguoEpisodeId)
	}
	if !hongguo.ValidID(dramaID) || !hongguo.ValidID(episodeID) {
		return "", "", "", "invalid_hongguo", "红果短剧信息不正确"
	}
	if strings.HasPrefix(strings.TrimSpace(req.Url), relayURLPrefix) {
		return "", "", "", "invalid_url", "红果短剧链接格式不正确"
	}
	return dramaID, episodeID, hongguo.DramaURL(dramaID, episodeID), "", ""
}

func (s *Server) handleCreateRoomItem(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if !s.requireController(c, r.ID, user.ID) {
		return
	}
	var req api.RoomItemCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	source := librarySourceURL
	if req.Source != nil && strings.TrimSpace(*req.Source) != "" {
		source = strings.TrimSpace(*req.Source)
	}
	name, err := normalizeLibraryName(req.Name)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}
	mediaType := strings.TrimSpace(req.MediaType)
	if mediaType != libraryMediaVOD && mediaType != libraryMediaLive && mediaType != libraryMediaAudio && mediaType != libraryMediaLyric {
		abortError(c, http.StatusBadRequest, "invalid_media_type", "媒体类型只能是 vod、live、audio 或 lyric")
		return
	}
	if source != librarySourceURL && source != librarySourceBilibili && source != librarySourceNetease &&
		source != librarySourceQQ && source != librarySourceStorage && source != librarySourceHongguo {
		abortError(c, http.StatusBadRequest, "invalid_source", "媒体来源只能是 url、bilibili、netease、qq、storage 或 hongguo")
		return
	}
	var bilibiliBvid *string
	var bilibiliCid *int64
	var bilibiliLiveID *int64
	var neteaseID *int64
	var qqMid *string
	var hongguoDramaID *string
	var hongguoEpisodeID *string
	if source == librarySourceBilibili {
		if mediaType == libraryMediaLive {
			if req.LiveRoomId == nil || *req.LiveRoomId <= 0 {
				abortError(c, http.StatusBadRequest, "invalid_bilibili", "缺少 B 站直播间信息")
				return
			}
			liveID := *req.LiveRoomId
			bilibiliLiveID = &liveID
			rawURL := strings.TrimSpace(req.Url)
			if rawURL == "" {
				rawURL = "https://live.bilibili.com/" + strconv.FormatInt(liveID, 10)
			}
			if strings.HasPrefix(rawURL, relayURLPrefix) {
				abortError(c, http.StatusBadRequest, "invalid_url", "B 站直播链接格式不正确")
				return
			}
			req.Url = rawURL
		} else if mediaType == libraryMediaVOD {
			if req.Bvid == nil || req.Cid == nil {
				abortError(c, http.StatusBadRequest, "invalid_bilibili", "缺少 B 站视频信息")
				return
			}
			bvid := strings.TrimSpace(*req.Bvid)
			if !bilibili.ValidBvid(bvid) || *req.Cid <= 0 {
				abortError(c, http.StatusBadRequest, "invalid_bilibili", "B 站视频信息不正确")
				return
			}
			bilibiliBvid = &bvid
			bilibiliCid = req.Cid
			rawURL := strings.TrimSpace(req.Url)
			if rawURL == "" {
				rawURL = "https://www.bilibili.com/video/" + bvid
			}
			if strings.HasPrefix(rawURL, relayURLPrefix) {
				abortError(c, http.StatusBadRequest, "invalid_url", "B 站视频链接格式不正确")
				return
			}
			req.Url = rawURL
		} else {
			abortError(c, http.StatusBadRequest, "invalid_media_type", "B 站内容只能作为视频点播或直播添加")
			return
		}
	}
	if source == librarySourceQQ {
		if mediaType != libraryMediaAudio {
			abortError(c, http.StatusBadRequest, "invalid_media_type", "QQ 音乐歌曲只能作为音频添加")
			return
		}
		mid := ""
		if req.QqMid != nil {
			mid = strings.TrimSpace(*req.QqMid)
		}
		if !qqmusic.ValidMid(mid) {
			abortError(c, http.StatusBadRequest, "invalid_qqmusic", "QQ 音乐歌曲信息不正确")
			return
		}
		qqMid = &mid
		rawURL := strings.TrimSpace(req.Url)
		if rawURL == "" {
			rawURL = qqmusic.SongURL(mid)
		}
		if strings.HasPrefix(rawURL, relayURLPrefix) {
			abortError(c, http.StatusBadRequest, "invalid_url", "QQ 音乐链接格式不正确")
			return
		}
		req.Url = rawURL
	}
	if source == librarySourceNetease {
		if mediaType != libraryMediaAudio {
			abortError(c, http.StatusBadRequest, "invalid_media_type", "网易云歌曲只能作为音频添加")
			return
		}
		if req.NeteaseId == nil || *req.NeteaseId <= 0 {
			abortError(c, http.StatusBadRequest, "invalid_netease", "缺少网易云歌曲信息")
			return
		}
		id := *req.NeteaseId
		neteaseID = &id
		rawURL := strings.TrimSpace(req.Url)
		if rawURL == "" {
			rawURL = "https://music.163.com/song?id=" + strings.TrimSpace(strconv.FormatInt(id, 10))
		}
		if strings.HasPrefix(rawURL, relayURLPrefix) {
			abortError(c, http.StatusBadRequest, "invalid_url", "网易云歌曲链接格式不正确")
			return
		}
		req.Url = rawURL
	}
	if source == librarySourceHongguo {
		dramaID, episodeID, mediaURL, code, msg := normalizeHongguoItemSource(req, mediaType)
		if code != "" {
			abortError(c, http.StatusBadRequest, code, msg)
			return
		}
		hongguoDramaID = &dramaID
		hongguoEpisodeID = &episodeID
		req.Url = mediaURL
	}
	itemID := uuid.New()
	var storageID *uuid.UUID
	var storageName *string
	var storageKind *string
	var remotePath *string
	mediaURL := ""
	var storageKindValue string
	if source == librarySourceStorage {
		if mediaType == libraryMediaLive {
			abortError(c, http.StatusBadRequest, "invalid_media_type", "云存储内容只能作为视频点播、音频或歌词添加")
			return
		}
		if req.StorageId == nil || strings.TrimSpace(*req.StorageId) == "" {
			abortError(c, http.StatusBadRequest, "invalid_storage", "缺少云存储连接")
			return
		}
		sid, parseErr := uuid.Parse(strings.TrimSpace(*req.StorageId))
		if parseErr != nil {
			abortError(c, http.StatusBadRequest, "invalid_storage", "云存储连接不存在")
			return
		}
		row, getErr := s.queries.GetCloudStorage(c.Request.Context(), db.GetCloudStorageParams{ID: sid, UserID: user.ID})
		if errors.Is(getErr, pgx.ErrNoRows) {
			abortError(c, http.StatusBadRequest, "invalid_storage", "云存储连接不存在")
			return
		}
		if getErr != nil {
			s.log.Error("get cloud storage for room item", "error", getErr)
			abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
			return
		}
		rawPath := ""
		if req.RemotePath != nil {
			rawPath = *req.RemotePath
		}
		normalized, normErr := storage.NormalizePath(rawPath)
		if normErr != nil || normalized == "" {
			abortError(c, http.StatusBadRequest, "invalid_storage_path", "云端文件路径不正确")
			return
		}
		if !storage.MediaTypeMatchesKind(row.Kind, mediaType, normalized) {
			abortError(c, http.StatusBadRequest, "invalid_media_type", "云端文件类型与媒体类型不匹配")
			return
		}
		storageID = &sid
		nameCopy := row.Name
		storageName = &nameCopy
		kindCopy := row.Kind
		storageKind = &kindCopy
		storageKindValue = row.Kind
		pathCopy := normalized
		remotePath = &pathCopy
		mediaURL = cloudStreamURL(r.Code, itemID, storage.BaseName(normalized))
	} else {
		validated, validErr := validateLibraryURL(req.Url)
		if validErr != nil {
			abortError(c, http.StatusBadRequest, "invalid_url", validErr.Error())
			return
		}
		mediaURL = validated
	}
	duration := req.Duration
	if mediaType == libraryMediaLive || mediaType == libraryMediaLyric {
		duration = 0
	} else if duration < 0 || duration > maxLibraryDuration {
		abortError(c, http.StatusBadRequest, "invalid_duration", "时长参数不正确")
		return
	}
	category := libraryCategoryWatch
	if mediaType == libraryMediaAudio || mediaType == libraryMediaLyric {
		category = libraryCategoryListen
	}
	parentID, ok := s.resolveLibraryParent(c, r.ID, req.ParentId, category)
	if !ok {
		return
	}
	if !s.ensureListenDirectoryCapacity(c, r.ID, category, parentID) {
		return
	}
	// Direct playback only applies to remote links; relay uploads and Hongguo
	// short-drama entries always stay in proxy/same-origin mode.
	direct := false
	if storage.IsMediaServer(storageKindValue) || source == librarySourceHongguo {
		direct = false
	} else if req.Direct != nil && !strings.HasPrefix(mediaURL, relayURLPrefix) {
		direct = *req.Direct
	}
	var artistPtr, albumPtr, coverPtr *string
	if req.Artist != nil {
		artist := strings.TrimSpace(*req.Artist)
		if utf8.RuneCountInString(artist) > 200 {
			abortError(c, http.StatusBadRequest, "invalid_artist", "歌手名不能超过 200 个字符")
			return
		}
		if artist != "" {
			artistPtr = &artist
		}
	}
	if req.Album != nil {
		album := strings.TrimSpace(*req.Album)
		if utf8.RuneCountInString(album) > 200 {
			abortError(c, http.StatusBadRequest, "invalid_album", "专辑名不能超过 200 个字符")
			return
		}
		if album != "" {
			albumPtr = &album
		}
	}
	if req.Cover != nil {
		cover := strings.TrimSpace(*req.Cover)
		if cover != "" {
			u, err := url.ParseRequestURI(cover)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || len(cover) > maxLibraryURLBytes {
				abortError(c, http.StatusBadRequest, "invalid_cover", "封面链接格式不正确")
				return
			}
			coverPtr = &cover
		}
	}
	if storage.IsMediaServer(storageKindValue) && mediaType == libraryMediaAudio {
		coverURL := cloudCoverURL(r.Code, itemID)
		coverPtr = &coverURL
	}
	createdBy := user.ID
	item, err := s.queries.CreateRoomItem(c.Request.Context(), db.CreateRoomItemParams{
		ID:               itemID,
		RoomID:           r.ID,
		ParentID:         parentID,
		Name:             name,
		Category:         category,
		MediaType:        &mediaType,
		Url:              &mediaURL,
		Duration:         duration,
		Direct:           direct,
		Source:           source,
		Bvid:             bilibiliBvid,
		Cid:              bilibiliCid,
		NeteaseID:        neteaseID,
		QqMid:            qqMid,
		LiveRoomID:       bilibiliLiveID,
		Artist:           artistPtr,
		Album:            albumPtr,
		Cover:            coverPtr,
		CreatedBy:        &createdBy,
		StorageID:        storageID,
		StorageName:      storageName,
		StorageKind:      storageKind,
		RemotePath:       remotePath,
		HongguoDramaID:   hongguoDramaID,
		HongguoEpisodeID: hongguoEpisodeID,
	})
	if err != nil {
		s.log.Error("create room item", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusCreated, toAPIRoomFile(item))
}

func (s *Server) handleRenameRoomFile(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if !s.requireController(c, r.ID, user.ID) {
		return
	}
	fileID, err := uuid.Parse(c.Param("fileId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	var req api.RoomFileUpdateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	name, err := normalizeLibraryName(req.Name)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}
	updated, err := s.queries.RenameRoomFile(c.Request.Context(), db.RenameRoomFileParams{
		ID: fileID, RoomID: r.ID, Name: name,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	if err != nil {
		s.log.Error("rename room file", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	c.JSON(http.StatusOK, toAPIRoomFile(updated))
}

func (s *Server) handleDeleteRoomFile(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if !s.requireController(c, r.ID, user.ID) {
		return
	}
	fileID, err := uuid.Parse(c.Param("fileId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	ctx := c.Request.Context()
	rows, listErr := s.queries.ListRoomFiles(ctx, r.ID)
	deletedIDs := collectDeletedFileIDs(rows, fileID)
	deletedWatchURLs := map[string]bool{}
	remainingWatchURLs := map[string]bool{}
	if listErr == nil {
		for _, f := range rows {
			if f.Category != libraryCategoryWatch || f.Kind != libraryKindItem || f.Url == nil || *f.Url == "" {
				continue
			}
			if deletedIDs[f.ID.String()] {
				deletedWatchURLs[*f.Url] = true
			} else {
				remainingWatchURLs[*f.Url] = true
			}
		}
	}

	deleted, err := s.queries.DeleteRoomFile(ctx, db.DeleteRoomFileParams{
		ID: fileID, RoomID: r.ID,
	})
	if err != nil {
		s.log.Error("delete room file", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if deleted == 0 {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	if listErr != nil {
		s.log.Warn("list room files before delete", "error", listErr)
	}
	if len(deletedWatchURLs) > 0 {
		actor := activity.Actor{ID: user.ID.String(), DisplayName: user.DisplayName}
		s.stopWatchIfSourceDeleted(ctx, r.ID, actor, deletedWatchURLs, remainingWatchURLs)
	}
	c.Status(http.StatusNoContent)
}

// collectDeletedFileIDs returns the target id plus every descendant folder/file
// that the room_files ON DELETE CASCADE will remove together with it.
func collectDeletedFileIDs(rows []db.RoomFile, target uuid.UUID) map[string]bool {
	deleted := map[string]bool{target.String(): true}
	for {
		changed := false
		for _, f := range rows {
			if f.ParentID == nil || deleted[f.ID.String()] {
				continue
			}
			if deleted[f.ParentID.String()] {
				deleted[f.ID.String()] = true
				changed = true
			}
		}
		if !changed {
			return deleted
		}
	}
}

// stopWatchIfSourceDeleted ends the watch stage activity when the video that
// is currently playing was removed from the room library.
func (s *Server) stopWatchIfSourceDeleted(ctx context.Context, roomID uuid.UUID, actor activity.Actor, deletedWatchURLs, remainingWatchURLs map[string]bool) {
	stageEnv, _ := s.activity.Snapshot(ctx, roomID)
	if stageEnv.Kind != activity.KindWatch {
		return
	}
	var state activity.WatchState
	if err := json.Unmarshal(stageEnv.State, &state); err != nil {
		return
	}
	sourceURL := state.Source.URL
	if sourceURL == "" || !deletedWatchURLs[sourceURL] || remainingWatchURLs[sourceURL] {
		return
	}
	if _, err := s.activity.Apply(ctx, roomID, actor, activity.ChannelStage, "set", json.RawMessage(`{"kind":""}`), true); err != nil {
		s.log.Warn("stop watch after file delete", "roomId", roomID, "error", err)
	}
}
