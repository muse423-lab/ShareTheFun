// Package relay implements the room-scoped local-media relay: members upload
// a local audio/video/lyric file which is streamed back with HTTP Range
// support. Files have no expiry: metadata is persisted next to the file on
// disk so uploads survive restarts and remain valid until their room is
// deleted (or the file is explicitly removed).
package relay

import (
	"context"
	"encoding/json"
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
	ID   string `json:"id"`
	URL  string `json:"url"`
	Name string `json:"name"`
	Size int64  `json:"size"`
	Mime string `json:"mime"`

	RoomID    uuid.UUID `json:"-"`
	OwnerID   uuid.UUID `json:"-"`
	Path      string    `json:"-"`
	FileName  string    `json:"-"`
	CreatedAt time.Time `json:"-"`
}

type persistedMeta struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	Mime      string    `json:"mime"`
	RoomID    string    `json:"roomId"`
	OwnerID   string    `json:"ownerId"`
	FileName  string    `json:"fileName"`
	CreatedAt time.Time `json:"createdAt"`
}

type Service struct {
	mu       sync.Mutex
	dir      string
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

func (s *Service) metaPath(id string) string {
	return filepath.Join(s.dir, id+".meta.json")
}

func NewService(dir string, maxBytes int64) (*Service, error) {
	if dir == "" {
		dir = filepath.Join(os.TempDir(), "sharethefun-relay")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if maxBytes <= 0 {
		maxBytes = 1 << 30
	}
	s := &Service{
		dir:      dir,
		maxBytes: maxBytes,
		files:    make(map[string]*FileInfo),
		now:      time.Now,
	}
	s.loadPersisted()
	return s, nil
}

// loadPersisted restores metadata saved beside uploaded files and removes
// orphaned/corrupt leftovers. Metadata is stored as <id>.meta.json.
func (s *Service) loadPersisted() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	known := make(map[string]bool)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasSuffix(name, ".meta.json") {
			continue
		}
		metaFull := filepath.Join(s.dir, name)
		raw, err := os.ReadFile(metaFull)
		if err != nil {
			_ = os.Remove(metaFull)
			continue
		}
		var m persistedMeta
		if err := json.Unmarshal(raw, &m); err != nil || m.ID == "" || m.FileName == "" {
			_ = os.Remove(metaFull)
			continue
		}
		if name != m.ID+".meta.json" || m.FileName != filepath.Base(m.FileName) ||
			strings.ContainsAny(m.FileName, `/\`) {
			_ = os.Remove(metaFull)
			continue
		}
		dataPath := filepath.Join(s.dir, m.FileName)
		if st, err := os.Stat(dataPath); err != nil || st.IsDir() {
			_ = os.Remove(metaFull)
			continue
		}
		roomID, err := uuid.Parse(m.RoomID)
		if err != nil {
			_ = os.Remove(metaFull)
			continue
		}
		ownerID := uuid.Nil
		if m.OwnerID != "" {
			if parsed, err := uuid.Parse(m.OwnerID); err == nil {
				ownerID = parsed
			}
		}
		url := m.URL
		if url == "" {
			url = "/api/v1/relay/" + m.FileName
		}
		s.files[m.ID] = &FileInfo{
			ID:        m.ID,
			URL:       url,
			Name:      m.Name,
			Size:      m.Size,
			Mime:      m.Mime,
			RoomID:    roomID,
			OwnerID:   ownerID,
			Path:      dataPath,
			FileName:  m.FileName,
			CreatedAt: m.CreatedAt,
		}
		known[m.FileName] = true
	}
	// Remove incomplete uploads and data files with no valid metadata.
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(name, ".meta.json") {
			continue
		}
		if strings.HasSuffix(name, ".part") || !known[name] {
			_ = os.Remove(filepath.Join(s.dir, name))
		}
	}
}

// SetClock overrides the time source (tests).
func (s *Service) SetClock(fn func() time.Time) {
	if fn != nil {
		s.now = fn
	}
}

func (s *Service) MaxBytes() int64 { return s.maxBytes }
func (s *Service) Dir() string     { return s.dir }

// Save streams r to a file in the relay directory and persists its metadata.
// The caller retains ownership of r. On any error the partial file is removed.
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
		RoomID:    roomID,
		OwnerID:   ownerID,
		Path:      finalPath,
		FileName:  fileName,
		CreatedAt: now,
	}
	meta := persistedMeta{
		ID:        info.ID,
		URL:       info.URL,
		Name:      info.Name,
		Size:      info.Size,
		Mime:      info.Mime,
		RoomID:    roomID.String(),
		OwnerID:   ownerID.String(),
		FileName:  fileName,
		CreatedAt: now,
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		_ = os.Remove(finalPath)
		return nil, err
	}
	metaTmp := s.metaPath(id) + ".part"
	if err := os.WriteFile(metaTmp, raw, 0o600); err != nil {
		_ = os.Remove(finalPath)
		return nil, err
	}
	if err := os.Rename(metaTmp, s.metaPath(id)); err != nil {
		_ = os.Remove(metaTmp)
		_ = os.Remove(finalPath)
		return nil, err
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

// Get looks up a relayed file. Files do not expire; if the file vanished from
// disk its metadata is cleaned up and it is reported as missing.
func (s *Service) Get(id string) (*FileInfo, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	info, ok := s.files[id]
	if !ok {
		return nil, false
	}
	if st, err := os.Stat(info.Path); err != nil || st.IsDir() {
		delete(s.files, id)
		_ = os.Remove(s.metaPath(id))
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
			_ = os.Remove(s.metaPath(id))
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
		_ = os.Remove(s.metaPath(id))
	}
}

// PruneOrphans removes relayed files whose room no longer exists (keep
// reports whether a room is still valid). Used on startup to reconcile disk
// state with the database.
func (s *Service) PruneOrphans(keep func(roomID uuid.UUID) bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	removed := 0
	for id, info := range s.files {
		if keep != nil && keep(info.RoomID) {
			continue
		}
		delete(s.files, id)
		_ = os.Remove(info.Path)
		_ = os.Remove(s.metaPath(id))
		removed++
	}
	return removed
}
