package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bilibili"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/qqmusic"
	"sharethefun/server/internal/storage"
)

// roomItemRequestError carries the HTTP error response for room item creation
// so per-source validators can stay pure and preserve the existing error codes
// and messages.
type roomItemRequestError struct {
	status  int
	code    string
	message string
}

func badRoomItemRequest(code, message string) *roomItemRequestError {
	return &roomItemRequestError{status: http.StatusBadRequest, code: code, message: message}
}

func internalRoomItemError() *roomItemRequestError {
	return &roomItemRequestError{
		status:  http.StatusInternalServerError,
		code:    "internal_error",
		message: "服务暂时不可用，请稍后再试",
	}
}

func abortRoomItemError(c *gin.Context, err *roomItemRequestError) {
	abortError(c, err.status, err.code, err.message)
}

type roomItemBasics struct {
	source    string
	name      string
	mediaType string
}

// roomItemFields holds the normalized source-specific fields persisted on a
// room item.
type roomItemFields struct {
	mediaURL         string
	bilibiliBvid     *string
	bilibiliCid      *int64
	bilibiliLiveID   *int64
	neteaseID        *int64
	qqMid            *string
	hongguoDramaID   *string
	hongguoEpisodeID *string
	storageID        *uuid.UUID
	storageName      *string
	storageKind      *string
	storageKindValue string
	remotePath       *string
}

// normalizeRoomItemBasics validates and normalizes the source-independent
// request fields in the same order as the original handler.
func normalizeRoomItemBasics(req api.RoomItemCreateRequest) (roomItemBasics, *roomItemRequestError) {
	source := librarySourceURL
	if req.Source != nil && strings.TrimSpace(*req.Source) != "" {
		source = strings.TrimSpace(*req.Source)
	}
	name, err := normalizeLibraryName(req.Name)
	if err != nil {
		return roomItemBasics{}, badRoomItemRequest("invalid_name", err.Error())
	}
	mediaType := strings.TrimSpace(req.MediaType)
	if mediaType != libraryMediaVOD && mediaType != libraryMediaLive && mediaType != libraryMediaAudio && mediaType != libraryMediaLyric {
		return roomItemBasics{}, badRoomItemRequest("invalid_media_type", "媒体类型只能是 vod、live、audio 或 lyric")
	}
	if source != librarySourceURL && source != librarySourceBilibili && source != librarySourceNetease &&
		source != librarySourceQQ && source != librarySourceStorage && source != librarySourceHongguo {
		return roomItemBasics{}, badRoomItemRequest("invalid_source", "媒体来源只能是 url、bilibili、netease、qq、storage 或 hongguo")
	}
	return roomItemBasics{source: source, name: name, mediaType: mediaType}, nil
}

// resolveRoomItemSource dispatches to the per-source normalizer. Non-storage
// URLs are validated by validateLibraryURL after this step.
func (s *Server) resolveRoomItemSource(
	ctx context.Context,
	r db.Room,
	userID, itemID uuid.UUID,
	req api.RoomItemCreateRequest,
	basics roomItemBasics,
) (roomItemFields, *roomItemRequestError) {
	switch basics.source {
	case librarySourceBilibili:
		return normalizeBilibiliItemSource(req, basics.mediaType)
	case librarySourceQQ:
		return normalizeQQMusicItemSource(req, basics.mediaType)
	case librarySourceNetease:
		return normalizeNeteaseItemSource(req, basics.mediaType)
	case librarySourceHongguo:
		dramaID, episodeID, mediaURL, code, msg := normalizeHongguoItemSource(req, basics.mediaType)
		if code != "" {
			return roomItemFields{}, badRoomItemRequest(code, msg)
		}
		return roomItemFields{
			mediaURL:         mediaURL,
			hongguoDramaID:   &dramaID,
			hongguoEpisodeID: &episodeID,
		}, nil
	case librarySourceStorage:
		return s.normalizeStorageItemSource(ctx, r.Code, userID, itemID, req, basics.mediaType)
	default:
		return roomItemFields{mediaURL: req.Url}, nil
	}
}

