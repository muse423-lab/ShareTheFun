package activity

import (
	"fmt"
	"testing"
)

func listenTrackInputs(n int) []trackInput {
	tracks := make([]trackInput, n)
	for i := range tracks {
		tracks[i] = trackInput{
			FileID:   fmt.Sprintf("file-%d", i),
			Title:    fmt.Sprintf("Song %d", i),
			URL:      fmt.Sprintf("https://example.com/song-%d.mp3", i),
			Duration: 120,
		}
	}
	return tracks
}

func listenStateWithTracks(n int) *ListenState {
	queue := make([]Track, n)
	for i := range queue {
		queue[i] = Track{
			ID:       fmt.Sprintf("id-%d", i),
			Title:    fmt.Sprintf("Song %d", i),
			URL:      fmt.Sprintf("https://example.com/%d.mp3", i),
			Duration: 120,
			AddedBy:  "alice",
		}
	}
	return &ListenState{
		Queue:        queue,
		CurrentIndex: 0,
		Playback:     playingAt(0, 10_000),
		Mode:         ListenModeList,
	}
}

func TestListenQueueAddBeyond200(t *testing.T) {
	var act Activity = ListenActivity{}
	state := listenStateWithTracks(200)

	next, err := apply(t, act, state, "queue.add", map[string]any{
		"title": "Song 200", "artist": "Artist", "url": "https://example.com/song-200.mp3", "duration": 60,
	}, 11_000)
	if err != nil {
		t.Fatalf("queue.add beyond 200: %v", err)
	}
	st := next.(*ListenState)
	if len(st.Queue) != 201 {
		t.Fatalf("queue length = %d, want 201", len(st.Queue))
	}
	last := st.Queue[200]
	if last.Title != "Song 200" || last.Artist != "Artist" || last.Duration != 60 || last.AddedBy != "alice" {
		t.Fatalf("appended track = %+v", last)
	}
	if st.CurrentIndex != 0 || st.Playback.Status != StatusPlaying ||
		st.Playback.Anchor.ServerTime != 10_000 || st.Playback.Anchor.Pos != 0 {
		t.Fatalf("adding beyond 200 must not restart playback: index=%d playback=%+v", st.CurrentIndex, st.Playback)
	}

	// Validation still applies when the queue is over the old limit.
	if _, err := apply(t, act, st, "queue.add", map[string]any{
		"title": "", "url": "https://example.com/bad.mp3",
	}, 12_000); err == nil {
		t.Fatal("empty title should fail")
	} else {
		assertUserErr(t, err, "invalid_title")
	}
}

