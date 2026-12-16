// Package relay implements the ephemeral local-media relay: members upload a
// local audio/video file which is streamed back with HTTP Range support and
// deleted when the room ends or after a TTL. Nothing is kept long-term.
package relay

import (
	"context"
	"errors"
	"io"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

var (
	ErrTooLarge        = errors.New("file too large")
	ErrUnsupportedType = errors.New("unsupported media type")
	ErrEmpty           = errors.New("empty file")
	ErrNotFound        = errors.New("relay file not found")
)

// FileInfo describes one relayed file. JSON tags match api.RelayFile.
type FileInfo struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	Mime      string    `json:"mime"`
	ExpiresAt time.Time `json:"expiresAt"`

	RoomID    uuid.UUID `json:"-"`
	OwnerID   uuid.UUID `json:"-"`
	Path      string    `json:"-"`
	FileName  string    `json:"-"`
	CreatedAt time.Time `json:"-"`
}

type Service struct {
	mu       sync.Mutex
	dir      string
	ttl      time.Duration
	maxBytes int64
	files    map[string]*FileInfo
	now      func() time.Time
}

var extCleanRe = regexp.MustCompile(`[^a-z0-9]`)

func sanitizeExt(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if ext == "" {
		return ""
	}
	ext = extCleanRe.ReplaceAllString(ext, "")
	if len(ext) > 8 {
		ext = ext[:8]
	}
	return "." + ext
}

func allowedMime(m string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(m, ";")[0]))
	return strings.HasPrefix(base, "audio/") || strings.HasPrefix(base, "video/") ||
		base == "application/ogg" || base == "application/octet-stream"
}

func resolveMime(headerMime, name string) (string, bool) {
	// .lrc lyric files are small UTF-8 text attachments used by the music player.
	if strings.EqualFold(filepath.Ext(name), ".lrc") {
		return "text/plain; charset=utf-8", true
	}
	candidates := []string{headerMime}
	if ext := strings.ToLower(filepath.Ext(name)); ext != "" {
		if m := mime.TypeByExtension(ext); m != "" {
			candidates = append(candidates, m)
		}
	}
	for i, c := range candidates {
		base := strings.ToLower(strings.TrimSpace(strings.Split(c, ";")[0]))
		if base == "" {
			continue
		}
		if base == "application/octet-stream" {
			// Generic header: try the extension guess next before accepting.
			if i == 0 && len(candidates) > 1 {
				continue
			}
		}
		if allowedMime(base) {
			if base == "application/octet-stream" {
				return "application/octet-stream", true
			}
			return base, true
		}
	}
	return "", false
}

func NewService(dir string, ttl time.Duration, maxBytes int64) (*Service, error) {
	if dir == "" {
		dir = filepath.Join(os.TempDir(), "sharethefun-relay")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if ttl <= 0 {
		ttl = 6 * time.Hour
	}
	if maxBytes <= 0 {
		maxBytes = 1 << 30
	}
	s := &Service{
		dir:      dir,
		ttl:      ttl,
		maxBytes: maxBytes,
		files:    make(map[string]*FileInfo),
		now:      time.Now,
	}
	s.cleanupStaleOnDisk()
	return s, nil
}

// cleanupStaleOnDisk removes files left over from a previous process that are
// older than the TTL.
func (s *Service) cleanupStaleOnDisk() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	cutoff := s.now().Add(-s.ttl)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(s.dir, e.Name()))
		}
	}
}

// SetClock overrides the time source (tests).
func (s *Service) SetClock(fn func() time.Time) {
	if fn != nil {
		s.now = fn
	}
}

func (s *Service) MaxBytes() int64    { return s.maxBytes }
func (s *Service) TTL() time.Duration { return s.ttl }
func (s *Service) Dir() string        { return s.dir }

// Save streams r to a temp file in the relay directory. The caller retains
// ownership of r. On any error the partial file is removed.
func (s *Service) Save(ctx context.Context, roomID, ownerID uuid.UUID, name, headerMime string, r io.Reader) (*FileInfo, error) {
	name = filepath.Base(strings.TrimSpace(name))
	if name == "" || name == "." || name == string(filepath.Separator) {
		name = "media"
	}
	m, ok := resolveMime(headerMime, name)
	if !ok {
		return nil, ErrUnsupportedType
	}
	ext := sanitizeExt(name)
	id := uuid.NewString()
	fileName := id + ext
	finalPath := filepath.Join(s.dir, fileName)
	tmpPath := finalPath + ".part"

	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	cleanup := func() {
		_ = f.Close()
		_ = os.Remove(tmpPath)
	}

	// Copy one byte past the limit so oversized uploads are detected exactly.
	written, err := io.Copy(f, io.LimitReader(ctxReader{ctx: ctx, r: r}, s.maxBytes+1))
	if err != nil {
		cleanup()
		return nil, err
	}
	if written == 0 {
		cleanup()
		return nil, ErrEmpty
	}
	if written > s.maxBytes {
		cleanup()
		return nil, ErrTooLarge
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}

	now := s.now()
	info := &FileInfo{
		ID:        id,
		URL:       "/api/v1/relay/" + fileName,
		Name:      name,
		Size:      written,
		Mime:      m,
		ExpiresAt: now.Add(s.ttl),
		RoomID:    roomID,
		OwnerID:   ownerID,
		Path:      finalPath,
		FileName:  fileName,
		CreatedAt: now,
	}
	s.mu.Lock()
	s.files[id] = info
	s.mu.Unlock()
	return info, nil
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// Get looks up a live relayed file. Expired entries are removed.
func (s *Service) Get(id string) (*FileInfo, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	info, ok := s.files[id]
	if !ok {
		return nil, false
	}
	if !s.now().Before(info.ExpiresAt) {
		delete(s.files, id)
		_ = os.Remove(info.Path)
		return nil, false
	}
	return info, true
}

// DeleteByRoom removes every relayed file belonging to a room.
func (s *Service) DeleteByRoom(roomID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, info := range s.files {
		if info.RoomID == roomID {
			delete(s.files, id)
			_ = os.Remove(info.Path)
		}
	}
}

// Delete removes one relayed file.
func (s *Service) Delete(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if info, ok := s.files[id]; ok {
		delete(s.files, id)
		_ = os.Remove(info.Path)
	}
}

// Cleanup expires old files and returns how many were removed.
func (s *Service) Cleanup() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	removed := 0
	for id, info := range s.files {
		if !now.Before(info.ExpiresAt) {
			delete(s.files, id)
			_ = os.Remove(info.Path)
			removed++
		}
	}
	return removed
}

// StartJanitor periodically cleans expired files until ctx is cancelled.
func (s *Service) StartJanitor(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.Cleanup()
		}
	}
}
