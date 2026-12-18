package bilibili

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseLiveRoom(t *testing.T) {
	cases := []struct {
		in string
		id int64
		ok bool
	}{
		{"https://live.bilibili.com/737374", 737374, true},
		{"https://live.bilibili.com/blanc/737374?liteVersion=true", 737374, true},
		{"https://live.bilibili.com/h5/737374", 737374, true},
		{"737374", 737374, true},
		{"BV1tqsa6eEPs", 0, false},
		{"https://www.bilibili.com/video/BV1tqsa6eEPs", 0, false},
	}
	for _, tc := range cases {
		id, ok := ParseLiveRoom(tc.in)
		if id != tc.id || ok != tc.ok {
			t.Fatalf("ParseLiveRoom(%q) = %d,%v want %d,%v", tc.in, id, ok, tc.id, tc.ok)
		}
	}
}

func TestResolveLiveAndPlay(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/room/v1/Room/room_init", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("id") == "1" {
			_, _ = w.Write([]byte(`{"code":0,"data":{"room_id":1,"uid":2,"live_status":0}}`))
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{"room_id":737374,"short_id":0,"uid":3659194,"live_status":1}}`))
	})
	mux.HandleFunc("/room/v1/Room/get_info", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":0,"data":{"room_id":737374,"title":"测试直播","user_cover":"http://img/cover.jpg","parent_area_name":"手游","online":123,"live_status":1}}`))
	})
	mux.HandleFunc("/live_user/v1/Master/info", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":0,"data":{"info":{"uname":"主播甲"}}}`))
	})
	mux.HandleFunc("/room/v1/Room/playUrl", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":0,"data":{"durl":[{"url":"https://cdn.example/live.flv?token=1"}]}}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	c := NewClient()
	c.liveBase = srv.URL
	ctx := context.Background()

	info, err := c.ResolveLive(ctx, "https://live.bilibili.com/737374")
	if err != nil {
		t.Fatal(err)
	}
	if info.RoomID != 737374 || info.Title != "测试直播" || info.Owner != "主播甲" || info.LiveStatus != 1 || info.Online != 123 || info.AreaName != "手游" {
		t.Fatalf("live info = %+v", info)
	}
	play, err := c.ResolveLivePlay(ctx, 737374, false)
	if err != nil {
		t.Fatal(err)
	}
	if play.URL != "https://cdn.example/live.flv?token=1" || play.Format != "flv" {
		t.Fatalf("live play = %+v", play)
	}
	if _, err := c.ResolveLivePlay(ctx, 1, false); !errors.Is(err, ErrLiveOffline) {
		t.Fatalf("offline err = %v", err)
	}
}
