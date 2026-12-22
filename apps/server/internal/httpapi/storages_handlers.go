package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/storage"
)

const (
	cloudStorageTestTimeout = 15 * time.Second
	cloudStorageScanTimeout = 60 * time.Second
	cloudStorageMaxEntries  = 2000
	cloudStorageMaxScanDirs = 500
	cloudStorageScanLimit   = 200
)

type cloudStorageCredential struct {
	AccessKey string `json:"accessKey,omitempty"`
	SecretKey string `json:"secretKey,omitempty"`
	Region    string `json:"region,omitempty"`
	Token     string `json:"token,omitempty"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
}

func toStorageCredentials(c cloudStorageCredential) storage.Credentials {
	return storage.Credentials{
		AccessKey: c.AccessKey,
		SecretKey: c.SecretKey,
		Region:    c.Region,
		Token:     c.Token,
		Username:  c.Username,
		Password:  c.Password,
	}
}

func (s *Server) decodeCloudStorageCredential(sealed string) (cloudStorageCredential, error) {
	var cred cloudStorageCredential
	raw, err := s.bindingBox.Open(sealed)
	if err != nil {
		return cred, err
	}
	if err := json.Unmarshal(raw, &cred); err != nil {
		return cred, err
	}
	return cred, nil
}

func storageConfigFromRow(row db.CloudStorage) (storage.Config, error) {
	return storage.Config{
		Kind:          row.Kind,
		Endpoint:      row.Endpoint,
		Bucket:        row.Bucket,
		RootPath:      row.RootPath,
		PublicBaseURL: row.PublicBaseUrl,
	}, nil
}

func (s *Server) cloudStorageConfig(row db.CloudStorage) (storage.Config, error) {
	cred, err := s.decodeCloudStorageCredential(row.Credential)
	if err != nil {
		return storage.Config{}, err
	}
	cfg, err := storageConfigFromRow(row)
	if err != nil {
		return storage.Config{}, err
	}
	cfg.Credentials = toStorageCredentials(cred)
	return cfg, nil
}

func cloudStorageRowFromGet(row db.GetCloudStorageRow) db.CloudStorage {
	return db.CloudStorage{
		ID:            row.ID,
		UserID:        row.UserID,
		Name:          row.Name,
		Kind:          row.Kind,
		Endpoint:      row.Endpoint,
		Bucket:        row.Bucket,
		RootPath:      row.RootPath,
		PublicBaseUrl: row.PublicBaseUrl,
		Credential:    row.Credential,
		Status:        row.Status,
		StatusMessage: row.StatusMessage,
		LastCheckedAt: row.LastCheckedAt,
		CreatedAt:     row.CreatedAt,
		UpdatedAt:     row.UpdatedAt,
	}
}

func (s *Server) toAPICloudStorage(row db.CloudStorage, refCount int64) api.CloudStorage {
	var lastChecked *time.Time
	if row.LastCheckedAt.Valid {
		t := row.LastCheckedAt.Time.UTC()
		lastChecked = &t
	}
	status := api.CloudStorageStatusUntested
	switch row.Status {
	case "valid":
		status = api.CloudStorageStatusValid
	case "invalid":
		status = api.CloudStorageStatusInvalid
	}
	return api.CloudStorage{
		Id:             row.ID.String(),
		Name:           row.Name,
		Type:           api.CloudStorageType(row.Kind),
		Endpoint:       row.Endpoint,
		Bucket:         row.Bucket,
		RootPath:       row.RootPath,
		PublicBaseUrl:  row.PublicBaseUrl,
		Status:         status,
		StatusMessage:  row.StatusMessage,
		ReferenceCount: int(refCount),
		LastCheckedAt:  lastChecked,
		CreatedAt:      row.CreatedAt.UTC(),
		UpdatedAt:      row.UpdatedAt.UTC(),
	}
}

func validateEndpointURL(raw, label string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxLibraryURLBytes {
		return "", fmt.Errorf("%s格式不正确", label)
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return "", fmt.Errorf("%s需为 http/https 地址", label)
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("%s不能包含查询参数或片段", label)
	}
	return trimmed, nil
}

func appendCredValue(req *string) string {
	if req == nil {
		return ""
	}
	return strings.TrimSpace(*req)
}

func (s *Server) validateCloudStorageRequest(
	req api.CloudStorageCreateRequest,
	existing *cloudStorageCredential,
) (db.UpdateCloudStorageParams, error) {
	var out db.UpdateCloudStorageParams
	name := strings.TrimSpace(req.Name)
	if strings.ContainsAny(name, "\r\n\t") || utf8.RuneCountInString(name) < 1 || utf8.RuneCountInString(name) > 80 {
		return out, errors.New("连接名称需为 1–80 个字符")
	}
	kind := strings.TrimSpace(string(req.Type))
	if !storage.ValidKind(kind) {
		return out, errors.New("不支持的存储类型")
	}
	endpoint, err := validateEndpointURL(req.Endpoint, "服务地址")
	if err != nil {
		return out, err
	}
	endpoint = strings.TrimRight(endpoint, "/")
	bucket := ""
	if req.Bucket != nil {
		bucket = strings.TrimSpace(*req.Bucket)
	}
	if kind == storage.KindMinIO {
		if bucket == "" || len(bucket) > 255 {
			return out, errors.New("请填写正确的 Bucket 名称")
		}
		u, _ := url.Parse(endpoint)
		if strings.Trim(u.Path, "/") != "" {
			return out, errors.New("MinIO Endpoint 只需填写协议、主机和端口")
		}
	} else {
		bucket = ""
	}
	rootRaw := ""
	if req.RootPath != nil {
		rootRaw = *req.RootPath
	}
	rootPath, err := storage.NormalizePath(rootRaw)
	if err != nil {
		return out, errors.New("根目录路径不正确")
	}
	publicBase := ""
	if req.PublicBaseUrl != nil {
		publicBase = strings.TrimSpace(*req.PublicBaseUrl)
	}
	if publicBase != "" {
		if kind == storage.KindMinIO {
			publicBase = ""
		} else {
			publicBase, err = validateEndpointURL(publicBase, "公开访问地址")
			if err != nil {
				return out, err
			}
			publicBase = strings.TrimRight(publicBase, "/")
		}
	}

	cred := cloudStorageCredential{}
	if existing != nil {
		cred = *existing
	}
	// Empty credential fields on update keep the previously stored value.
	if v := appendCredValue(req.AccessKey); v != "" {
		cred.AccessKey = v
	}
	if v := appendCredValue(req.SecretKey); v != "" {
		cred.SecretKey = v
	}
	if req.Region != nil {
		cred.Region = strings.TrimSpace(*req.Region)
	}
	if v := appendCredValue(req.Token); v != "" {
		cred.Token = v
	}
	if v := appendCredValue(req.Username); v != "" {
		cred.Username = v
	}
	if req.Password != nil && *req.Password != "" {
		cred.Password = *req.Password
	}
	switch kind {
	case storage.KindMinIO:
		if cred.AccessKey == "" || cred.SecretKey == "" {
			return out, errors.New("请填写 MinIO Access Key 和 Secret Key")
		}
		cred.Token, cred.Username, cred.Password = "", "", ""
	case storage.KindWebDAV:
		cred.AccessKey, cred.SecretKey, cred.Region, cred.Token = "", "", "", ""
	case storage.KindOpenList:
		cred.AccessKey, cred.SecretKey, cred.Region = "", "", ""
		if cred.Token == "" && (cred.Username == "" || cred.Password == "") {
			return out, errors.New("OpenList 需要填写 API Token，或同时填写用户名和密码")
		}
	}
	rawCred, err := json.Marshal(cred)
	if err != nil {
		return out, errors.New("凭据格式不正确")
	}
	sealed, err := s.bindingBox.Seal(rawCred)
	if err != nil {
		return out, errors.New("保存凭据失败")
	}
	out.Name = name
	out.Kind = kind
	out.Endpoint = endpoint
	out.Bucket = bucket
	out.RootPath = rootPath
	out.PublicBaseUrl = publicBase
	out.Credential = sealed
	return out, nil
}

func (s *Server) storageErrorMessage(err error) string {
	switch {
	case errors.Is(err, storage.ErrInvalidConfig):
		return "存储配置不正确，请检查地址、路径或凭据"
	case errors.Is(err, storage.ErrNotFound):
		return "无法访问存储目录：路径或 Bucket 不存在"
	case errors.Is(err, storage.ErrPermission):
		return "认证失败或没有访问权限"
	case errors.Is(err, context.DeadlineExceeded):
		return "连接存储服务超时"
	default:
		return "连接存储服务失败，请检查地址和网络"
	}
}

// testAndPersistCloudStorage tests a connection with a bounded timeout and
// saves its status. It returns the updated row.
func (s *Server) testAndPersistCloudStorage(parent context.Context, row db.CloudStorage) db.CloudStorage {
	ctx, cancel := context.WithTimeout(parent, cloudStorageTestTimeout)
	defer cancel()
	status := "invalid"
	message := ""
	cfg, err := s.cloudStorageConfig(row)
	if err == nil {
		err = s.storages.Test(ctx, cfg)
	}
	if err == nil {
		status = "valid"
		message = "连接成功"
	} else {
		message = s.storageErrorMessage(err)
		s.log.Warn("cloud storage test failed", "storageId", row.ID, "kind", row.Kind, "error", err)
	}
	now := pgtype.Timestamptz{Time: time.Now(), Valid: true}
	updated, updateErr := s.queries.UpdateCloudStorageStatus(ctx, db.UpdateCloudStorageStatusParams{
		ID:            row.ID,
		UserID:        row.UserID,
		Status:        status,
		StatusMessage: message,
		LastCheckedAt: now,
	})
	if updateErr != nil {
		s.log.Error("update cloud storage status", "error", updateErr)
		row.Status = status
		row.StatusMessage = message
		row.LastCheckedAt = now
		return row
	}
	return updated
}

func (s *Server) handleListCloudStorages(c *gin.Context) {
	user, _ := currentUser(c)
	rows, err := s.queries.ListCloudStorages(c.Request.Context(), user.ID)
	if err != nil {
		s.log.Error("list cloud storages", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	items := make([]api.CloudStorage, 0, len(rows))
	for _, row := range rows {
		base := db.CloudStorage{
			ID: row.ID, UserID: row.UserID, Name: row.Name, Kind: row.Kind,
			Endpoint: row.Endpoint, Bucket: row.Bucket, RootPath: row.RootPath,
			PublicBaseUrl: row.PublicBaseUrl, Credential: row.Credential,
			Status: row.Status, StatusMessage: row.StatusMessage,
			LastCheckedAt: row.LastCheckedAt, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		}
		items = append(items, s.toAPICloudStorage(base, row.ReferenceCount))
	}
	c.JSON(http.StatusOK, api.CloudStorageListResponse{Items: items})
}

func (s *Server) handleCreateCloudStorage(c *gin.Context) {
	user, _ := currentUser(c)
	var req api.CloudStorageCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	params, err := s.validateCloudStorageRequest(req, nil)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_storage", err.Error())
		return
	}
	id := uuid.New()
	params.ID = id
	params.UserID = user.ID
	row, err := s.queries.CreateCloudStorage(c.Request.Context(), db.CreateCloudStorageParams{
		ID:            params.ID,
		UserID:        params.UserID,
		Name:          params.Name,
		Kind:          params.Kind,
		Endpoint:      params.Endpoint,
		Bucket:        params.Bucket,
		RootPath:      params.RootPath,
		PublicBaseUrl: params.PublicBaseUrl,
		Credential:    params.Credential,
	})
	if err != nil {
		s.log.Error("create cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	updated := s.testAndPersistCloudStorage(c.Request.Context(), row)
	c.JSON(http.StatusCreated, s.toAPICloudStorage(updated, 0))
}

func (s *Server) handleUpdateCloudStorage(c *gin.Context) {
	user, _ := currentUser(c)
	storageID, err := uuid.Parse(c.Param("storageId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	existing, err := s.queries.GetCloudStorage(c.Request.Context(), db.GetCloudStorageParams{ID: storageID, UserID: user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	if err != nil {
		s.log.Error("get cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	var req api.CloudStorageCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_request", "请求格式不正确")
		return
	}
	existingCred, err := s.decodeCloudStorageCredential(existing.Credential)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "internal_error", "云存储凭据损坏，请重新创建连接")
		return
	}
	params, err := s.validateCloudStorageRequest(req, &existingCred)
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_storage", err.Error())
		return
	}
	params.ID = storageID
	params.UserID = user.ID
	row, err := s.queries.UpdateCloudStorage(c.Request.Context(), db.UpdateCloudStorageParams{
		Name:          params.Name,
		Kind:          params.Kind,
		Endpoint:      params.Endpoint,
		Bucket:        params.Bucket,
		RootPath:      params.RootPath,
		PublicBaseUrl: params.PublicBaseUrl,
		Credential:    params.Credential,
		ID:            storageID,
		UserID:        user.ID,
	})
	if err != nil {
		s.log.Error("update cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	updated := s.testAndPersistCloudStorage(c.Request.Context(), row)
	c.JSON(http.StatusOK, s.toAPICloudStorage(updated, existing.ReferenceCount))
}

func (s *Server) handleDeleteCloudStorage(c *gin.Context) {
	user, _ := currentUser(c)
	storageID, err := uuid.Parse(c.Param("storageId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	deleted, err := s.queries.DeleteCloudStorage(c.Request.Context(), db.DeleteCloudStorageParams{ID: storageID, UserID: user.ID})
	if err != nil {
		s.log.Error("delete cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if deleted == 0 {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleTestCloudStorage(c *gin.Context) {
	user, _ := currentUser(c)
	storageID, err := uuid.Parse(c.Param("storageId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	row, err := s.queries.GetCloudStorage(c.Request.Context(), db.GetCloudStorageParams{ID: storageID, UserID: user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return
	}
	if err != nil {
		s.log.Error("get cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	updated := s.testAndPersistCloudStorage(c.Request.Context(), cloudStorageRowFromGet(row))
	c.JSON(http.StatusOK, s.toAPICloudStorage(updated, row.ReferenceCount))
}

func (s *Server) loadOwnedCloudStorage(c *gin.Context) (uuid.UUID, db.CloudStorage, bool) {
	user, _ := currentUser(c)
	storageID, err := uuid.Parse(c.Param("storageId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return uuid.Nil, db.CloudStorage{}, false
	}
	row, err := s.queries.GetCloudStorage(c.Request.Context(), db.GetCloudStorageParams{ID: storageID, UserID: user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "storage_not_found", "云存储连接不存在")
		return uuid.Nil, db.CloudStorage{}, false
	}
	if err != nil {
		s.log.Error("get cloud storage", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return uuid.Nil, db.CloudStorage{}, false
	}
	return storageID, cloudStorageRowFromGet(row), true
}

func writeCloudStorageError(c *gin.Context, s *Server, err error) {
	switch {
	case errors.Is(err, storage.ErrInvalidConfig):
		abortError(c, http.StatusBadRequest, "invalid_storage_path", "路径或存储配置不正确")
	case errors.Is(err, storage.ErrNotFound):
		abortError(c, http.StatusNotFound, "cloud_path_not_found", "云端路径不存在")
	case errors.Is(err, storage.ErrPermission):
		abortError(c, http.StatusBadGateway, "cloud_storage_auth", "云存储认证失败或没有访问权限")
	default:
		s.log.Warn("cloud storage operation failed", "error", err)
		abortError(c, http.StatusBadGateway, "cloud_storage_upstream", "云存储访问失败，请稍后重试")
	}
}

func cloudEntryToAPI(entry storage.Entry, withMediaType bool) api.CloudStorageEntry {
	var modified *time.Time
	if !entry.ModifiedAt.IsZero() {
		t := entry.ModifiedAt.UTC()
		modified = &t
	}
	out := api.CloudStorageEntry{
		Name:       entry.Name,
		Path:       entry.Path,
		IsDir:      entry.IsDir,
		Size:       entry.Size,
		ModifiedAt: modified,
	}
	if withMediaType && !entry.IsDir {
		if mt := storage.MediaTypeForPath(entry.Name); mt != "" {
			out.MediaType = &mt
		}
	}
	return out
}

func sortCloudEntries(entries []storage.Entry) {
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
}

func (s *Server) handleListCloudStorageEntries(c *gin.Context) {
	_, row, ok := s.loadOwnedCloudStorage(c)
	if !ok {
		return
	}
	dir, err := storage.NormalizePath(c.Query("path"))
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_path", "目录路径不正确")
		return
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageTestTimeout)
	defer cancel()
	entries, err := s.storages.List(ctx, cfg, dir)
	if err != nil {
		writeCloudStorageError(c, s, err)
		return
	}
	sortCloudEntries(entries)
	if len(entries) > cloudStorageMaxEntries {
		entries = entries[:cloudStorageMaxEntries]
	}
	items := make([]api.CloudStorageEntry, 0, len(entries))
	for _, entry := range entries {
		items = append(items, cloudEntryToAPI(entry, true))
	}
	c.JSON(http.StatusOK, api.CloudStorageEntryListResponse{Path: dir, Items: items})
}

func (s *Server) handleScanCloudStorageMedia(c *gin.Context) {
	_, row, ok := s.loadOwnedCloudStorage(c)
	if !ok {
		return
	}
	startPath, err := storage.NormalizePath(c.Query("path"))
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_path", "目录路径不正确")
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
	limit := cloudStorageScanLimit
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		if n, convErr := strconvAtoiPositive(rawLimit); convErr == nil {
			if n > cloudStorageScanLimit {
				n = cloudStorageScanLimit
			}
			limit = n
		}
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageScanTimeout)
	defer cancel()
	items := make([]api.CloudStorageEntry, 0, minInt(limit, 32))
	queue := []string{startPath}
	truncated := false
	visited := 0
	for len(queue) > 0 && len(items) < limit {
		dir := queue[0]
		queue = queue[1:]
		if visited >= cloudStorageMaxScanDirs {
			truncated = true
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
			mt := storage.MediaTypeForPath(entry.Name)
			accept := false
			if category == libraryCategoryWatch {
				accept = mt == libraryMediaVOD
			} else {
				accept = mt == libraryMediaAudio || mt == libraryMediaLyric
			}
			if !accept {
				continue
			}
			apiEntry := cloudEntryToAPI(entry, true)
			items = append(items, apiEntry)
			if len(items) >= limit {
				truncated = true
				break
			}
		}
	}
	if len(items) < limit && len(queue) > 0 {
		truncated = true
	}
	c.JSON(http.StatusOK, api.CloudStorageScanResponse{
		Path:      startPath,
		Category:  api.CloudStorageScanResponseCategory(category),
		Items:     items,
		Truncated: truncated,
	})
}

func strconvAtoiPositive(raw string) (int, error) {
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return 0, errors.New("invalid number")
	}
	return n, nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// handleCloudFileStream streams a cloud-backed room file. By default bytes
// flow through the server with Range support; when direct playback is enabled
// and the provider can build a public/presigned URL, it redirects there.
func (s *Server) handleCloudFileStream(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return
	}
	fileID, err := uuid.Parse(c.Param("fileId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	ctx := c.Request.Context()
	file, err := s.queries.GetRoomFile(ctx, db.GetRoomFileParams{ID: fileID, RoomID: r.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	if err != nil {
		s.log.Error("get cloud room file", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if file.Kind != libraryKindItem || file.Source != librarySourceStorage || file.RemotePath == nil || *file.RemotePath == "" {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	if file.StorageID == nil {
		abortError(c, http.StatusGone, "cloud_storage_gone", "云存储连接已失效，请重新添加该文件")
		return
	}
	storageID := *file.StorageID
	row, err := s.queries.GetCloudStorageByID(ctx, storageID)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusGone, "cloud_storage_gone", "云存储连接已失效，请重新添加该文件")
		return
	}
	if err != nil {
		s.log.Error("get cloud storage for stream", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusBadGateway, "cloud_storage_unavailable", "云存储凭据无法读取，请重新配置连接")
		return
	}
	remotePath := *file.RemotePath
	if file.Direct {
		if directURL, ok := s.storages.DirectURL(ctx, cfg, remotePath); ok {
			c.Redirect(http.StatusFound, directURL)
			return
		}
		// Direct playback is unavailable (e.g. WebDAV/OpenList without a
		// public prefix); fall back to server streaming.
	}
	rangeHeader := c.GetHeader("Range")
	if c.Request.Method == http.MethodHead && rangeHeader == "" {
		// Probe only the first byte for HEAD so checking availability does not
		// start a full-object download.
		rangeHeader = "bytes=0-0"
	}
	stream, err := s.storages.Open(ctx, cfg, remotePath, rangeHeader)
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrNotFound):
			abortError(c, http.StatusNotFound, "cloud_file_not_found", "云端文件不存在或已移动")
		case errors.Is(err, storage.ErrPermission):
			abortError(c, http.StatusBadGateway, "cloud_storage_auth", "云存储认证失败或没有访问权限")
		case errors.Is(err, storage.ErrInvalidConfig):
			abortError(c, http.StatusBadGateway, "cloud_storage_config", "云存储连接配置不正确")
		default:
			s.log.Warn("open cloud room file", "storageId", storageID, "error", err)
			abortError(c, http.StatusBadGateway, "cloud_storage_upstream", "云存储访问失败，请稍后重试")
		}
		return
	}
	defer stream.Body.Close()
	if stream.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		if stream.ContentRange != "" {
			c.Header("Content-Range", stream.ContentRange)
		}
		c.Status(stream.StatusCode)
		return
	}
	contentType := strings.TrimSpace(stream.ContentType)
	if contentType == "" || strings.Contains(strings.ToLower(contentType), "text/html") {
		if guess := mime.TypeByExtension(strings.ToLower(path.Ext(remotePath))); guess != "" {
			contentType = guess
		} else {
			contentType = "application/octet-stream"
		}
	}
	c.Header("Content-Type", contentType)
	if stream.ContentRange != "" {
		c.Header("Content-Range", stream.ContentRange)
	}
	acceptRanges := stream.AcceptRanges
	if acceptRanges == "" {
		acceptRanges = "bytes"
	}
	c.Header("Accept-Ranges", acceptRanges)
	if !stream.LastModified.IsZero() {
		c.Header("Last-Modified", stream.LastModified.UTC().Format(http.TimeFormat))
	}
	if stream.ETag != "" {
		c.Header("ETag", stream.ETag)
	}
	if stream.Size >= 0 {
		c.Header("Content-Length", fmt.Sprintf("%d", stream.Size))
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Status(stream.StatusCode)
	if c.Request.Method == http.MethodHead {
		return
	}
	flusher, _ := c.Writer.(http.Flusher)
	buf := make([]byte, 32*1024)
	for {
		n, readErr := stream.Body.Read(buf)
		if n > 0 {
			if _, writeErr := c.Writer.Write(buf[:n]); writeErr != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if readErr != nil {
			return
		}
	}
}
