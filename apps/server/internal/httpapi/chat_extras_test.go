package httpapi

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"sharethefun/server/internal/db"
	"sharethefun/server/internal/realtime"
)

func TestValidateFileMeta(t *testing.T) {
	valid := &realtime.FileMeta{
		ID:     "file-1234-abcd",
		Name:   "photo.png",
		Size:   1024,
		Mime:   "image/png",
		SHA256: strings.Repeat("a", 64),
	}
	if fe := validateFileMeta("image", valid); fe != nil {
		t.Fatalf("valid image rejected: %+v", fe)
	}
	if fe := validateFileMeta("file", valid); fe != nil {
		t.Fatalf("valid file rejected: %+v", fe)
	}
	// Wrong mime class for kind.
	if fe := validateFileMeta("voice", valid); fe == nil || fe.Code != "invalid_file_mime" {
		t.Fatalf("image as voice: %+v", fe)
	}
	voice := &realtime.FileMeta{ID: "voice-1234", Name: "v.webm", Size: 10, Mime: "audio/webm", SHA256: strings.Repeat("b", 64), DurationMs: 1500}
	if fe := validateFileMeta("voice", voice); fe != nil {
		t.Fatalf("valid voice rejected: %+v", fe)
	}
	voice.DurationMs = 20 * 60 * 1000
	if fe := validateFileMeta("voice", voice); fe == nil || fe.Code != "invalid_duration" {
		t.Fatalf("overlong voice: %+v", fe)
	}
	// Missing / malformed fields.
	if fe := validateFileMeta("file", nil); fe == nil || fe.Code != "missing_file" {
		t.Fatalf("nil file: %+v", fe)
	}
	cases := []struct {
		mut  func(*realtime.FileMeta)
		code string
	}{
		{func(f *realtime.FileMeta) { f.ID = "x" }, "invalid_file_id"},
		{func(f *realtime.FileMeta) { f.Name = "  " }, "invalid_file_name"},
		{func(f *realtime.FileMeta) { f.Size = 0 }, "invalid_file_size"},
		{func(f *realtime.FileMeta) { f.Size = maxFileBytes + 1 }, "invalid_file_size"},
		{func(f *realtime.FileMeta) { f.Mime = "" }, "invalid_file_mime"},
		{func(f *realtime.FileMeta) { f.SHA256 = "XYZ" }, "invalid_file_hash"},
	}
	for _, tc := range cases {
		f := *valid
		tc.mut(&f)
		fe := validateFileMeta("file", &f)
		if fe == nil || fe.Code != tc.code {
			t.Errorf("expected %s, got %+v", tc.code, fe)
		}
	}
}

func TestValidateEmoji(t *testing.T) {
	for _, ok := range []string{"👍", "❤️", "🎉", "👨‍👩‍👧"} {
		if _, fe := validateEmoji(ok); fe != nil {
			t.Errorf("emoji %q rejected: %+v", ok, fe)
		}
	}
	for _, bad := range []string{"", "   ", strings.Repeat("a", 65), "a	b"} {
		if _, fe := validateEmoji(bad); fe == nil {
			t.Errorf("emoji %q should be rejected", bad)
		}
	}
}

func TestGroupReactions(t *testing.T) {
	u1, u2, u3 := uuid.New(), uuid.New(), uuid.New()
	rows := []db.ListReactionsForMessagesRow{
		{MessageID: 1, Emoji: "👍", UserID: u1},
		{MessageID: 1, Emoji: "👍", UserID: u2},
		{MessageID: 1, Emoji: "❤️", UserID: u3},
	}
	groups := groupReactions(rows)
	list := groups[1]
	if len(list) != 2 || list[0].Emoji != "👍" || len(list[0].UserIds) != 2 || list[1].Emoji != "❤️" {
		t.Fatalf("unexpected grouping: %+v", list)
	}
	if _, ok := groups[2]; ok {
		t.Fatal("message 2 should have no reactions")
	}
}
