// Package storage talks to user-configured remote storage backends
// (MinIO/S3-compatible, WebDAV, OpenList and Emby/Jellyfin) for read-only
// browsing and streaming. Credentials never leave the server.
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

const (
	KindMinIO    = "minio"
	KindWebDAV   = "webdav"
	KindOpenList = "openlist"
	KindEmby     = "emby"
	KindJellyfin = "jellyfin"
	KindFnos     = "fnos"
	KindFnOS     = KindFnos
)

var (
	ErrInvalidConfig = errors.New("invalid storage config")
	ErrInvalidPath   = errors.New("invalid storage path")
	ErrNotFound      = errors.New("storage object not found")
	ErrPermission    = errors.New("storage permission denied")
	ErrUpstream      = errors.New("storage upstream request failed")
	ErrNetwork       = errors.New("storage network error")
)

// Credentials is the decrypted secret payload of a storage connection.
type Credentials struct {
	AccessKey string `json:"accessKey,omitempty"`
	SecretKey string `json:"secretKey,omitempty"`
	Region    string `json:"region,omitempty"`
	Token     string `json:"token,omitempty"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
}

// Config is a resolved storage connection ready for provider calls.
type Config struct {
	Kind          string
	Endpoint      string
	Bucket        string
	RootPath      string
	PublicBaseURL string
	Credentials   Credentials
}

// Entry is one directory child, addressed relative to the connection root.
type Entry struct {
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	IsDir      bool      `json:"isDir"`
	Size       int64     `json:"size"`
	ModifiedAt time.Time `json:"modifiedAt"`

	// Optional media-server metadata (Emby/Jellyfin).
	MediaType    string  `json:"mediaType,omitempty"`
	ItemType     string  `json:"itemType,omitempty"`
	HasThumbnail bool    `json:"hasThumbnail,omitempty"`
	DisplayPath  string  `json:"displayPath,omitempty"`
	Artist       string  `json:"artist,omitempty"`
	Album        string  `json:"album,omitempty"`
	Duration     float64 `json:"duration,omitempty"`
	Container    string  `json:"container,omitempty"`
}

// Breadcrumb is one human-readable segment of a storage navigation path.
type Breadcrumb struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// Stream is an opened upstream object response.
type Stream struct {
	StatusCode   int
	Body         io.ReadCloser
	ContentType  string
	ContentRange string
	AcceptRanges string
	LastModified time.Time
	ETag         string
	Size         int64 // total object size when known; -1 otherwise
	Name         string
}

// ValidKind reports whether kind is supported.
func ValidKind(kind string) bool {
	return kind == KindMinIO || kind == KindWebDAV || kind == KindOpenList ||
		kind == KindEmby || kind == KindJellyfin || kind == KindFnos
}

// IsMediaServer reports whether kind is an Emby, Jellyfin or fnOS media server.
func IsMediaServer(kind string) bool {
	return kind == KindEmby || kind == KindJellyfin || kind == KindFnos
}

// IsFnos reports whether kind is the fnOS (飞牛影视/飞牛音乐) storage kind.
func IsFnos(kind string) bool {
	return kind == KindFnos
}

// EntryMediaType returns the playable media type for an entry, preferring
// explicit media-server metadata over filename-extension detection.
func EntryMediaType(entry Entry) string {
	if entry.MediaType != "" {
		return entry.MediaType
	}
	if entry.IsDir {
		return ""
	}
	return MediaTypeForPath(entry.Name)
}

// NormalizePath cleans a path relative to a storage connection root.
// It rejects traversal above the root and NUL bytes.
func NormalizePath(raw string) (string, error) {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if strings.ContainsRune(raw, 0) {
		return "", ErrInvalidConfig
	}
	if raw == "" || raw == "/" {
		return "", nil
	}
	for _, part := range strings.Split(raw, "/") {
		if part == ".." {
			return "", ErrInvalidConfig
		}
	}
	cleaned := path.Clean("/" + raw)
	cleaned = strings.TrimPrefix(cleaned, "/")
	if len(cleaned) > 2048 {
		return "", ErrInvalidConfig
	}
	return cleaned, nil
}

// JoinPath joins a normalized relative path under a normalized root path.
func JoinPath(root, rel string) string {
	root = strings.Trim(root, "/")
	rel = strings.Trim(rel, "/")
	switch {
	case root == "":
		return rel
	case rel == "":
		return root
	default:
		return root + "/" + rel
	}
}

// BaseName returns the final path segment.
func BaseName(rel string) string {
	rel = strings.Trim(rel, "/")
	if rel == "" {
		return ""
	}
	return path.Base(rel)
}

// ParentPath returns the normalized parent directory path.
func ParentPath(rel string) string {
	rel = strings.Trim(rel, "/")
	if rel == "" {
		return ""
	}
	parent := path.Dir(rel)
	if parent == "." || parent == "/" {
		return ""
	}
	return strings.TrimPrefix(parent, "/")
}

// ChildPath returns a direct child's relative path.
func ChildPath(dir, name string) string {
	return JoinPath(dir, name)
}

// MediaTypeForPath maps a remote filename to the room-file media type used by
// the picker, or "" when the file is not playable media/lyrics.
func MediaTypeForPath(name string) string {
	ext := strings.ToLower(path.Ext(strings.TrimSpace(name)))
	switch ext {
	case ".mp3", ".flac", ".wav", ".m4a", ".ogg", ".aac", ".opus":
		return "audio"
	case ".lrc":
		return "lyric"
	case ".mp4", ".webm", ".mkv", ".mov", ".m4v", ".flv":
		return "vod"
	default:
		return ""
	}
}

// MediaTypeForCategory reports whether a path is allowed as the given
// room-file media type.
func MediaTypeMatches(mediaType, name string) bool {
	detected := MediaTypeForPath(name)
	switch mediaType {
	case "audio":
		return detected == "audio"
	case "lyric":
		return detected == "lyric"
	case "vod":
		return detected == "vod"
	default:
		return false
	}
}

// MediaTypeMatchesKind validates a remote path against a room-file media type
// for the given storage kind. Media-server paths encode the media type.
func MediaTypeMatchesKind(kind, mediaType, rel string) bool {
	if kind == KindFnos {
		_, pathType, ok := ParseFnosPlayablePath(rel)
		return ok && pathType == mediaType
	}
	if IsMediaServer(kind) {
		_, pathType, _, ok := ParseMediaServerPath(rel)
		return ok && pathType == mediaType
	}
	return MediaTypeMatches(mediaType, rel)
}

func serveURLPath(base, rel string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%w: endpoint 需为 http/https 地址", ErrInvalidConfig)
	}
	escaped := strings.TrimRight(u.EscapedPath(), "/")
	for _, seg := range strings.Split(strings.Trim(rel, "/"), "/") {
		if seg == "" {
			continue
		}
		escaped += "/" + url.PathEscape(seg)
	}
	if escaped == "" {
		escaped = "/"
	}
	decoded, err := url.PathUnescape(escaped)
	if err != nil {
		decoded = escaped
	}
	u.Path = decoded
	u.RawPath = escaped
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

// Test validates a connection. fnOS connections are probed on both the video
// and music subsystems; other kinds list their root directory.
func (s *Service) Test(ctx context.Context, cfg Config) error {
	if cfg.Kind == KindFnos {
		return s.testFnos(ctx, cfg)
	}
	_, err := s.List(ctx, cfg, "")
	return err
}

// List lists entries directly inside dir (relative to the connection root).
func (s *Service) List(ctx context.Context, cfg Config, dir string) ([]Entry, error) {
	if cfg.Kind == KindFnos {
		return s.ListCategory(ctx, cfg, dir, "watch")
	}
	if _, err := NormalizePath(dir); err != nil {
		return nil, err
	}
	switch cfg.Kind {
	case KindMinIO:
		return s.listMinIO(ctx, cfg, dir)
	case KindWebDAV:
		return s.listWebDAV(ctx, cfg, dir)
	case KindOpenList:
		return s.listOpenList(ctx, cfg, dir)
	case KindEmby, KindJellyfin:
		return s.listMediaServer(ctx, cfg, dir)
	default:
		return nil, fmt.Errorf("%w: 不支持的存储类型", ErrInvalidConfig)
	}
}

// Open downloads an object starting at the given HTTP Range header (optional).
func (s *Service) Open(ctx context.Context, cfg Config, relPath, rangeHeader string) (*Stream, error) {
	if cfg.Kind == KindFnos {
		return s.openFnos(ctx, cfg, relPath, rangeHeader)
	}
	if _, err := NormalizePath(relPath); err != nil {
		return nil, err
	}
	switch cfg.Kind {
	case KindMinIO:
		return s.openMinIO(ctx, cfg, relPath, rangeHeader)
	case KindWebDAV:
		return s.openWebDAV(ctx, cfg, relPath, rangeHeader)
	case KindOpenList:
		return s.openOpenList(ctx, cfg, relPath, rangeHeader)
	case KindEmby, KindJellyfin:
		return s.openMediaServer(ctx, cfg, relPath, rangeHeader)
	default:
		return nil, fmt.Errorf("%w: 不支持的存储类型", ErrInvalidConfig)
	}
}

// DirectURL returns a browser-accessible direct URL when the backend supports
// it: a short-lived presigned URL for MinIO/S3-compatible storage, the
// configured public prefix for WebDAV/OpenList, or an authenticated fnOS video
// media range URL. ok is false when unavailable.
func (s *Service) DirectURL(ctx context.Context, cfg Config, relPath string) (string, bool) {
	switch cfg.Kind {
	case KindMinIO:
		u, err := s.presignMinIO(ctx, cfg, relPath)
		if err != nil || u == "" {
			return "", false
		}
		return u, true
	case KindWebDAV, KindOpenList:
		base := strings.TrimSpace(cfg.PublicBaseURL)
		if base == "" {
			return "", false
		}
		full := JoinPath(cfg.RootPath, relPath)
		u, err := serveURLPath(base, full)
		if err != nil {
			return "", false
		}
		return u, true
	case KindFnos:
		return s.fnosDirectURL(ctx, cfg, relPath)
	default:
		return "", false
	}
}

func classifyHTTPStatus(status int) error {
	switch status {
	case http.StatusNotFound, http.StatusGone:
		return ErrNotFound
	case http.StatusUnauthorized, http.StatusForbidden:
		return ErrPermission
	case http.StatusRequestedRangeNotSatisfiable:
		return nil
	default:
		if status >= 400 {
			return fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		return nil
	}
}

func streamFromResponse(res *http.Response) *Stream {
	size := res.ContentLength
	return &Stream{
		StatusCode:   res.StatusCode,
		Body:         res.Body,
		ContentType:  res.Header.Get("Content-Type"),
		ContentRange: res.Header.Get("Content-Range"),
		AcceptRanges: res.Header.Get("Accept-Ranges"),
		LastModified: parseHTTPTime(res.Header.Get("Last-Modified")),
		ETag:         strings.TrimSpace(res.Header.Get("ETag")),
		Size:         size,
	}
}

func parseHTTPTime(raw string) time.Time {
	if raw == "" {
		return time.Time{}
	}
	if t, err := http.ParseTime(raw); err == nil {
		return t
	}
	return time.Time{}
}

// ReadErrorBody drains a small upstream error body for diagnostics without
// leaking credentials.
func ReadErrorBody(r io.Reader) string {
	if r == nil {
		return ""
	}
	b, _ := io.ReadAll(io.LimitReader(r, 512))
	return strings.TrimSpace(string(b))
}
