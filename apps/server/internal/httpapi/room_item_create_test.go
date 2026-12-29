package httpapi

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/storage"
)

func TestNormalizeRoomItemBasics(t *testing.T) {
	t.Run("defaults and trims", func(t *testing.T) {
		b, err := normalizeRoomItemBasics(api.RoomItemCreateRequest{
			Name:      "  视频  ",
			MediaType: " vod ",
		})
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if b.source != librarySourceURL || b.name != "视频" || b.mediaType != libraryMediaVOD {
			t.Fatalf("basics = %+v", b)
		}
	})
	cases := []struct {
		name     string
		req      api.RoomItemCreateRequest
		wantCode string
	}{
		{"empty name", api.RoomItemCreateRequest{Name: "  ", MediaType: "vod"}, "invalid_name"},
		{"name newline", api.RoomItemCreateRequest{Name: "a\nb", MediaType: "vod"}, "invalid_name"},
		{"bad media type", api.RoomItemCreateRequest{Name: "a", MediaType: "video"}, "invalid_media_type"},
		{"bad source", api.RoomItemCreateRequest{Name: "a", MediaType: "vod", Source: strp(" yt ")}, "invalid_source"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeRoomItemBasics(tc.req)
			if err == nil || err.status != http.StatusBadRequest || err.code != tc.wantCode {
				t.Fatalf("err = %+v, want code %s", err, tc.wantCode)
			}
		})
	}
}

func TestNormalizeBilibiliItemSource(t *testing.T) {
	validBvid := "BV1xx411c7mD"
	t.Run("live default url", func(t *testing.T) {
		f, err := normalizeBilibiliItemSource(api.RoomItemCreateRequest{LiveRoomId: i64Ptr(123)}, libraryMediaLive)
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if f.bilibiliLiveID == nil || *f.bilibiliLiveID != 123 ||
			f.mediaURL != "https://live.bilibili.com/123" {
			t.Fatalf("fields = %+v", f)
		}
	})
	t.Run("vod default url", func(t *testing.T) {
		f, err := normalizeBilibiliItemSource(api.RoomItemCreateRequest{
			Bvid: strp(" " + validBvid + " "),
			Cid:  i64Ptr(456),
		}, libraryMediaVOD)
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if f.bilibiliBvid == nil || *f.bilibiliBvid != validBvid ||
			f.bilibiliCid == nil || *f.bilibiliCid != 456 ||
			f.mediaURL != "https://www.bilibili.com/video/"+validBvid {
			t.Fatalf("fields = %+v", f)
		}
	})
	cases := []struct {
		name      string
		req       api.RoomItemCreateRequest
		mediaType string
		wantCode  string
		wantMsg   string
	}{
		{"live missing id", api.RoomItemCreateRequest{}, libraryMediaLive, "invalid_bilibili", "缺少 B 站直播间信息"},
		{"live relay url", api.RoomItemCreateRequest{LiveRoomId: i64Ptr(1), Url: "/api/v1/relay/x.m3u8"}, libraryMediaLive, "invalid_url", "B 站直播链接格式不正确"},
		{"vod missing info", api.RoomItemCreateRequest{}, libraryMediaVOD, "invalid_bilibili", "缺少 B 站视频信息"},
		{"vod bad bvid", api.RoomItemCreateRequest{Bvid: strp("bad"), Cid: i64Ptr(1)}, libraryMediaVOD, "invalid_bilibili", "B 站视频信息不正确"},
		{"vod bad cid", api.RoomItemCreateRequest{Bvid: strp(validBvid), Cid: i64Ptr(0)}, libraryMediaVOD, "invalid_bilibili", "B 站视频信息不正确"},
		{"vod relay url", api.RoomItemCreateRequest{Bvid: strp(validBvid), Cid: i64Ptr(1), Url: "/api/v1/relay/x.mp4"}, libraryMediaVOD, "invalid_url", "B 站视频链接格式不正确"},
		{"unsupported media", api.RoomItemCreateRequest{}, libraryMediaAudio, "invalid_media_type", "B 站内容只能作为视频点播或直播添加"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeBilibiliItemSource(tc.req, tc.mediaType)
			if err == nil || err.code != tc.wantCode || err.message != tc.wantMsg {
				t.Fatalf("err = %+v, want %s %q", err, tc.wantCode, tc.wantMsg)
			}
		})
	}
}

