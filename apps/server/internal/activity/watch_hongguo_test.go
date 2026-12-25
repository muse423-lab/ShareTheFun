package activity

import (
	"testing"

	"github.com/google/uuid"
)

func TestWatchSourceHongguoValidation(t *testing.T) {
	var act Activity = WatchActivity{}

	// Valid Hongguo VOD source with a library file id and direct explicitly false.
	fileID := uuid.NewString()
	state, err := apply(t, act, act.NewState(), "source.set", map[string]any{
		"url":  "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-1",
		"kind": "vod", "title": "重生之都市神医 第1集", "duration": 150, "direct": false,
		"source": "hongguo", "dramaId": "hg-1001", "episodeId": "hg-1001-ep-1", "fileId": fileID,
	}, 10_000)
	if err != nil {
		t.Fatalf("source.set hongguo: %v", err)
	}
	st := state.(*WatchState)
	if st.Source.Source != "hongguo" || st.Source.DramaID != "hg-1001" || st.Source.EpisodeID != "hg-1001-ep-1" || st.Source.Direct {
		t.Fatalf("hongguo source fields = %+v", st.Source)
	}
	if st.Source.FileID != fileID || st.Source.AutoNext || st.AutoNextSkipped {
		t.Fatalf("fileId/autoNext flags = %+v skipped=%v", st.Source, st.AutoNextSkipped)
	}

	// Invalid inputs.
	cases := []struct {
		name    string
		payload map[string]any
		code    string
	}{
		{"missing drama", map[string]any{
			"url": "https://www.hongguo.com/drama/x?episode=1", "source": "hongguo", "episodeId": "ep-1",
		}, "invalid_hongguo"},
		{"missing episode", map[string]any{
			"url": "https://www.hongguo.com/drama/x?episode=1", "source": "hongguo", "dramaId": "hg-1",
		}, "invalid_hongguo"},
		{"bad drama chars", map[string]any{
			"url": "https://www.hongguo.com/drama/x?episode=1", "source": "hongguo", "dramaId": "bad id", "episodeId": "ep-1",
		}, "invalid_hongguo"},
		{"live kind", map[string]any{
			"url": "https://www.hongguo.com/drama/x?episode=1", "kind": "live", "source": "hongguo", "dramaId": "hg-1", "episodeId": "ep-1",
		}, "invalid_kind"},
		{"bad fileId", map[string]any{
			"url": "https://example.com/a.mp4", "fileId": "not-a-uuid",
		}, "invalid_file_id"},
		{"hongguo direct true", map[string]any{
			"url": "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-1", "kind": "vod", "direct": true,
			"source": "hongguo", "dramaId": "hg-1001", "episodeId": "hg-1001-ep-1",
		}, "invalid_hongguo"},
		{"nil uuid fileId", map[string]any{
			"url": "https://example.com/a.mp4", "fileId": uuid.Nil.String(),
		}, "invalid_file_id"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := apply(t, act, act.NewState(), "source.set", tc.payload, 1000); err == nil {
				t.Fatalf("expected error %s", tc.code)
			} else {
				assertUserErr(t, err, tc.code)
			}
		})
	}

	// Legacy clients without fileId or source still work.
	legacy, err := apply(t, act, act.NewState(), "source.set", map[string]any{
		"url": "https://example.com/a.mp4", "title": "A",
	}, 1000)
	if err != nil {
		t.Fatalf("legacy source.set: %v", err)
	}
	if ls := legacy.(*WatchState); ls.Source.FileID != "" || ls.Source.Source != "" {
		t.Fatalf("legacy source = %+v", ls.Source)
	}

	// A manual source.set resets skipped/autoNext flags.
	manual := &WatchState{
		Source:          WatchSource{Kind: "vod", URL: "https://example.com/old.mp4", FileID: fileID, AutoNext: true},
		Playback:        playingAt(0, 1000),
		AutoNextSkipped: true,
	}
	next, err := apply(t, act, manual, "source.set", map[string]any{
		"url": "https://example.com/new.mp4", "fileId": uuid.NewString(),
	}, 2000)
	if err != nil {
		t.Fatalf("manual reset: %v", err)
	}
	if rs := next.(*WatchState); rs.AutoNextSkipped || rs.Source.AutoNext {
		t.Fatalf("manual source.set did not reset auto-next: %+v skipped=%v", rs.Source, rs.AutoNextSkipped)
	}
}

func TestWatchAutoNextFailedActionValidation(t *testing.T) {
	var act Activity = WatchActivity{}

	// Not an auto-next source.
	manual, err := apply(t, act, act.NewState(), "source.set", map[string]any{
		"url": "https://example.com/a.mp4",
	}, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := apply(t, act, manual, "autoNext.failed", nil, 2000); err == nil {
		t.Fatal("autoNext.failed on manual source should fail")
	} else {
		assertUserErr(t, err, "no_auto_next")
	}

	autoSource := &WatchState{
		Source:   WatchSource{Kind: "vod", URL: "https://example.com/a.mp4", FileID: uuid.NewString(), AutoNext: true},
		Playback: playingAt(0, 1000),
	}
	// Stale report for another file id is ignored.
	next, err := apply(t, act, autoSource, "autoNext.failed", map[string]any{"fileId": uuid.NewString()}, 2000)
	if err != nil {
		t.Fatalf("stale autoNext.failed: %v", err)
	}
	if st := next.(*WatchState); st.Playback.Status != StatusPlaying || st.AutoNextSkipped {
		t.Fatalf("stale failure mutated state: %+v", st)
	}
	// Matching report without directory context stops idle and marks skipped.
	next, err = apply(t, act, autoSource, "autoNext.failed", map[string]any{"fileId": autoSource.Source.FileID}, 3000)
	if err != nil {
		t.Fatalf("autoNext.failed: %v", err)
	}
	if st := next.(*WatchState); st.Playback.Status != StatusIdle || !st.AutoNextSkipped {
		t.Fatalf("failed state = %+v", st)
	}
	// A second failure in the same chain is rejected.
	if _, err := apply(t, act, next, "autoNext.failed", map[string]any{"fileId": autoSource.Source.FileID}, 4000); err == nil {
		t.Fatal("second autoNext.failed should be rejected")
	} else {
		assertUserErr(t, err, "auto_next_exhausted")
	}
}
