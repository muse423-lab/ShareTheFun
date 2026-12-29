package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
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

type filesFakeRow struct {
	scan func(dest ...any) error
}

func (r filesFakeRow) Scan(dest ...any) error { return r.scan(dest...) }

type filesFakeDB struct {
	roomID            uuid.UUID
	childCount        int32
	childCountQueries int
	folderCreates     int
	itemCreates       int
	lastFolderCat     string
}

func (f *filesFakeDB) Exec(context.Context, string, ...interface{}) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, errors.New("filesFakeDB: unexpected Exec")
}

func (f *filesFakeDB) Query(context.Context, string, ...interface{}) (pgx.Rows, error) {
	return nil, errors.New("filesFakeDB: unexpected Query")
}

func (f *filesFakeDB) QueryRow(_ context.Context, query string, args ...interface{}) pgx.Row {
	switch {
	case strings.Contains(query, "-- name: GetRoomByCode :one"):
		return filesFakeRow{scan: func(dest ...any) error {
			if err := zeroScanDest(dest...); err != nil {
				return err
			}
			*dest[0].(*uuid.UUID) = f.roomID
			*dest[1].(*string) = "ABC234"
			return nil
		}}
	case strings.Contains(query, "-- name: GetRoomMember :one"):
		return filesFakeRow{scan: func(dest ...any) error {
			if err := zeroScanDest(dest...); err != nil {
				return err
			}
			*dest[2].(*string) = "owner"
			return nil
		}}
	case strings.Contains(query, "-- name: CountRoomFileChildren :one"):
		f.childCountQueries++
		return filesFakeRow{scan: func(dest ...any) error {
			if err := zeroScanDest(dest...); err != nil {
				return err
			}
			*dest[0].(*int32) = f.childCount
			return nil
		}}
	case strings.Contains(query, "-- name: CreateRoomFolder :one"):
		f.folderCreates++
		if len(args) > 3 {
			if category, ok := args[3].(string); ok {
				f.lastFolderCat = category
			}
		}
		return filesFakeRow{scan: func(dest ...any) error {
			return zeroScanDest(dest...)
		}}
	case strings.Contains(query, "-- name: CreateRoomItem :one"):
		f.itemCreates++
		return filesFakeRow{scan: func(dest ...any) error {
			return zeroScanDest(dest...)
		}}
	default:
		return filesFakeRow{scan: func(...any) error {
			return fmt.Errorf("filesFakeDB: unexpected QueryRow: %s", query)
		}}
	}
}

func zeroScanDest(dest ...any) error {
	for _, d := range dest {
		v := reflect.ValueOf(d)
		if v.Kind() != reflect.Ptr || v.IsNil() {
			return fmt.Errorf("invalid scan destination %T", d)
		}
		v.Elem().Set(reflect.Zero(v.Elem().Type()))
	}
	return nil
}

func callRoomFileCreateHandler(t *testing.T, handler func(*gin.Context), body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/v1/rooms/ABC234/files", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Params = gin.Params{{Key: "code", Value: "ABC234"}}
	c.Set(ctxUserKey, authedUser{ID: uuid.MustParse("11111111-1111-1111-1111-111111111111"), Username: "owner"})
	handler(c)
	return w
}

