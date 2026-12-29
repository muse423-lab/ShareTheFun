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

func normalizeFnosEndpoint(raw string) (string, error) {
	endpoint, err := validateEndpointURL(raw, "服务地址")
	if err != nil {
		return "", err
	}
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", errors.New("服务地址格式不正确")
	}
	p := strings.TrimRight(u.Path, "/")
	lower := strings.ToLower(p)
	if strings.HasSuffix(lower, "/v") {
		p = p[:len(p)-len("/v")]
	} else if strings.HasSuffix(lower, "/music") {
		p = p[:len(p)-len("/music")]
	}
	p = strings.TrimRight(p, "/")
	u.Path = p
	u.RawPath = ""
	u.RawQuery = ""
	u.Fragment = ""
	out := u.String()
	if len(out) > maxLibraryURLBytes {
		return "", errors.New("服务地址格式不正确")
	}
	return out, nil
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
	var endpoint string
	var err error
	if kind == storage.KindFnos {
		endpoint, err = normalizeFnosEndpoint(req.Endpoint)
	} else {
		endpoint, err = validateEndpointURL(req.Endpoint, "服务地址")
		if err == nil {
			endpoint = strings.TrimRight(endpoint, "/")
		}
	}
	if err != nil {
		return out, err
	}
	bucket := ""
	if req.Bucket != nil {
		bucket = strings.TrimSpace(*req.Bucket)
	}
	isMediaServer := storage.IsMediaServer(kind)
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
	if req.RootPath != nil && !isMediaServer {
		rootRaw = *req.RootPath
	}
	rootPath, err := storage.NormalizePath(rootRaw)
	if err != nil {
		return out, errors.New("根目录路径不正确")
	}
	publicBase := ""
	if req.PublicBaseUrl != nil && !isMediaServer {
		publicBase = strings.TrimSpace(*req.PublicBaseUrl)
	}
	if publicBase != "" {
		if kind == storage.KindMinIO || isMediaServer {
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
	case storage.KindEmby, storage.KindJellyfin:
		cred.AccessKey, cred.SecretKey, cred.Region = "", "", ""
		if cred.Token == "" && (cred.Username == "" || cred.Password == "") {
			return out, errors.New("Emby/Jellyfin 需要填写 API Key，或同时填写用户名和密码")
		}
	case storage.KindFnos:
		cred.AccessKey, cred.SecretKey, cred.Region, cred.Token = "", "", "", ""
		if cred.Username == "" || cred.Password == "" {
			return out, errors.New("飞牛 fnOS 需要填写用户名和密码")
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
	var fnosErr *storage.FnosTestError
	if errors.As(err, &fnosErr) {
		return fnosErr.Message()
	}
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
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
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
	case errors.Is(err, storage.ErrInvalidPath):
		abortError(c, http.StatusBadRequest, "invalid_path", "目录路径不正确")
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
		mt := entry.MediaType
		if mt == "" {
			mt = storage.MediaTypeForPath(entry.Name)
		}
		if mt != "" {
			out.MediaType = &mt
		}
	}
	if entry.ItemType != "" {
		it := entry.ItemType
		out.ItemType = &it
		hasThumb := entry.HasThumbnail
		out.HasThumbnail = &hasThumb
	}
	if entry.DisplayPath != "" {
		v := entry.DisplayPath
		out.DisplayPath = &v
	}
	if entry.Artist != "" {
		v := entry.Artist
		out.Artist = &v
	}
	if entry.Album != "" {
		v := entry.Album
		out.Album = &v
	}
	if entry.Duration > 0 {
		v := entry.Duration
		out.Duration = &v
	}
	if entry.Container != "" {
		v := entry.Container
		out.Container = &v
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
	category := strings.TrimSpace(c.Query("category"))
	if category != "" && category != libraryCategoryWatch && category != libraryCategoryListen {
		abortError(c, http.StatusBadRequest, "invalid_category", "分类只能是 watch 或 listen")
		return
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageTestTimeout)
	defer cancel()
	var entries []storage.Entry
	if row.Kind == storage.KindFnos {
		listCategory := category
		if listCategory == "" {
			listCategory = libraryCategoryWatch
		}
		entries, err = s.storages.ListCategory(ctx, cfg, dir, listCategory)
	} else {
		entries, err = s.storages.List(ctx, cfg, dir)
	}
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
	resp := api.CloudStorageEntryListResponse{Path: dir, Items: items}
	if storage.IsMediaServer(row.Kind) && dir != "" {
		ctx2, cancel2 := context.WithTimeout(c.Request.Context(), cloudStorageTestTimeout)
		defer cancel2()
		if crumbs, crumbErr := s.storages.Breadcrumbs(ctx2, cfg, dir); crumbErr == nil {
			apiCrumbs := make([]api.CloudStorageBreadcrumb, 0, len(crumbs))
			for _, crumb := range crumbs {
				apiCrumbs = append(apiCrumbs, api.CloudStorageBreadcrumb{Name: crumb.Name, Path: crumb.Path})
			}
			resp.Breadcrumbs = &apiCrumbs
		}
	}
	c.JSON(http.StatusOK, resp)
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
	if row.Kind == storage.KindFnos && startPath == "" {
		abortError(c, http.StatusBadRequest, "invalid_path", "目录路径不正确")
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
	seenFnosItems := make(map[string]bool)
	for len(queue) > 0 && len(items) < limit {
		dir := queue[0]
		queue = queue[1:]
		if visited >= cloudStorageMaxScanDirs {
			truncated = true
			break
		}
		visited++
		var entries []storage.Entry
		var listErr error
		if row.Kind == storage.KindFnos {
			entries, listErr = s.storages.ListCategory(ctx, cfg, dir, category)
		} else {
			entries, listErr = s.storages.List(ctx, cfg, dir)
		}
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
			accept := false
			if category == libraryCategoryWatch {
				accept = mt == libraryMediaVOD
			} else {
				accept = mt == libraryMediaAudio || mt == libraryMediaLyric
			}
			if !accept {
				continue
			}
			if row.Kind == storage.KindFnos {
				if seenFnosItems[entry.Path] {
					continue
				}
				seenFnosItems[entry.Path] = true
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

func (s *Server) roomFileCloudStorage(c *gin.Context, file db.RoomFile) (db.CloudStorage, storage.Config, bool) {
	ctx := c.Request.Context()
	if file.Kind != libraryKindItem || file.Source != librarySourceStorage || file.RemotePath == nil || *file.RemotePath == "" {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return db.CloudStorage{}, storage.Config{}, false
	}
	if file.StorageID == nil {
		abortError(c, http.StatusGone, "cloud_storage_gone", "云存储连接已失效，请重新添加该文件")
		return db.CloudStorage{}, storage.Config{}, false
	}
	row, err := s.queries.GetCloudStorageByID(ctx, *file.StorageID)
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusGone, "cloud_storage_gone", "云存储连接已失效，请重新添加该文件")
		return db.CloudStorage{}, storage.Config{}, false
	}
	if err != nil {
		s.log.Error("get cloud storage for room file", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.CloudStorage{}, storage.Config{}, false
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusBadGateway, "cloud_storage_unavailable", "云存储凭据无法读取，请重新配置连接")
		return db.CloudStorage{}, storage.Config{}, false
	}
	return row, cfg, true
}

func (s *Server) loadRoomFileForMember(c *gin.Context) (db.Room, db.RoomFile, bool) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return db.Room{}, db.RoomFile{}, false
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return db.Room{}, db.RoomFile{}, false
	}
	fileID, err := uuid.Parse(c.Param("fileId"))
	if err != nil {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return db.Room{}, db.RoomFile{}, false
	}
	file, err := s.queries.GetRoomFile(c.Request.Context(), db.GetRoomFileParams{ID: fileID, RoomID: r.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return db.Room{}, db.RoomFile{}, false
	}
	if err != nil {
		s.log.Error("get room file", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return db.Room{}, db.RoomFile{}, false
	}
	return r, file, true
}

func writeCloudStreamError(c *gin.Context, s *Server, err error) {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		abortError(c, http.StatusNotFound, "cloud_file_not_found", "云端文件不存在或已移动")
	case errors.Is(err, storage.ErrPermission):
		abortError(c, http.StatusBadGateway, "cloud_storage_auth", "云存储认证失败或没有访问权限")
	case errors.Is(err, storage.ErrInvalidConfig):
		abortError(c, http.StatusBadRequest, "invalid_cloud_file", "云端文件路径或配置不正确")
	default:
		s.log.Warn("cloud room file stream failed", "error", err)
		abortError(c, http.StatusBadGateway, "cloud_storage_upstream", "云存储访问失败，请稍后重试")
	}
}

func writeUpstreamStream(c *gin.Context, stream *storage.Stream, fallbackName string) {
	if stream.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		contentRange := stream.ContentRange
		if contentRange == "" && stream.Size > 0 {
			contentRange = fmt.Sprintf("bytes */%d", stream.Size)
		}
		if contentRange != "" {
			c.Header("Content-Range", contentRange)
		}
		c.Header("Accept-Ranges", "bytes")
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Status(stream.StatusCode)
		return
	}
	contentType := strings.TrimSpace(stream.ContentType)
	lowerContentType := strings.ToLower(contentType)
	if contentType == "" || lowerContentType == "application/octet-stream" ||
		strings.Contains(lowerContentType, "text/html") || strings.Contains(lowerContentType, "application/xhtml") {
		guessName := fallbackName
		if stream.Name != "" {
			guessName = stream.Name
		}
		if guess := mime.TypeByExtension(strings.ToLower(path.Ext(guessName))); guess != "" {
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

func cloudHLSProxyURL(roomCode string, fileID uuid.UUID, upstream, token string) string {
	q := url.Values{}
	q.Set("url", upstream)
	if token != "" {
		q.Set("token", token)
	}
	return "/api/v1/rooms/" + roomCode + "/files/" + fileID.String() + "/hls?" + q.Encode()
}

func (s *Server) writeRewriteHLSPlaylist(c *gin.Context, roomCode string, fileID uuid.UUID, cfg storage.Config, pl *storage.MediaPlaylist) {
	token := requestToken(c)
	rewritten := storage.RewriteMediaPlaylist(pl.Body, pl.BaseURL, func(abs *url.URL) string {
		upstream, ok := storage.MediaTargetURL(cfg, abs.String())
		if !ok {
			return storage.CleanMediaTargetURL(abs)
		}
		return cloudHLSProxyURL(roomCode, fileID, upstream, token)
	})
	contentType := strings.TrimSpace(pl.ContentType)
	if contentType == "" {
		contentType = "application/vnd.apple.mpegurl"
	}
	c.Header("Content-Type", contentType)
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Length", fmt.Sprintf("%d", len(rewritten)))
	c.Status(http.StatusOK)
	if c.Request.Method != http.MethodHead {
		_, _ = c.Writer.Write(rewritten)
	}
}

// tryFnosDirectRedirect redirects fnOS direct-playback room files to the
// upstream authenticated media URL. Music paths/failures return false so the
// caller falls back to the server-side proxy stream.
func (s *Server) tryFnosDirectRedirect(c *gin.Context, row db.CloudStorage, cfg storage.Config, file db.RoomFile, remotePath string) bool {
	if row.Kind != storage.KindFnos || !file.Direct {
		return false
	}
	// Direct URLs embed the connection owner's upstream session token. Only the
	// owner of the referenced fnos connection (who is also a room member, checked
	// by the caller) may receive the 302; other members fall back to the proxy.
	user, ok := currentUser(c)
	if !ok || user.ID != row.UserID {
		return false
	}
	directURL, ok := s.storages.DirectURL(c.Request.Context(), cfg, remotePath)
	if !ok {
		return false
	}
	// Avoid http.Redirect's HTML body so the token only appears in Location.
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Location", directURL)
	c.Status(http.StatusFound)
	return true
}

func (s *Server) serveFnosStorageStream(c *gin.Context, cfg storage.Config, remotePath, rangeHeader string) {
	stream, err := s.storages.Open(c.Request.Context(), cfg, remotePath, rangeHeader)
	if err != nil {
		writeCloudStreamError(c, s, err)
		return
	}
	defer stream.Body.Close()
	fallback := remotePath
	if stream.Name != "" {
		fallback = stream.Name
	}
	writeUpstreamStream(c, stream, fallback)
}

// handleCloudFileStream streams a cloud-backed room file. By default bytes
// flow through the server with Range support; when direct playback is enabled
// and the provider can build a public/presigned URL, it redirects there.
// Emby/Jellyfin streams always stay proxied and can switch to media-server
// HLS/audio transcoding fallback when requested. fnOS video items may use
// direct playback when saved with direct=true; music always falls back to the
// server-side proxy.
func (s *Server) handleCloudFileStream(c *gin.Context) {
	r, file, ok := s.loadRoomFileForMember(c)
	if !ok {
		return
	}
	row, cfg, ok := s.roomFileCloudStorage(c, file)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	remotePath := *file.RemotePath
	rangeHeader := c.GetHeader("Range")
	if c.Request.Method == http.MethodHead && rangeHeader == "" {
		rangeHeader = "bytes=0-0"
	}
	if s.tryFnosDirectRedirect(c, row, cfg, file, remotePath) {
		return
	}
	if storage.IsMediaServer(row.Kind) {
		if row.Kind == storage.KindFnos {
			s.serveFnosStorageStream(c, cfg, remotePath, rangeHeader)
			return
		}
		_, mediaType, _, parsed := storage.ParseMediaServerPath(remotePath)
		if !parsed {
			abortError(c, http.StatusBadRequest, "invalid_cloud_file", "云端文件路径不正确")
			return
		}
		if mediaType == libraryMediaVOD && c.Query("hls") == "1" {
			timeoutCtx, cancel := context.WithTimeout(ctx, cloudStorageScanTimeout)
			defer cancel()
			pl, err := s.storages.OpenHLSMaster(timeoutCtx, cfg, remotePath)
			if err != nil {
				writeCloudStreamError(c, s, err)
				return
			}
			s.writeRewriteHLSPlaylist(c, r.Code, file.ID, cfg, pl)
			return
		}
		var stream *storage.Stream
		var err error
		if mediaType == libraryMediaAudio && c.Query("transcode") == "1" {
			stream, err = s.storages.OpenMediaAudioTranscode(ctx, cfg, remotePath, rangeHeader)
		} else {
			stream, err = s.storages.Open(ctx, cfg, remotePath, rangeHeader)
		}
		if err != nil {
			writeCloudStreamError(c, s, err)
			return
		}
		defer stream.Body.Close()
		writeUpstreamStream(c, stream, remotePath)
		return
	}
	if file.Direct {
		if directURL, ok := s.storages.DirectURL(ctx, cfg, remotePath); ok {
			c.Redirect(http.StatusFound, directURL)
			return
		}
		// Direct playback is unavailable (e.g. WebDAV/OpenList without a
		// public prefix); fall back to server streaming.
	}
	stream, err := s.storages.Open(ctx, cfg, remotePath, rangeHeader)
	if err != nil {
		writeCloudStreamError(c, s, err)
		return
	}
	defer stream.Body.Close()
	writeUpstreamStream(c, stream, remotePath)
}

func (s *Server) handleCloudFileHLS(c *gin.Context) {
	_, file, ok := s.loadRoomFileForMember(c)
	if !ok {
		return
	}
	row, cfg, ok := s.roomFileCloudStorage(c, file)
	if !ok {
		return
	}
	if !storage.IsMediaServer(row.Kind) {
		abortError(c, http.StatusNotFound, "file_not_found", "文件不存在")
		return
	}
	rawTarget := strings.TrimSpace(c.Query("url"))
	if rawTarget == "" {
		abortError(c, http.StatusBadRequest, "invalid_url", "缺少代理地址")
		return
	}
	timeoutCtx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageScanTimeout)
	defer cancel()
	asset, err := s.storages.OpenHLSAsset(timeoutCtx, cfg, rawTarget, c.GetHeader("Range"))
	if err != nil {
		if errors.Is(err, storage.ErrInvalidConfig) {
			abortError(c, http.StatusBadRequest, "invalid_url", "代理地址不正确")
			return
		}
		writeCloudStreamError(c, s, err)
		return
	}
	if asset.Playlist != nil {
		s.writeRewriteHLSPlaylist(c, fileRoomCode(c), file.ID, cfg, asset.Playlist)
		return
	}
	if asset.Stream == nil {
		abortError(c, http.StatusBadGateway, "cloud_storage_upstream", "媒体服务器响应为空")
		return
	}
	defer asset.Stream.Body.Close()
	writeUpstreamStream(c, asset.Stream, c.Query("url"))
}

// fileRoomCode reads the room code route param (used by HLS playlist rewrite).
func fileRoomCode(c *gin.Context) string {
	return c.Param("code")
}

func (s *Server) handleCloudFileCover(c *gin.Context) {
	_, file, ok := s.loadRoomFileForMember(c)
	if !ok {
		return
	}
	row, cfg, ok := s.roomFileCloudStorage(c, file)
	if !ok {
		return
	}
	if !storage.IsMediaServer(row.Kind) {
		abortError(c, http.StatusNotFound, "file_not_found", "封面不存在")
		return
	}
	timeoutCtx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageTestTimeout)
	defer cancel()
	img, contentType, err := s.storages.FetchImage(timeoutCtx, cfg, *file.RemotePath, 160)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			abortError(c, http.StatusNotFound, "cover_not_found", "封面不存在")
			return
		}
		writeCloudStreamError(c, s, err)
		return
	}
	c.Header("Cache-Control", "private, max-age=3600")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, contentType, img)
}

