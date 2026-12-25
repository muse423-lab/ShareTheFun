package httpapi

import (
	"strings"
	"testing"

	"sharethefun/server/internal/api"
)

func strp(v string) *string { return &v }
func boolp(v bool) *bool    { return &v }

func TestNormalizeHongguoItemSource(t *testing.T) {
	t.Run("canonical url generated when empty", func(t *testing.T) {
		drama, episode, mediaURL, code, msg := normalizeHongguoItemSource(api.RoomItemCreateRequest{
			Name:             "重生之都市神医 第1集",
			MediaType:        "vod",
			Url:              "",
			HongguoDramaId:   strp(" hg-1001 "),
			HongguoEpisodeId: strp("hg-1001-ep-1"),
		}, "vod")
		if code != "" || msg != "" {
			t.Fatalf("unexpected error %s: %s", code, msg)
		}
		if drama != "hg-1001" || episode != "hg-1001-ep-1" ||
			mediaURL != "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-1" {
			t.Fatalf("normalized = %q %q %q", drama, episode, mediaURL)
		}
	})

	t.Run("input url is ignored and canonical url generated", func(t *testing.T) {
		for _, inputURL := range []string{
			"https://www.hongguo.com/drama/hg-1001?episode=ep-2",
			"https://media.hongguo.mock/drama/hg-1001/hg-1001-ep-2.m3u8",
		} {
			_, _, mediaURL, code, msg := normalizeHongguoItemSource(api.RoomItemCreateRequest{
				Url:              inputURL,
				Direct:           boolp(false),
				HongguoDramaId:   strp("hg-1001"),
				HongguoEpisodeId: strp("ep-2"),
			}, "vod")
			if code != "" || msg != "" {
				t.Fatalf("input url %q: unexpected error %s: %s", inputURL, code, msg)
			}
			if mediaURL != "https://www.hongguo.com/drama/hg-1001?episode=ep-2" {
				t.Fatalf("input url %q produced %q, want canonical page url", inputURL, mediaURL)
			}
		}
	})

	cases := []struct {
		name      string
		req       api.RoomItemCreateRequest
		mediaType string
		wantCode  string
	}{
		{"non vod", api.RoomItemCreateRequest{HongguoDramaId: strp("hg-1"), HongguoEpisodeId: strp("ep-1")}, "live", "invalid_media_type"},
		{"direct true", api.RoomItemCreateRequest{Direct: boolp(true), HongguoDramaId: strp("hg-1"), HongguoEpisodeId: strp("ep-1")}, "vod", "invalid_input"},
		{"missing drama", api.RoomItemCreateRequest{HongguoEpisodeId: strp("ep-1")}, "vod", "invalid_hongguo"},
		{"missing episode", api.RoomItemCreateRequest{HongguoDramaId: strp("hg-1")}, "vod", "invalid_hongguo"},
		{"bad chars", api.RoomItemCreateRequest{HongguoDramaId: strp("bad id"), HongguoEpisodeId: strp("ep-1")}, "vod", "invalid_hongguo"},
		{"too long", api.RoomItemCreateRequest{HongguoDramaId: strp(strings.Repeat("a", 65)), HongguoEpisodeId: strp("ep-1")}, "vod", "invalid_hongguo"},
		{"relay prefix", api.RoomItemCreateRequest{Url: "/api/v1/relay/abc.mp4", HongguoDramaId: strp("hg-1"), HongguoEpisodeId: strp("ep-1")}, "vod", "invalid_url"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, _, code, msg := normalizeHongguoItemSource(tc.req, tc.mediaType)
			if code != tc.wantCode || msg == "" {
				t.Fatalf("code=%q msg=%q, want %q", code, msg, tc.wantCode)
			}
		})
	}
}

func TestListenDirectoryFull(t *testing.T) {
	cases := []struct {
		children int32
		full     bool
	}{
		{0, false},
		{1, false},
		{499, false},
		{500, true},
		{501, true},
	}
	for _, tc := range cases {
		if got := listenDirectoryFull(tc.children); got != tc.full {
			t.Errorf("listenDirectoryFull(%d) = %v, want %v", tc.children, got, tc.full)
		}
	}
}

func TestRelayFileID(t *testing.T) {
	cases := []struct {
		url string
		id  string
		ok  bool
	}{
		{"/api/v1/relay/1234.mp3", "1234", true},
		{"/api/v1/relay/abc-def.lrc?x=1", "abc-def", true},
		{"/api/v1/relay/abc", "abc", true},
		{"/api/v1/relay/", "", false},
		{"/api/v1/relay/sub/abc.mp3", "", false},
		{"https://example.com/a.mp3", "", false},
		{"", "", false},
	}
	for _, tc := range cases {
		id, ok := relayFileID(tc.url)
		if id != tc.id || ok != tc.ok {
			t.Errorf("relayFileID(%q) = (%q, %v), want (%q, %v)", tc.url, id, ok, tc.id, tc.ok)
		}
	}
}