// normalizeBilibiliItemSource validates Bilibili video/live metadata and
// resolves the canonical fallback URL.
func normalizeBilibiliItemSource(req api.RoomItemCreateRequest, mediaType string) (roomItemFields, *roomItemRequestError) {
	var fields roomItemFields
	switch mediaType {
	case libraryMediaLive:
		if req.LiveRoomId == nil || *req.LiveRoomId <= 0 {
			return fields, badRoomItemRequest("invalid_bilibili", "缺少 B 站直播间信息")
		}
		liveID := *req.LiveRoomId
		fields.bilibiliLiveID = &liveID
		rawURL := strings.TrimSpace(req.Url)
		if rawURL == "" {
			rawURL = "https://live.bilibili.com/" + strconv.FormatInt(liveID, 10)
		}
		if strings.HasPrefix(rawURL, relayURLPrefix) {
			return roomItemFields{}, badRoomItemRequest("invalid_url", "B 站直播链接格式不正确")
		}
		fields.mediaURL = rawURL
	case libraryMediaVOD:
		if req.Bvid == nil || req.Cid == nil {
			return fields, badRoomItemRequest("invalid_bilibili", "缺少 B 站视频信息")
		}
		bvid := strings.TrimSpace(*req.Bvid)
		if !bilibili.ValidBvid(bvid) || *req.Cid <= 0 {
			return fields, badRoomItemRequest("invalid_bilibili", "B 站视频信息不正确")
		}
		fields.bilibiliBvid = &bvid
		fields.bilibiliCid = req.Cid
		rawURL := strings.TrimSpace(req.Url)
		if rawURL == "" {
			rawURL = "https://www.bilibili.com/video/" + bvid
		}
		if strings.HasPrefix(rawURL, relayURLPrefix) {
			return roomItemFields{}, badRoomItemRequest("invalid_url", "B 站视频链接格式不正确")
		}
		fields.mediaURL = rawURL
	default:
		return fields, badRoomItemRequest("invalid_media_type", "B 站内容只能作为视频点播或直播添加")
	}
	return fields, nil
}

// normalizeQQMusicItemSource validates QQ Music metadata and resolves the
// canonical fallback URL.
func normalizeQQMusicItemSource(req api.RoomItemCreateRequest, mediaType string) (roomItemFields, *roomItemRequestError) {
	var fields roomItemFields
	if mediaType != libraryMediaAudio {
		return fields, badRoomItemRequest("invalid_media_type", "QQ 音乐歌曲只能作为音频添加")
	}
	mid := ""
	if req.QqMid != nil {
		mid = strings.TrimSpace(*req.QqMid)
	}
	if !qqmusic.ValidMid(mid) {
		return fields, badRoomItemRequest("invalid_qqmusic", "QQ 音乐歌曲信息不正确")
	}
	fields.qqMid = &mid
	rawURL := strings.TrimSpace(req.Url)
	if rawURL == "" {
		rawURL = qqmusic.SongURL(mid)
	}
	if strings.HasPrefix(rawURL, relayURLPrefix) {
		return roomItemFields{}, badRoomItemRequest("invalid_url", "QQ 音乐链接格式不正确")
	}
	fields.mediaURL = rawURL
	return fields, nil
}

// normalizeNeteaseItemSource validates NetEase metadata and resolves the
// canonical fallback URL.
func normalizeNeteaseItemSource(req api.RoomItemCreateRequest, mediaType string) (roomItemFields, *roomItemRequestError) {
	var fields roomItemFields
	if mediaType != libraryMediaAudio {
		return fields, badRoomItemRequest("invalid_media_type", "网易云歌曲只能作为音频添加")
	}
	if req.NeteaseId == nil || *req.NeteaseId <= 0 {
		return fields, badRoomItemRequest("invalid_netease", "缺少网易云歌曲信息")
	}
	id := *req.NeteaseId
	fields.neteaseID = &id
	rawURL := strings.TrimSpace(req.Url)
	if rawURL == "" {
		rawURL = "https://music.163.com/song?id=" + strings.TrimSpace(strconv.FormatInt(id, 10))
	}
	if strings.HasPrefix(rawURL, relayURLPrefix) {
		return roomItemFields{}, badRoomItemRequest("invalid_url", "网易云歌曲链接格式不正确")
	}
	fields.mediaURL = rawURL
	return fields, nil
}

