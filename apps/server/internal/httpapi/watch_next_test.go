package httpapi

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"sharethefun/server/internal/db"
)

func strPtr(v string) *string { return &v }
func i64Ptr(v int64) *int64   { return &v }

func watchItem(name, category, mediaType, url string, parent *uuid.UUID) db.RoomFile {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	return db.RoomFile{
		ID:        uuid.New(),
		Kind:      "item",
		Name:      name,
		Category:  category,
		MediaType: strPtr(mediaType),
		Url:       strPtr(url),
		ParentID:  parent,
		CreatedAt: base,
	}
}

func TestNaturalCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"第1集", "第2集", -1},
		{"第2集", "第10集", -1},
		{"第10集", "第2集", 1},
		{"Episode 2", "episode 10", -1},
		{"ABC", "abd", -1},
		{"abc", "ABC", 0},
		// Leading zeros are ignored numerically; equal values tie on segments.
		{"第2集", "第02集", 0},
		{"第02集", "第10集", -1},
		{"", "a", -1},
		{"同名", "同名", 0},
	}
	for _, tc := range cases {
		got := naturalCompare(tc.a, tc.b)
		if (got < 0) != (tc.want < 0) || (got > 0) != (tc.want > 0) {
			t.Errorf("naturalCompare(%q, %q) = %d, want sign of %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestNextWatchSiblingOrderingAndEnd(t *testing.T) {
	parent := uuid.New()
	otherParent := uuid.New()
	ep1 := watchItem("第1集", "watch", "vod", "https://example.com/1.mp4", &parent)
	ep2 := watchItem("第2集", "watch", "vod", "https://example.com/2.mp4", &parent)
	ep10 := watchItem("第10集", "watch", "vod", "https://example.com/10.mp4", &parent)
	ep11 := watchItem("第11集", "watch", "vod", "https://example.com/11.mp4", &parent)
	// Excluded entries in the same folder.
	folder := db.RoomFile{ID: uuid.New(), Kind: "folder", Name: "第3集", Category: "watch", ParentID: &parent, CreatedAt: ep1.CreatedAt}
	live := watchItem("第4集", "watch", "live", "https://example.com/live.m3u8", &parent)
	audio := watchItem("第5集", "watch", "audio", "https://example.com/a.mp3", &parent)
	lyric := watchItem("第6集", "watch", "lyric", "https://example.com/a.lrc", &parent)
	listen := watchItem("第7集", "listen", "vod", "https://example.com/7.mp4", &parent)
	noURL := watchItem("第8集", "watch", "vod", "", &parent)
	badURL := watchItem("第8集B", "watch", "vod", "not a url", &parent)
	badMediaType := watchItem("第8集C", "watch", "video", "https://example.com/v.mp4", &parent)
	// Nested folder child and root sibling must not join this folder's order.
	nested := watchItem("第0集", "watch", "vod", "https://example.com/0.mp4", &otherParent)
	root := watchItem("第9集", "watch", "vod", "https://example.com/9.mp4", nil)
	// Invalid source metadata is skipped.
	badBili := watchItem("第12集", "watch", "vod", "https://www.bilibili.com/video/BV1xx411c7mD", &parent)
	badBili.Source = "bilibili"
	badHongguo := watchItem("第13集", "watch", "vod", "https://www.hongguo.com/drama/x?episode=1", &parent)
	badHongguo.Source = "hongguo"
	badHongguo.HongguoDramaID = strPtr("hg-1") // missing episode id

	all := []db.RoomFile{ep10, folder, live, ep2, audio, lyric, listen, noURL, badURL, badMediaType, ep11, nested, ep1, root, badBili, badHongguo}

	next := nextWatchSibling(all, ep1)
	if next == nil || next.ID != ep2.ID {
		t.Fatalf("after 第1集 = %+v, want 第2集", next)
	}
	next = nextWatchSibling(all, ep2)
	if next == nil || next.ID != ep10.ID {
		t.Fatalf("after 第2集 = %+v, want 第10集", next)
	}
	next = nextWatchSibling(all, ep10)
	if next == nil || next.ID != ep11.ID {
		t.Fatalf("after 第10集 = %+v, want 第11集", next)
	}
	if next := nextWatchSibling(all, ep11); next != nil {
		t.Fatalf("after last = %+v, want nil", next)
	}
}

func TestNextWatchSiblingRootFolderAndTies(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mk := func(name string, createdAt time.Time, id uuid.UUID) db.RoomFile {
		f := watchItem(name, "watch", "vod", "https://example.com/x.mp4", nil)
		f.CreatedAt = createdAt
		f.ID = id
		return f
	}
	id1 := uuid.MustParse("00000000-0000-0000-0000-000000000001")
	id2 := uuid.MustParse("00000000-0000-0000-0000-000000000002")
	id3 := uuid.MustParse("00000000-0000-0000-0000-000000000003")
	// Same natural name: ties are ordered by file id ascending, not created_at.
	first := mk("同名", base, id2)
	second := mk("同名", base.Add(time.Hour), id1)
	third := mk("同名", base.Add(-time.Hour), id3)
	other := mk("不同名", base, uuid.New())
	sub := watchItem("子目录", "watch", "vod", "https://example.com/sub.mp4", &first.ID)

	all := []db.RoomFile{third, first, sub, other, second}
	next := nextWatchSibling(all, second)
	if next == nil || next.ID != first.ID {
		t.Fatalf("tie after id1 = %+v, want id2 %s", next, first.ID)
	}
	next = nextWatchSibling(all, first)
	if next == nil || next.ID != third.ID {
		t.Fatalf("tie after id2 = %+v, want id3 %s", next, third.ID)
	}
	if next := nextWatchSibling(all, third); next != nil {
		t.Fatalf("after last tie = %+v, want nil", next)
	}
}

func TestWatchNextSourceFromFile(t *testing.T) {
	file := watchItem("红果第1集", "watch", "vod", "https://www.hongguo.com/drama/hg-1?episode=ep-1", nil)
	file.Source = "hongguo"
	file.HongguoDramaID = strPtr("hg-1")
	file.HongguoEpisodeID = strPtr("ep-1")
	file.Duration = 150

	src := watchNextSourceFromFile(file)
	if src.FileID != file.ID.String() || src.URL != *file.Url || src.Title != file.Name || src.Duration != 150 ||
		src.Source != "hongguo" || src.HongguoDramaID != "hg-1" || src.HongguoEpisodeID != "ep-1" {
		t.Fatalf("hongguo source = %+v", src)
	}

	bili := watchItem("B 站视频", "watch", "vod", "https://www.bilibili.com/video/BV1xx411c7mD", nil)
	bili.Source = "bilibili"
	bili.Bvid = strPtr("BV1xx411c7mD")
	bili.Cid = i64Ptr(12345)
	bili.StorageKind = strPtr("jellyfin")
	bili.Direct = true
	src = watchNextSourceFromFile(bili)
	if src.Source != "bilibili" || src.BVid != "BV1xx411c7mD" || src.Cid != 12345 || src.StorageType != "jellyfin" || !src.Direct {
		t.Fatalf("bilibili source = %+v", src)
	}

	storage := watchItem("云盘视频", "watch", "vod", "/api/v1/rooms/ABC/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=a.mp4", nil)
	storage.Source = "storage"
	storage.StorageKind = strPtr("emby")
	src = watchNextSourceFromFile(storage)
	if src.Source != "" || src.StorageType != "emby" || src.URL != *storage.Url {
		t.Fatalf("storage source = %+v", src)
	}
	// Non-media-server storage keeps no storageType and remains a candidate.
	minio := watchItem("MinIO 视频", "watch", "vod", "/api/v1/rooms/ABC/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=b.mp4", nil)
	minio.Source = "storage"
	minio.StorageKind = strPtr("minio")
	src = watchNextSourceFromFile(minio)
	if src.Source != "" || src.StorageType != "" {
		t.Fatalf("minio source = %+v", src)
	}
	if !isPlayableWatchSibling(minio, nil) {
		t.Fatal("minio storage video should be an auto-next candidate")
	}
	// Hongguo entries always force direct=false for auto-next.
	hongguoDirect := file
	hongguoDirect.Direct = true
	if src := watchNextSourceFromFile(hongguoDirect); src.Direct {
		t.Fatalf("hongguo auto-next source must be non-direct: %+v", src)
	}

	plain := watchItem("普通视频", "watch", "vod", "/api/v1/relay/abc.mp4", nil)
	plain.Source = "url"
	src = watchNextSourceFromFile(plain)
	if src.Source != "" || src.URL != "/api/v1/relay/abc.mp4" {
		t.Fatalf("plain source = %+v", src)
	}
}
