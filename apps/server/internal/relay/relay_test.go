package relay

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func newTestService(t *testing.T, ttl time.Duration, maxBytes int64) *Service {
	t.Helper()
	s, err := NewService(t.TempDir(), ttl, maxBytes)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSaveAndGet(t *testing.T) {
	s := newTestService(t, time.Hour, 1024)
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

	// DeleteByRoom removes only that room's files.
	other, err := s.Save(context.Background(), uuid.New(), owner, "a.mp3", "audio/mpeg", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	s.DeleteByRoom(room)
	if _, ok := s.Get(info.ID); ok {
		t.Fatal("file should be deleted with room")
	}
	if _, ok := s.Get(other.ID); !ok {
		t.Fatal("other room's file must remain")
	}
}

func TestSaveRejectsInvalid(t *testing.T) {
	s := newTestService(t, time.Hour, 16)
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

func TestExpiryAndCleanup(t *testing.T) {
	s := newTestService(t, time.Hour, 1024)
	now := time.Unix(1000, 0)
	s.SetClock(func() time.Time { return now })

	info, err := s.Save(context.Background(), uuid.New(), uuid.New(), "a.mp4", "video/mp4", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	if removed := s.Cleanup(); removed != 0 {
		t.Fatalf("unexpected early cleanup: %d", removed)
	}
	now = now.Add(2 * time.Hour)
	if _, ok := s.Get(info.ID); ok {
		t.Fatal("expired file should not be served")
	}
	if _, err := os.Stat(info.Path); !os.IsNotExist(err) {
		t.Fatalf("expired file should be removed from disk, stat err=%v", err)
	}

	// Janitor path as well.
	info2, err := s.Save(context.Background(), uuid.New(), uuid.New(), "b.mp4", "video/mp4", strings.NewReader("y"))
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Hour)
	if removed := s.Cleanup(); removed != 1 {
		t.Fatalf("Cleanup removed %d, want 1", removed)
	}
	if _, err := os.Stat(info2.Path); !os.IsNotExist(err) {
		t.Fatal("janitor should remove expired file")
	}
}