// normalizeStorageItemSource validates the cloud storage connection and remote
// path, preserving fnOS-specific rules and error precedence.
func (s *Server) normalizeStorageItemSource(
	ctx context.Context,
	roomCode string,
	userID, itemID uuid.UUID,
	req api.RoomItemCreateRequest,
	mediaType string,
) (roomItemFields, *roomItemRequestError) {
	var fields roomItemFields
	if mediaType == libraryMediaLive {
		return fields, badRoomItemRequest("invalid_media_type", "云存储内容只能作为视频点播、音频或歌词添加")
	}
	if req.StorageId == nil || strings.TrimSpace(*req.StorageId) == "" {
		return fields, badRoomItemRequest("invalid_storage", "缺少云存储连接")
	}
	sid, parseErr := uuid.Parse(strings.TrimSpace(*req.StorageId))
	if parseErr != nil {
		return fields, badRoomItemRequest("invalid_storage", "云存储连接不存在")
	}
	row, getErr := s.queries.GetCloudStorage(ctx, db.GetCloudStorageParams{ID: sid, UserID: userID})
	if errors.Is(getErr, pgx.ErrNoRows) {
		return fields, badRoomItemRequest("invalid_storage", "云存储连接不存在")
	}
	if getErr != nil {
		s.log.Error("get cloud storage for room item", "error", getErr)
		return fields, internalRoomItemError()
	}
	if row.Kind == storage.KindFnos && mediaType == libraryMediaLyric {
		return fields, badRoomItemRequest("invalid_media_type", "飞牛 fnOS 不支持歌词")
	}
	rawPath := ""
	if req.RemotePath != nil {
		rawPath = *req.RemotePath
	}
	normalized, normErr := storage.NormalizePath(rawPath)
	if normErr != nil || normalized == "" {
		return fields, badRoomItemRequest("invalid_storage_path", "云端文件路径不正确")
	}
	if row.Kind == storage.KindFnos {
		if mediaType != libraryMediaVOD && mediaType != libraryMediaAudio {
			return fields, badRoomItemRequest("invalid_media_type", "云端文件类型与媒体类型不匹配")
		}
		guid, pathMediaType, playable := storage.ParseFnosPlayablePath(normalized)
		if !playable || guid == "" {
			return fields, badRoomItemRequest("invalid_storage_path", "云端文件路径不正确")
		}
		if pathMediaType != mediaType {
			return fields, badRoomItemRequest("invalid_media_type", "云端文件类型与媒体类型不匹配")
		}
	} else if !storage.MediaTypeMatchesKind(row.Kind, mediaType, normalized) {
		return fields, badRoomItemRequest("invalid_media_type", "云端文件类型与媒体类型不匹配")
	}
	fields.storageID = &sid
	nameCopy := row.Name
	fields.storageName = &nameCopy
	kindCopy := row.Kind
	fields.storageKind = &kindCopy
	fields.storageKindValue = row.Kind
	pathCopy := normalized
	fields.remotePath = &pathCopy
	fields.mediaURL = cloudStreamURL(roomCode, itemID, storage.BaseName(normalized))
	return fields, nil
}

// normalizeRoomItemDurationCategory normalizes duration and derives the
// library category from the media type.
func normalizeRoomItemDurationCategory(req api.RoomItemCreateRequest, mediaType string) (float64, string, *roomItemRequestError) {
	duration := req.Duration
	if mediaType == libraryMediaLive || mediaType == libraryMediaLyric {
		duration = 0
	} else if duration < 0 || duration > maxLibraryDuration {
		return 0, "", badRoomItemRequest("invalid_duration", "时长参数不正确")
	}
	category := libraryCategoryWatch
	if mediaType == libraryMediaAudio || mediaType == libraryMediaLyric {
		category = libraryCategoryListen
	}
	return duration, category, nil
}

// resolveRoomItemMetadata validates the optional artist, album and cover
// fields and applies media-server audio covers.
func resolveRoomItemMetadata(
	req api.RoomItemCreateRequest,
	roomCode string,
	itemID uuid.UUID,
	storageKindValue, mediaType string,
) (artistPtr, albumPtr, coverPtr *string, reqErr *roomItemRequestError) {
	if req.Artist != nil {
		artist := strings.TrimSpace(*req.Artist)
		if utf8.RuneCountInString(artist) > 200 {
			return nil, nil, nil, badRoomItemRequest("invalid_artist", "歌手名不能超过 200 个字符")
		}
		if artist != "" {
			artistPtr = &artist
		}
	}
	if req.Album != nil {
		album := strings.TrimSpace(*req.Album)
		if utf8.RuneCountInString(album) > 200 {
			return nil, nil, nil, badRoomItemRequest("invalid_album", "专辑名不能超过 200 个字符")
		}
		if album != "" {
			albumPtr = &album
		}
	}
	if req.Cover != nil && storageKindValue != storage.KindFnos {
		cover := strings.TrimSpace(*req.Cover)
		if cover != "" {
			u, err := url.ParseRequestURI(cover)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || len(cover) > maxLibraryURLBytes {
				return nil, nil, nil, badRoomItemRequest("invalid_cover", "封面链接格式不正确")
			}
			coverPtr = &cover
		}
	}
	if storage.IsMediaServer(storageKindValue) && mediaType == libraryMediaAudio {
		coverURL := cloudCoverURL(roomCode, itemID)
		coverPtr = &coverURL
	}
	return artistPtr, albumPtr, coverPtr, nil
}
