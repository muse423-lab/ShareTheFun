package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
)

const (
	maxLibraryNameLen     = 80
	maxLibraryURLBytes    = 2048
	maxLibraryDuration    = 24 * 3600
	libraryKindFolder     = "folder"
	libraryKindItem       = "item"
	libraryMediaVOD       = "vod"
	libraryMediaLive      = "live"
	libraryMediaAudio     = "audio"
	libraryMediaLyric     = "lyric"
	libraryCategoryWatch  = "watch"
	libraryCategoryListen = "listen"
	relayURLPrefix        = "/api/v1/relay/"
)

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
	return api.RoomFile{
		Id:        f.ID.String(),
		RoomId:    f.RoomID.String(),
		ParentId:  parentID,
		Kind:      f.Kind,
		Name:      f.Name,
		Category:  f.Category,
		MediaType: mediaType,
		Url:       fileURL,
		Duration:  f.Duration,
		CreatedAt: f.CreatedAt.UTC(),
	}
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
	mediaURL, err := validateLibraryURL(req.Url)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_url", err.Error())
		return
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
	createdBy := user.ID
	item, err := s.queries.CreateRoomItem(c.Request.Context(), db.CreateRoomItemParams{
		RoomID:    r.ID,
		ParentID:  parentID,
		Name:      name,
		Category:  category,
		MediaType: &mediaType,
		Url:       &mediaURL,
		Duration:  duration,
		CreatedBy: &createdBy,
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
	deleted, err := s.queries.DeleteRoomFile(c.Request.Context(), db.DeleteRoomFileParams{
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
	c.Status(http.StatusNoContent)
}