func TestListenPlayNowBeyond200(t *testing.T) {
	var act Activity = ListenActivity{}
	state := listenStateWithTracks(200)

	next, err := apply(t, act, state, "playNow", map[string]any{
		"title": "Song 200", "url": "https://example.com/song-200.mp3", "duration": 60,
	}, 12_000)
	if err != nil {
		t.Fatalf("playNow beyond 200: %v", err)
	}
	st := next.(*ListenState)
	if len(st.Queue) != 201 || st.CurrentIndex != 200 || st.Queue[200].Title != "Song 200" {
		t.Fatalf("after playNow beyond 200: len=%d index=%d last=%+v", len(st.Queue), st.CurrentIndex, st.Queue[len(st.Queue)-1])
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.Pos != 0 || st.Playback.Anchor.ServerTime != 12_000 {
		t.Fatalf("playNow beyond 200 playback = %+v", st.Playback)
	}

	// Existing tracks are still switched to in place without duplication.
	next, err = apply(t, act, st, "playNow", map[string]any{
		"title": "Song 0", "url": "https://example.com/0.mp3", "duration": 120,
	}, 15_000)
	if err != nil {
		t.Fatalf("playNow existing beyond 200: %v", err)
	}
	st = next.(*ListenState)
	if len(st.Queue) != 201 || st.CurrentIndex != 0 {
		t.Fatalf("playNow existing duplicated or wrong index: len=%d index=%d", len(st.Queue), st.CurrentIndex)
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.ServerTime != 15_000 {
		t.Fatalf("playNow existing playback = %+v", st.Playback)
	}
}

func TestListenPlayFolderBeyond200(t *testing.T) {
	var act Activity = ListenActivity{}
	tracks := listenTrackInputs(250)

	next, err := apply(t, act, act.NewState(), "playFolder", map[string]any{
		"folderId": "folder-1", "folderName": "歌单", "startFileId": "file-123", "tracks": tracks,
	}, 20_000)
	if err != nil {
		t.Fatalf("playFolder with 250 tracks: %v", err)
	}
	st := next.(*ListenState)
	if len(st.Queue) != 250 || st.CurrentIndex != 123 {
		t.Fatalf("after playFolder: len=%d index=%d", len(st.Queue), st.CurrentIndex)
	}
	if st.Queue[123].FileID != "file-123" || st.Queue[249].Title != "Song 249" {
		t.Fatalf("tracks not applied in order: first=%+v last=%+v", st.Queue[123], st.Queue[249])
	}
	if st.FolderID != "folder-1" || st.Playback.Status != StatusPlaying || st.Playback.Anchor.ServerTime != 20_000 {
		t.Fatalf("folder state = %q playback=%+v", st.FolderID, st.Playback)
	}

	// Empty playlists and invalid tracks are still rejected.
	if _, err := apply(t, act, act.NewState(), "playFolder", map[string]any{
		"folderId": "folder-1", "tracks": []trackInput{},
	}, 21_000); err == nil {
		t.Fatal("empty playlist should fail")
	} else {
		assertUserErr(t, err, "empty_playlist")
	}
	badTracks := listenTrackInputs(1)
	badTracks[0].URL = "ftp://example.com/bad.mp3"
	if _, err := apply(t, act, act.NewState(), "playFolder", map[string]any{
		"folderId": "folder-1", "tracks": badTracks,
	}, 21_000); err == nil {
		t.Fatal("invalid track url should fail")
	} else {
		assertUserErr(t, err, "invalid_url")
	}
}

func TestListenQueueSyncBeyond200(t *testing.T) {
	var act Activity = ListenActivity{}
	initial := listenTrackInputs(201)
	state, err := apply(t, act, act.NewState(), "playFolder", map[string]any{
		"folderId": "folder-1", "folderName": "歌单", "startFileId": "file-150", "tracks": initial,
	}, 30_000)
	if err != nil {
		t.Fatalf("setup playFolder: %v", err)
	}
	st := state.(*ListenState)
	currentID := st.Queue[st.CurrentIndex].ID
	if len(st.Queue) != 201 || st.CurrentIndex != 150 {
		t.Fatalf("setup state: len=%d index=%d", len(st.Queue), st.CurrentIndex)
	}

	next, err := apply(t, act, state, "queue.sync", map[string]any{
		"folderId": "folder-1", "folderName": "歌单", "tracks": listenTrackInputs(250),
	}, 31_000)
	if err != nil {
		t.Fatalf("queue.sync with 250 tracks: %v", err)
	}
	st = next.(*ListenState)
	if len(st.Queue) != 250 || st.CurrentIndex != 150 {
		t.Fatalf("after queue.sync: len=%d index=%d", len(st.Queue), st.CurrentIndex)
	}
	if st.Queue[150].FileID != "file-150" || st.Queue[150].ID != currentID {
		t.Fatalf("current track not preserved: %+v want id %s", st.Queue[150], currentID)
	}
	if st.Playback.Status != StatusPlaying || st.Playback.Anchor.ServerTime != 30_000 {
		t.Fatalf("queue.sync must preserve playback position: %+v", st.Playback)
	}

	// An invalid track still fails before replacing the queue.
	badTracks := listenTrackInputs(1)
	badTracks[0].Title = ""
	if _, err := apply(t, act, st, "queue.sync", map[string]any{
		"folderId": "folder-1", "tracks": badTracks,
	}, 32_000); err == nil {
		t.Fatal("invalid track title should fail")
	} else {
		assertUserErr(t, err, "invalid_title")
	}
}
