package activity

import (
	"encoding/json"
	"testing"
)

func apply(t *testing.T, act Activity, state any, name string, payload any, now int64) (any, error) {
	t.Helper()
	var raw json.RawMessage
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		raw = b
	}
	return act.Apply(state, Action{Name: name, Payload: raw, ActorID: "u1", ActorName: "alice", Now: now})
}

func assertUserErr(t *testing.T, err error, wantCode string) {
	t.Helper()
	ue, ok := AsUserError(err)
	if !ok {
		t.Fatalf("expected UserError %q, got %v", wantCode, err)
	}
	if ue.Code != wantCode {
		t.Fatalf("error code = %q, want %q", ue.Code, wantCode)
	}
}

func TestWatchTimelineAndControls(t *testing.T) {
	var act Activity = WatchActivity{}
	state := act.NewState()

	// No source yet.
	if _, err := apply(t, act, state, "play", nil, 1000); err == nil {
		t.Fatal("play without source should fail")
	} else {
		assertUserErr(t, err, "no_source")
	}

	// Setting a VOD source starts playback at 0 from server time 10_000.
	next, err := apply(t, act, state, "source.set", map[string]any{
		"url": "https://example.com/movie.mp4", "title": "电影", "duration": 600,
	}, 10_000)
	if err != nil {
		t.Fatalf("source.set: %v", err)
	}
	state = next
	st := state.(*WatchState)
	if st.Playback.Status != StatusPlaying || st.Source.Kind != "vod" {
		t.Fatalf("unexpected state: %+v", st)
	}
	if got := st.Playback.Anchor.Target(12_500); got != 2.5 {
		t.Fatalf("target at +2.5s = %v, want 2.5", got)
	}

	// Pause freezes the position at the current target.
	next, err = apply(t, act, state, "pause", nil, 12_500)
	if err != nil {
		t.Fatalf("pause: %v", err)
	}
	state = next
	st = state.(*WatchState)
	if st.Playback.Status != StatusPaused || st.Playback.Anchor.Pos != 2.5 {
		t.Fatalf("paused state: %+v", st.Playback)
	}
	if got := st.Playback.Anchor.Target(99_000); got != 2.5 {
		t.Fatalf("paused target = %v, want 2.5", got)
	}

	// Play resumes from the paused position at the new server time.
	next, err = apply(t, act, state, "play", nil, 20_000)
	if err != nil {
		t.Fatalf("play: %v", err)
	}
	state = next
	st = state.(*WatchState)
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.ServerTime != 20_000 || st.Playback.Anchor.Pos != 2.5 {
		t.Fatalf("resumed anchor: %+v", st.Playback.Anchor)
	}

	// Seek while playing changes projection immediately and clamps to duration.
	next, err = apply(t, act, state, "seek", map[string]any{"position": 9999}, 21_000)
	if err != nil {
		t.Fatalf("seek: %v", err)
	}
	state = next
	st = state.(*WatchState)
	if st.Playback.Anchor.Pos != 600 || st.Playback.Anchor.ServerTime != 21_000 {
		t.Fatalf("seek anchor: %+v", st.Playback.Anchor)
	}

	if _, err := apply(t, act, state, "seek", map[string]any{"position": -1}, 22_000); err == nil {
		t.Fatal("negative seek should fail")
	} else {
		assertUserErr(t, err, "invalid_position")
	}

	// Ended resets to idle.
	next, err = apply(t, act, state, "ended", nil, 23_000)
	if err != nil {
		t.Fatalf("ended: %v", err)
	}
	if state.(*WatchState).Playback.Status != StatusIdle {
		t.Fatalf("expected idle after ended: %+v", state.(*WatchState).Playback)
	}
}