func TestNormalizeQQMusicItemSource(t *testing.T) {
	t.Run("default url and trim mid", func(t *testing.T) {
		f, err := normalizeQQMusicItemSource(api.RoomItemCreateRequest{QqMid: strp(" 0039MnYb0qxYhV ")}, libraryMediaAudio)
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if f.qqMid == nil || *f.qqMid != "0039MnYb0qxYhV" ||
			f.mediaURL != "https://y.qq.com/n/ryqq_v2/songDetail/0039MnYb0qxYhV" {
			t.Fatalf("fields = %+v", f)
		}
	})
	cases := []struct {
		name      string
		req       api.RoomItemCreateRequest
		mediaType string
		wantCode  string
		wantMsg   string
	}{
		{"wrong media type", api.RoomItemCreateRequest{QqMid: strp("0039MnYb0qxYhV")}, libraryMediaVOD, "invalid_media_type", "QQ 音乐歌曲只能作为音频添加"},
		{"missing mid", api.RoomItemCreateRequest{}, libraryMediaAudio, "invalid_qqmusic", "QQ 音乐歌曲信息不正确"},
		{"bad mid", api.RoomItemCreateRequest{QqMid: strp("short")}, libraryMediaAudio, "invalid_qqmusic", "QQ 音乐歌曲信息不正确"},
		{"relay url", api.RoomItemCreateRequest{QqMid: strp("0039MnYb0qxYhV"), Url: "/api/v1/relay/x.mp3"}, libraryMediaAudio, "invalid_url", "QQ 音乐链接格式不正确"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeQQMusicItemSource(tc.req, tc.mediaType)
			if err == nil || err.code != tc.wantCode || err.message != tc.wantMsg {
				t.Fatalf("err = %+v, want %s %q", err, tc.wantCode, tc.wantMsg)
			}
		})
	}
}

func TestNormalizeNeteaseItemSource(t *testing.T) {
	t.Run("default url", func(t *testing.T) {
		f, err := normalizeNeteaseItemSource(api.RoomItemCreateRequest{NeteaseId: i64Ptr(42)}, libraryMediaAudio)
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if f.neteaseID == nil || *f.neteaseID != 42 ||
			f.mediaURL != "https://music.163.com/song?id=42" {
			t.Fatalf("fields = %+v", f)
		}
	})
	cases := []struct {
		name      string
		req       api.RoomItemCreateRequest
		mediaType string
		wantCode  string
		wantMsg   string
	}{
		{"wrong media type", api.RoomItemCreateRequest{NeteaseId: i64Ptr(42)}, libraryMediaVOD, "invalid_media_type", "网易云歌曲只能作为音频添加"},
		{"missing id", api.RoomItemCreateRequest{}, libraryMediaAudio, "invalid_netease", "缺少网易云歌曲信息"},
		{"non-positive id", api.RoomItemCreateRequest{NeteaseId: i64Ptr(0)}, libraryMediaAudio, "invalid_netease", "缺少网易云歌曲信息"},
		{"relay url", api.RoomItemCreateRequest{NeteaseId: i64Ptr(42), Url: "/api/v1/relay/x.mp3"}, libraryMediaAudio, "invalid_url", "网易云歌曲链接格式不正确"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeNeteaseItemSource(tc.req, tc.mediaType)
			if err == nil || err.code != tc.wantCode || err.message != tc.wantMsg {
				t.Fatalf("err = %+v, want %s %q", err, tc.wantCode, tc.wantMsg)
			}
		})
	}
}