func TestListenDirectoryAllowsMoreThan500Entries(t *testing.T) {
	fake := &filesFakeDB{
		roomID:     uuid.MustParse("22222222-2222-2222-2222-222222222222"),
		childCount: 500, // Old limit would reject creating anything else.
	}
	s := &Server{queries: db.New(fake), log: slog.Default()}

	t.Run("folder", func(t *testing.T) {
		w := callRoomFileCreateHandler(t, s.handleCreateRoomFolder,
			`{"name":"歌单","category":"listen"}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("status = %d body = %s", w.Code, w.Body.String())
		}
		if fake.folderCreates != 1 || fake.lastFolderCat != libraryCategoryListen {
			t.Fatalf("folder creates = %d category = %q", fake.folderCreates, fake.lastFolderCat)
		}
		if fake.childCountQueries != 0 {
			t.Fatalf("handler must not count directory children, got %d count queries", fake.childCountQueries)
		}
	})

	t.Run("item", func(t *testing.T) {
		w := callRoomFileCreateHandler(t, s.handleCreateRoomItem,
			`{"name":"歌曲","mediaType":"audio","source":"url","url":"https://example.com/song.mp3","duration":120}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("status = %d body = %s", w.Code, w.Body.String())
		}
		if fake.itemCreates != 1 {
			t.Fatalf("item creates = %d", fake.itemCreates)
		}
		if fake.childCountQueries != 0 {
			t.Fatalf("handler must not count directory children, got %d count queries", fake.childCountQueries)
		}
	})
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

func TestSortRoomFilesUnifiedOrderingSpec(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mk := func(kind, name string, createdAt time.Time, id uuid.UUID) db.RoomFile {
		return db.RoomFile{
			ID:        id,
			RoomID:    uuid.MustParse("10000000-0000-0000-0000-000000000000"),
			Kind:      kind,
			Name:      name,
			Category:  "watch",
			CreatedAt: createdAt,
		}
	}
	nextID := 0
	entry := func(kind, name string) db.RoomFile {
		nextID++
		id := uuid.MustParse(fmt.Sprintf("20000000-0000-0000-0000-%012d", nextID))
		return mk(kind, name, base, id)
	}
	folder := func(name string) db.RoomFile { return entry("folder", name) }
	item := func(name string) db.RoomFile { return entry("item", name) }

	scenarios := []struct {
		name    string
		entries []db.RoomFile
		want    []string
	}{
		{
			name: "中文集数",
			entries: []db.RoomFile{
				item("第10集"), item("第2集"), item("第1集"), item("第11集"),
			},
			want: []string{"第1集", "第2集", "第10集", "第11集"},
		},
		{
			name: "有集数在前",
			entries: []db.RoomFile{
				item("第10集"), item("花絮 10"), item("第2集"),
				item("花絮 2"), item("第1集"), item("花絮"),
			},
			want: []string{"第1集", "第2集", "第10集", "花絮", "花絮 2", "花絮 10"},
		},
		{
			name: "中文数字与话",
			entries: []db.RoomFile{
				item("第十集"), item("第二话"), item("第一集"),
			},
			want: []string{"第一集", "第二话", "第十集"},
		},
		{
			name: "季+集",
			entries: []db.RoomFile{
				item("S02E01"), item("S01E10"), item("S01E02"), item("S01E01"),
			},
			want: []string{"S01E01", "S01E02", "S01E10", "S02E01"},
		},
		{
			name:    "EP/E",
			entries: []db.RoomFile{item("EP10"), item("ep2"), item("E01")},
			want:    []string{"E01", "ep2", "EP10"},
		},
		{
			name: "开头编号",
			entries: []db.RoomFile{
				item("10 曲目"), item("2 曲目"), item("01 曲目"),
			},
			want: []string{"01 曲目", "2 曲目", "10 曲目"},
		},
		{
			name: "跨模式",
			entries: []db.RoomFile{
				item("第2集"), item("EP03"), item("S01E04"), item("05 终章"),
			},
			want: []string{"第2集", "EP03", "S01E04", "05 终章"},
		},
		{
			name: "误识别排除",
			entries: []db.RoomFile{
				item("第10集"), item("第2季"), item("720p"), item("1080p"), item("2024 年度"),
			},
			want: []string{"第10集", "720p", "1080p", "2024 年度", "第2季"},
		},
		{
			name: "文件夹优先",
			entries: []db.RoomFile{
				folder("第10集"), folder("第2集"), item("第1集"),
			},
			want: []string{"第2集", "第10集", "第1集"},
		},
		{
			name: "名称首尾空白在解析前去除",
			entries: []db.RoomFile{
				item("  第10集  "), item(" 第2集 "), item("第1集"),
			},
			want: []string{"第1集", " 第2集 ", "  第10集  "},
		},
	}
	for _, tc := range scenarios {
		t.Run(tc.name, func(t *testing.T) {
			got := append([]db.RoomFile(nil), tc.entries...)
			sortRoomFiles(got)
			names := make([]string, len(got))
			for i, f := range got {
				names[i] = f.Name
			}
			if !reflect.DeepEqual(names, tc.want) {
				t.Fatalf("sortRoomFiles = %v, want %v", names, tc.want)
			}
			reversed := make([]db.RoomFile, len(tc.entries))
			for i := range tc.entries {
				reversed[i] = tc.entries[len(tc.entries)-1-i]
			}
			sortRoomFiles(reversed)
			revNames := make([]string, len(reversed))
			for i, f := range reversed {
				revNames[i] = f.Name
			}
			if !reflect.DeepEqual(revNames, tc.want) {
				t.Fatalf("sortRoomFiles reversed = %v, want %v", revNames, tc.want)
			}
		})
	}

	// SO-08: same episode key sorts by natural name, then created_at, then id.
	tieID1 := uuid.MustParse("00000000-0000-0000-0000-000000000010")
	tieID2 := uuid.MustParse("00000000-0000-0000-0000-000000000020")
	tieID3 := uuid.MustParse("00000000-0000-0000-0000-000000000030")
	ep02 := mk("item", "EP02", base.Add(3*time.Hour), tieID3)
	di2Late := mk("item", "第2集", base.Add(2*time.Hour), tieID1)
	di02Early := mk("item", "第02集", base.Add(time.Hour), tieID2)
	tieEntries := []db.RoomFile{di2Late, ep02, di02Early}
	sortRoomFiles(tieEntries)
	if got := []string{tieEntries[0].Name, tieEntries[1].Name, tieEntries[2].Name}; !reflect.DeepEqual(got, []string{"EP02", "第02集", "第2集"}) {
		t.Fatalf("tie-breaker order = %v", got)
	}

	sameTimeName := mk("item", "同名", base, tieID1)
	sameTimeLaterID := mk("item", "同名", base, tieID2)
	idTie := []db.RoomFile{sameTimeLaterID, sameTimeName}
	sortRoomFiles(idTie)
	if idTie[0].ID != tieID1 || idTie[1].ID != tieID2 {
		t.Fatalf("id tie-breaker order = %s, %s", idTie[0].ID, idTie[1].ID)
	}
}
