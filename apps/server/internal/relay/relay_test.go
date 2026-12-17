package relay

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func newTestService(t *testing.T, maxBytes int64) *Service {
	t.Helper()
	s, err := NewService(t.TempDir(), maxBytes)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSaveAndGet(t *testing.T) {
	s := newTestService(t, 1024)
	room, owner := uuid.New(), uuid.New()
	info, err := s.Save(context.Background(), room, owner, "我的影片.mp4", "video/mp4", strings.NewReader("hello video"))
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if info.URL != "/api/v1/relay/"+info.ID+".mp4" || info.FileName != info.ID+".mp4" {
		t.Fatalf("unexpected url/file: %+v", info)
	}
	if info.Name != "我的影片.mp4" || info.Mime != "video/mp4" || info.Size != 11 {
		t.Fatalf("unexpected info: %+v", info)
	}
	got, ok := s.Get(info.ID)
	if !ok || got.ID != info.ID {
		t.Fatalf("Get failed: %v", ok)
	}
	if _, err := os.Stat(info.Path); err != nil {
		t.Fatalf("file missing on disk: %v", err)
	}

	// DeleteByRoom removes only that room's files and their metadata sidecars.
	other, err := s.Save(context.Background(), uuid.New(), owner, "a.mp3", "audio/mpeg", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	s.DeleteByRoom(room)
	if _, ok := s.Get(info.ID); ok {
		t.Fatal("file should be deleted with room")
	}
	if _, err := os.Stat(info.Path); !os.IsNotExist(err) {
		t.Fatalf("room file should be removed from disk, stat err=%v", err)
	}
	if _, err := os.Stat(s.metaPath(info.ID)); !os.IsNotExist(err) {
		t.Fatalf("room metadata should be removed from disk, stat err=%v", err)
	}
	if _, ok := s.Get(other.ID); !ok {
		t.Fatal("other room's file must remain")
	}
}

func TestSaveRejectsInvalid(t *testing.T) {
	s := newTestService(t, 16)
	room, owner := uuid.New(), uuid.New()

	if _, err := s.Save(context.Background(), room, owner, "notes.txt", "text/plain", strings.NewReader("hi")); !errors.Is(err, ErrUnsupportedType) {
		t.Errorf("text upload error = %v, want ErrUnsupportedType", err)
	}
	// .lrc lyric attachments are accepted as plain text.
	lrc, err := s.Save(context.Background(), room, owner, "Song A.lrc", "application/octet-stream", strings.NewReader("[00:01.00]Hi"))
	if err != nil {
		t.Fatalf("lrc upload rejected: %v", err)
	}
	if !strings.HasPrefix(lrc.Mime, "text/plain") || !strings.HasSuffix(lrc.URL, ".lrc") {
		t.Fatalf("unexpected lrc info: %+v", lrc)
	}
	if _, err := s.Save(context.Background(), room, owner, "empty.mp4", "video/mp4", bytes.NewReader(nil)); !errors.Is(err, ErrEmpty) {
		t.Errorf("empty upload error = %v, want ErrEmpty", err)
	}
	big := strings.NewReader(strings.Repeat("a", 17))
	if _, err := s.Save(context.Background(), room, owner, "big.mp4", "video/mp4", big); !errors.Is(err, ErrTooLarge) {
		t.Errorf("oversize upload error = %v, want ErrTooLarge", err)
	}

	// Generic octet-stream header with a media extension is accepted.
	info, err := s.Save(context.Background(), room, owner, "song.mp3", "application/octet-stream", strings.NewReader("abc"))
	if err != nil {
		t.Fatalf("mp3 with octet-stream header rejected: %v", err)
	}
	if !strings.HasPrefix(info.Mime, "audio/") {
		t.Fatalf("expected resolved audio mime, got %q", info.Mime)
	}

	// Traversal-ish names are reduced to their base name.
	info, err = s.Save(context.Background(), room, owner, "../../evil.mp4", "video/mp4", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Name != "evil.mp4" || strings.Contains(info.Path, "..") {
		t.Fatalf("basename not applied: %+v", info)
	}
}

func TestPersistenceAcrossRestartAndRoomDelete(t *testing.T) {
	dir := t.TempDir()
	s, err := NewService(dir, 1024)
	if err != nil {
		t.Fatal(err)
	}
	room, otherRoom, owner := uuid.New(), uuid.New(), uuid.New()
	info, err := s.Save(context.Background(), room, owner, "song.mp3", "audio/mpeg", strings.NewReader("persisted"))
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Save(context.Background(), otherRoom, owner, "keep.mp3", "audio/mpeg", strings.NewReader("other"))
	if err != nil {
		t.Fatal(err)
	}

	// A fresh service instance on the same directory restores metadata + data.
	s2, err := NewService(dir, 1024)
	if err != nil {
		t.Fatal(err)
	}
	got, ok := s2.Get(info.ID)
	if !ok {
		t.Fatal("file should survive service restart")
	}
	if got.Name != "song.mp3" || got.Mime != "audio/mpeg" || got.RoomID != room {
		t.Fatalf("restored metadata mismatch: %+v", got)
	}
	data, err := os.ReadFile(got.Path)
	if err != nil || string(data) != "persisted" {
		t.Fatalf("restored file content mismatch: %q, %v", data, err)
	}
	// Simulate an arbitrary elapsed time: files never expire.
	if _, ok := s2.Get(info.ID); !ok {
		t.Fatal("file should remain valid without expiry")
	}

	// Deleting a room removes only its files; deleting metadata persists deletion.
	s2.DeleteByRoom(room)
	s3, err := NewService(dir, 1024)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s3.Get(info.ID); ok {
		t.Fatal("deleted room file must not resurrect after restart")
	}
	if _, ok := s3.Get(other.ID); !ok {
		t.Fatal("other room file should remain after restart")
	}
	if _, err := os.Stat(filepath.Join(dir, info.ID+".meta.json")); !os.IsNotExist(err) {
		t.Fatalf("deleted metadata sidecar should stay gone: %v", err)
	}

	// Startup orphan pruning removes files whose room no longer exists.
	removed := s3.PruneOrphans(func(roomID uuid.UUID) bool { return roomID == room })
	if removed != 1 {
		t.Fatalf("PruneOrphans removed %d, want 1", removed)
	}
	if _, ok := s3.Get(other.ID); ok {
		t.Fatal("orphaned file should be pruned")
	}
}