func TestNormalizeRoomItemDurationCategory(t *testing.T) {
	cases := []struct {
		name         string
		req          api.RoomItemCreateRequest
		mediaType    string
		wantDuration float64
		wantCategory string
		wantErr      bool
	}{
		{"vod keeps duration", api.RoomItemCreateRequest{Duration: 12.5}, "vod", 12.5, "watch", false},
		{"live zeroes duration", api.RoomItemCreateRequest{Duration: 99}, "live", 0, "watch", false},
		{"lyric zeroes duration and uses listen", api.RoomItemCreateRequest{Duration: 99}, "lyric", 0, "listen", false},
		{"audio listen", api.RoomItemCreateRequest{Duration: 5}, "audio", 5, "listen", false},
		{"negative duration", api.RoomItemCreateRequest{Duration: -1}, "vod", 0, "", true},
		{"too long duration", api.RoomItemCreateRequest{Duration: maxLibraryDuration + 1}, "vod", 0, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dur, category, err := normalizeRoomItemDurationCategory(tc.req, tc.mediaType)
			if tc.wantErr {
				if err == nil || err.code != "invalid_duration" {
					t.Fatalf("err = %+v, want invalid_duration", err)
				}
				return
			}
			if err != nil || dur != tc.wantDuration || category != tc.wantCategory {
				t.Fatalf("got (%v, %q, %+v), want (%v, %q)", dur, category, err, tc.wantDuration, tc.wantCategory)
			}
		})
	}
}

func TestResolveRoomItemMetadata(t *testing.T) {
	itemID := uuid.MustParse("11111111-1111-1111-1111-111111111111")
	t.Run("trims artist and album", func(t *testing.T) {
		artist, album, cover, err := resolveRoomItemMetadata(api.RoomItemCreateRequest{
			Artist: strp(" artist "),
			Album:  strp(" album "),
			Cover:  strp(" https://img.example/c.jpg "),
		}, "R1", itemID, "", libraryMediaAudio)
		if err != nil {
			t.Fatalf("unexpected error: %+v", err)
		}
		if artist == nil || *artist != "artist" || album == nil || *album != "album" ||
			cover == nil || *cover != "https://img.example/c.jpg" {
			t.Fatalf("metadata = %v %v %v", artist, album, cover)
		}
	})
	t.Run("fnos skips request cover and synthesizes audio cover", func(t *testing.T) {
		_, _, cover, err := resolveRoomItemMetadata(api.RoomItemCreateRequest{
			Cover: strp("not-a-url"),
		}, "R1", itemID, storage.KindFnos, libraryMediaVOD)
		if err != nil || cover != nil {
			t.Fatalf("fnos vod cover = %v, err = %+v; want nil", cover, err)
		}
		_, _, cover, err = resolveRoomItemMetadata(api.RoomItemCreateRequest{
			Cover: strp("not-a-url"),
		}, "R1", itemID, storage.KindFnos, libraryMediaAudio)
		wantCover := cloudCoverURL("R1", itemID)
		if err != nil || cover == nil || *cover != wantCover {
			t.Fatalf("fnos audio cover = %v, err = %+v; want %s", cover, err, wantCover)
		}
	})
	t.Run("media server audio overrides cover", func(t *testing.T) {
		_, _, cover, err := resolveRoomItemMetadata(api.RoomItemCreateRequest{
			Cover: strp("https://img.example/c.jpg"),
		}, "R1", itemID, storage.KindEmby, libraryMediaAudio)
		wantCover := cloudCoverURL("R1", itemID)
		if err != nil || cover == nil || *cover != wantCover {
			t.Fatalf("emby audio cover = %v, err = %+v; want %s", cover, err, wantCover)
		}
	})
	errorCases := []struct {
		name     string
		req      api.RoomItemCreateRequest
		wantCode string
	}{
		{"long artist", api.RoomItemCreateRequest{Artist: strp(strings.Repeat("a", 201))}, "invalid_artist"},
		{"long album", api.RoomItemCreateRequest{Album: strp(strings.Repeat("a", 201))}, "invalid_album"},
		{"bad cover", api.RoomItemCreateRequest{Cover: strp("ftp://example.com/c.jpg")}, "invalid_cover"},
	}
	for _, tc := range errorCases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, _, err := resolveRoomItemMetadata(tc.req, "R1", itemID, "", libraryMediaAudio)
			if err == nil || err.status != http.StatusBadRequest || err.code != tc.wantCode {
				t.Fatalf("err = %+v, want %s", err, tc.wantCode)
			}
		})
	}
}