func TestWatchLiveRejectsPauseAndSeek(t *testing.T) {
	var act Activity = WatchActivity{}
	state, err := apply(t, act, act.NewState(), "source.set", map[string]any{
		"url": "https://example.com/live.m3u8", "kind": "live",
	}, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := apply(t, act, state, "pause", nil, 2000); err == nil {
		assertUserErr(t, err, "live_not_supported")
	}
	if _, err := apply(t, act, state, "seek", map[string]any{"position": 10}, 2000); err == nil {
		assertUserErr(t, err, "live_not_supported")
	}
	// Ended is ignored for live.
	next, err := apply(t, act, state, "ended", nil, 3000)
	if err != nil {
		t.Fatal(err)
	}
	if next.(*WatchState).Playback.Status != StatusPlaying {
		t.Fatal("live playback should stay playing after ended")
	}
}

func TestWatchRejectsBadURL(t *testing.T) {
	var act Activity = WatchActivity{}
	for _, u := range []string{"", "javascript:alert(1)", "ftp://x/y", "not a url"} {
		if _, err := apply(t, act, act.NewState(), "source.set", map[string]any{"url": u}, 1); err == nil {
			t.Errorf("url %q should be rejected", u)
		} else {
			assertUserErr(t, err, "invalid_url")
		}
	}
	// Relay paths and cloud-backed room file streams are allowed for the
	// media library (media elements authenticate with a query token).
	if _, err := apply(t, act, act.NewState(), "source.set", map[string]any{"url": "/api/v1/relay/abc"}, 1); err != nil {
		t.Errorf("relay url rejected: %v", err)
	}
	cloudURL := "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=Movie.mp4"
	if _, err := apply(t, act, act.NewState(), "source.set", map[string]any{"url": cloudURL}, 1); err != nil {
		t.Errorf("cloud stream url rejected: %v", err)
	}
	if _, err := apply(t, act, act.NewState(), "source.set", map[string]any{"url": "/api/v1/rooms/ABC123/files/not-a-file/stream"}, 1); err == nil {
		t.Error("malformed cloud stream url should be rejected")
	}
}

func TestListenQueueLifecycle(t *testing.T) {
	var act Activity = ListenActivity{}
	state := act.NewState()
	st := state.(*ListenState)
	if st.CurrentIndex != -1 || st.Playback.Status != StatusIdle {
		t.Fatalf("unexpected initial state: %+v", st)
	}

	if _, err := apply(t, act, state, "play", nil, 1000); err == nil {
		assertUserErr(t, err, "empty_queue")
	}

	// First track added auto-plays from 0.
	next, err := apply(t, act, state, "queue.add", map[string]any{
		"title": "Song A", "artist": "Artist", "url": "https://example.com/a.mp3", "duration": 100,
	}, 10_000)
	if err != nil {
		t.Fatalf("queue.add: %v", err)
	}
	state = next
	st = state.(*ListenState)
	if len(st.Queue) != 1 || st.CurrentIndex != 0 || st.Playback.Status != StatusPlaying {
		t.Fatalf("after first add: %+v", st)
	}
	trackA := st.Queue[0].ID

	// Add second track: queue grows but playback is unchanged.
	next, err = apply(t, act, state, "queue.add", map[string]any{
		"title": "Song B", "url": "https://example.com/b.mp3", "duration": 200,
	}, 11_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if len(st.Queue) != 2 || st.CurrentIndex != 0 || st.Playback.Anchor.ServerTime != 10_000 {
		t.Fatalf("second add must not restart playback: %+v", st.Playback)
	}

	// Pause at +5s -> position 5.
	next, err = apply(t, act, state, "pause", nil, 15_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.Playback.Status != StatusPaused || st.Playback.Anchor.Pos != 5 {
		t.Fatalf("paused: %+v", st.Playback)
	}

	// Play resumes from paused pos at 5.
	next, err = apply(t, act, state, "play", nil, 20_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.Pos != 5 || st.Playback.Anchor.ServerTime != 20_000 {
		t.Fatalf("resumed: %+v", st.Playback)
	}

	// Explicit play of track index 1 restarts at 0.
	next, err = apply(t, act, state, "play", map[string]any{"index": 1}, 21_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.CurrentIndex != 1 || st.Playback.Anchor.Pos != 0 || st.Playback.Anchor.ServerTime != 21_000 {
		t.Fatalf("play index: %+v", st)
	}

	// Next on the last track errors.
	if _, err := apply(t, act, state, "next", nil, 22_000); err == nil {
		assertUserErr(t, err, "no_next_track")
	}

	// Prev within first 3s jumps to previous track.
	next, err = apply(t, act, state, "prev", nil, 22_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.CurrentIndex != 0 {
		t.Fatalf("prev should go to track 0, got %d", st.CurrentIndex)
	}

	// Track ended advances to next track.
	next, err = apply(t, act, state, "track.ended", map[string]any{"trackId": trackA}, 30_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.CurrentIndex != 1 || st.Playback.Status != StatusPlaying {
		t.Fatalf("auto advance: %+v", st)
	}
	// Stale ended event for track A is ignored now.
	next, _ = apply(t, act, state, "track.ended", map[string]any{"trackId": trackA}, 31_000)
	if next.(*ListenState).CurrentIndex != 1 {
		t.Fatal("stale track.ended must not advance")
	}

	// Removing the current (last) track resets to start of remaining queue and keeps playing.
	trackB := state.(*ListenState).Queue[1].ID
	next, err = apply(t, act, state, "queue.remove", map[string]any{"trackId": trackB}, 32_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if len(st.Queue) != 1 || st.CurrentIndex != 0 || st.Playback.Status != StatusPlaying {
		t.Fatalf("after removing current last: %+v", st)
	}

	// Final track ended in the default list-loop mode wraps to the first track.
	next, err = apply(t, act, state, "track.ended", map[string]any{"trackId": trackA}, 33_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.Playback.Status != StatusPlaying || st.CurrentIndex != 0 || len(st.Queue) != 1 {
		t.Fatalf("after final ended (list loop): %+v", st)
	}

	// Clear empties everything.
	next, err = apply(t, act, state, "queue.clear", nil, 34_000)
	if err != nil {
		t.Fatal(err)
	}
	st = next.(*ListenState)
	if len(st.Queue) != 0 || st.CurrentIndex != -1 || st.Playback.Status != StatusIdle {
		t.Fatalf("after clear: %+v", st)
	}
}

func TestListenRemoveNonCurrentAndSeek(t *testing.T) {
	var act Activity = ListenActivity{}
	state := act.NewState()
	for i, title := range []string{"A", "B", "C"} {
		next, err := apply(t, act, state, "queue.add", map[string]any{
			"title": title, "url": "https://example.com/t.mp3", "duration": 60,
		}, int64(1000+i*100))
		if err != nil {
			t.Fatal(err)
		}
		state = next
	}
	st := state.(*ListenState)
	// Start track B (index 1).
	next, err := apply(t, act, state, "play", map[string]any{"index": 1}, 5000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	// Remove track A (index 0 < current) -> current index shifts to 0, still track B.
	aID := state.(*ListenState).Queue[0].ID
	next, err = apply(t, act, state, "queue.remove", map[string]any{"trackId": aID}, 6000)
	if err != nil {
		t.Fatal(err)
	}
	st = next.(*ListenState)
	if len(st.Queue) != 2 || st.CurrentIndex != 0 || st.Queue[st.CurrentIndex].Title != "B" || st.Playback.Status != StatusPlaying {
		t.Fatalf("after removing earlier track: %+v", st)
	}
	// Seek clamps to duration.
	next, err = apply(t, act, st, "seek", map[string]any{"position": 500}, 7000)
	if err != nil {
		t.Fatal(err)
	}
	st = next.(*ListenState)
	if st.Playback.Anchor.Pos != 60 {
		t.Fatalf("seek should clamp to duration 60, got %v", st.Playback.Anchor.Pos)
	}
}

func TestListenPlayNowSwitchesTrack(t *testing.T) {
	var act Activity = ListenActivity{}
	state := act.NewState()
	next, err := apply(t, act, state, "queue.add", map[string]any{
		"title": "Song A", "url": "https://example.com/a.mp3", "duration": 100,
	}, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	// playNow appends a new track and switches playback to it immediately.
	next, err = apply(t, act, state, "playNow", map[string]any{
		"title": "Song B", "url": "https://example.com/b.mp3", "duration": 200,
	}, 12_000)
	if err != nil {
		t.Fatalf("playNow: %v", err)
	}
	st := next.(*ListenState)
	if len(st.Queue) != 2 || st.CurrentIndex != 1 || st.Queue[1].Title != "Song B" {
		t.Fatalf("after playNow: %+v", st)
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.Pos != 0 || st.Playback.Anchor.ServerTime != 12_000 {
		t.Fatalf("playNow playback: %+v", st.Playback)
	}
	// Requesting a song already in the queue switches to that Entry without
	// appending a duplicate.
	next, err = apply(t, act, st, "playNow", map[string]any{
		"title": "Song A (library title)", "url": "https://example.com/a.mp3", "duration": 100,
	}, 15_000)
	if err != nil {
		t.Fatalf("playNow existing: %v", err)
	}
	st = next.(*ListenState)
	if len(st.Queue) != 2 || st.CurrentIndex != 0 || st.Queue[0].Title != "Song A" {
		t.Fatalf("playNow existing duplicated or wrong index: %+v", st)
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.Pos != 0 || st.Playback.Anchor.ServerTime != 15_000 {
		t.Fatalf("playNow existing playback: %+v", st.Playback)
	}
	// Validation errors mirror queue.add.
	if _, err := apply(t, act, state, "playNow", map[string]any{"title": "", "url": "https://example.com/b.mp3"}, 13_000); err == nil {
		t.Fatal("empty title should fail")
	} else {
		assertUserErr(t, err, "invalid_title")
	}
	if _, err := apply(t, act, state, "playNow", map[string]any{"title": "X", "url": "ftp://example.com/x"}, 13_000); err == nil {
		t.Fatal("bad url should fail")
	} else {
		assertUserErr(t, err, "invalid_url")
	}
}

func TestWatchSeekWhilePausedStaysPaused(t *testing.T) {
	var act Activity = WatchActivity{}
	state, err := apply(t, act, act.NewState(), "source.set", map[string]any{
		"url": "https://example.com/movie.mp4", "duration": 600,
	}, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	state, err = apply(t, act, state, "pause", nil, 15_000)
	if err != nil {
		t.Fatal(err)
	}
	state, err = apply(t, act, state, "seek", map[string]any{"position": 120}, 20_000)
	if err != nil {
		t.Fatal(err)
	}
	st := state.(*WatchState)
	if st.Playback.Status != StatusPaused {
		t.Fatalf("status = %q, want paused", st.Playback.Status)
	}
	if st.Playback.Anchor.Rate != 0 {
		t.Fatalf("paused seek anchor rate = %v, want 0", st.Playback.Anchor.Rate)
	}
	if st.Playback.Anchor.Pos != 120 {
		t.Fatalf("paused seek anchor pos = %v, want 120", st.Playback.Anchor.Pos)
	}
	if got := st.Playback.Anchor.Target(99_000); got != 120 {
		t.Fatalf("paused seek target drifted to %v, want 120", got)
	}
}

func TestListenSeekWhilePausedStaysPaused(t *testing.T) {
	var act Activity = ListenActivity{}
	state, err := apply(t, act, act.NewState(), "queue.add", map[string]any{
		"title": "Song A", "url": "https://example.com/a.mp3", "duration": 200,
	}, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	state, err = apply(t, act, state, "pause", nil, 15_000)
	if err != nil {
		t.Fatal(err)
	}
	state, err = apply(t, act, state, "seek", map[string]any{"position": 30}, 20_000)
	if err != nil {
		t.Fatal(err)
	}
	st := state.(*ListenState)
	if st.Playback.Status != StatusPaused || st.Playback.Anchor.Rate != 0 {
		t.Fatalf("paused listen seek: %+v", st.Playback)
	}
	if got := st.Playback.Anchor.Target(99_000); got != 30 {
		t.Fatalf("paused listen seek target drifted to %v, want 30", got)
	}
}

func TestListenPlayModes(t *testing.T) {
	var act Activity = ListenActivity{}
	state := act.NewState()
	if got := state.(*ListenState).Mode; got != ListenModeList {
		t.Fatalf("default mode = %q, want list", got)
	}
	next, err := apply(t, act, state, "queue.add", map[string]any{
		"title": "Song A", "url": "https://example.com/a.mp3", "duration": 100,
	}, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	next, err = apply(t, act, state, "queue.add", map[string]any{
		"title": "Song B", "url": "https://example.com/b.mp3", "duration": 100,
	}, 11_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st := state.(*ListenState)
	trackA := st.Queue[0].ID

	// Repeat-one mode keeps the current index and restarts it.
	next, err = apply(t, act, state, "mode.set", map[string]any{"mode": "one"}, 12_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	next, err = apply(t, act, state, "track.ended", map[string]any{"trackId": trackA}, 20_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	st = state.(*ListenState)
	if st.Mode != ListenModeOne || st.CurrentIndex != 0 || st.Playback.Status != StatusPlaying || st.Playback.Anchor.ServerTime != 20_000 {
		t.Fatalf("repeat-one ended: %+v", st)
	}

	// Shuffle picks a different track when more than one exists.
	next, err = apply(t, act, state, "mode.set", map[string]any{"mode": "shuffle"}, 21_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	next, err = apply(t, act, state, "track.ended", map[string]any{"trackId": trackA}, 22_000)
	if err != nil {
		t.Fatal(err)
	}
	st = next.(*ListenState)
	if st.Mode != ListenModeShuffle || st.CurrentIndex != 1 || st.Playback.Status != StatusPlaying {
		t.Fatalf("shuffle ended: %+v", st)
	}

	// List-loop wraps from the last track back to index 0.
	state = next
	next, err = apply(t, act, state, "mode.set", map[string]any{"mode": "list"}, 23_000)
	if err != nil {
		t.Fatal(err)
	}
	state = next
	next, err = apply(t, act, state, "track.ended", map[string]any{"trackId": st.Queue[1].ID}, 24_000)
	if err != nil {
		t.Fatal(err)
	}
	st = next.(*ListenState)
	if st.Mode != ListenModeList || st.CurrentIndex != 0 || st.Playback.Status != StatusPlaying {
		t.Fatalf("list-loop ended: %+v", st)
	}

	if _, err := apply(t, act, state, "mode.set", map[string]any{"mode": "bogus"}, 25_000); err == nil {
		t.Fatal("invalid mode should fail")
	} else {
		assertUserErr(t, err, "invalid_mode")
	}
}