func (s *Server) handleCloudStorageImage(c *gin.Context) {
	_, row, ok := s.loadOwnedCloudStorage(c)
	if !ok {
		return
	}
	if !storage.IsMediaServer(row.Kind) {
		abortError(c, http.StatusNotFound, "image_not_found", "图像不存在")
		return
	}
	rel := strings.TrimSpace(c.Query("path"))
	if rel == "" {
		abortError(c, http.StatusBadRequest, "invalid_path", "缺少媒体路径")
		return
	}
	cfg, err := s.cloudStorageConfig(row)
	if err != nil {
		abortError(c, http.StatusInternalServerError, "storage_credential_error", "云存储凭据无法读取，请重新编辑连接")
		return
	}
	timeoutCtx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageTestTimeout)
	defer cancel()
	img, contentType, err := s.storages.FetchImage(timeoutCtx, cfg, rel, 160)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			abortError(c, http.StatusNotFound, "image_not_found", "封面不存在")
			return
		}
		if errors.Is(err, storage.ErrInvalidConfig) {
			abortError(c, http.StatusBadRequest, "invalid_path", "媒体路径不正确")
			return
		}
		writeCloudStorageError(c, s, err)
		return
	}
	c.Header("Cache-Control", "private, max-age=3600")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, contentType, img)
}

func (s *Server) handleCloudRoomFileLyric(c *gin.Context) {
	_, file, ok := s.loadRoomFileForMember(c)
	if !ok {
		return
	}
	row, cfg, ok := s.roomFileCloudStorage(c, file)
	if !ok {
		return
	}
	if row.Kind == storage.KindFnos || !storage.IsMediaServer(row.Kind) {
		c.JSON(http.StatusOK, map[string]string{"lyric": ""})
		return
	}
	timeoutCtx, cancel := context.WithTimeout(c.Request.Context(), cloudStorageScanTimeout)
	defer cancel()
	lyric, err := s.storages.FetchLyrics(timeoutCtx, cfg, *file.RemotePath)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			c.JSON(http.StatusOK, map[string]string{"lyric": ""})
			return
		}
		writeCloudStreamError(c, s, err)
		return
	}
	c.JSON(http.StatusOK, map[string]string{"lyric": lyric})
}
