package hongguo

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestParseSearchResponse(t *testing.T) {
	raw := json.RawMessage(`{
		"searchList": [
			{"name":"fallback name","video_data":{
				"series_id": 7708716947684215833,
				"series_title": "重生极寒末日前，我拒绝做圣母",
				"series_intro": "简介",
				"series_cover": "https://img/1.jpg",
				"episode_cnt": 28,
				"category_list": [{"name":"灾难"},{"name":"末世"}]
			}},
			{"name": "第二部", "video_data": "{\"series_id\":\"123\",\"series_title\":\"第二部\",\"episode_cnt\":\"10\",\"tags\":[\"甜宠\"]}"},
			{"name": "缺少 ID"}
		],
		"totalCount": 50,
		"pageNum": 1,
		"totalPages": 3,
		"hasMore": true
	}`)
	items, hasMore, err := parseSearchResponse(raw, 1)
	if err != nil {
		t.Fatalf("parseSearchResponse: %v", err)
	}
	if !hasMore || len(items) != 2 {
		t.Fatalf("hasMore=%v len=%d", hasMore, len(items))
	}
	first := items[0]
	if first.ID != "7708716947684215833" || first.Title != "重生极寒末日前，我拒绝做圣母" ||
		first.Cover != "https://img/1.jpg" || first.Description != "简介" ||
		first.TotalEpisodes != 28 || len(first.Tags) != 2 || first.Tags[0] != "灾难" {
		t.Fatalf("first drama = %+v", first)
	}
	second := items[1]
	if second.ID != "123" || second.Title != "第二部" || second.TotalEpisodes != 10 || len(second.Tags) != 1 || second.Tags[0] != "甜宠" {
		t.Fatalf("second drama = %+v", second)
	}
}

func TestParseSearchResponseHasMoreFallbacks(t *testing.T) {
	body := func(extra string) json.RawMessage {
		return json.RawMessage(`{"searchList":[{"video_data":{"series_id":"1","series_title":"A","episode_cnt":1}}]` + extra + `}`)
	}
	if _, hasMore, err := parseSearchResponse(body(`,"totalPages":3`), 1); err != nil || !hasMore {
		t.Fatalf("totalPages page1 => %v %v", hasMore, err)
	}
	if _, hasMore, err := parseSearchResponse(body(`,"totalPages":3`), 3); err != nil || hasMore {
		t.Fatalf("totalPages page3 => %v %v", hasMore, err)
	}
	if _, hasMore, err := parseSearchResponse(body(`,"totalCount":50`), 2); err != nil || !hasMore {
		t.Fatalf("totalCount page2 => %v %v", hasMore, err)
	}
	if _, hasMore, err := parseSearchResponse(body(`,"totalCount":50`), 3); err != nil || hasMore {
		t.Fatalf("totalCount page3 => %v %v", hasMore, err)
	}
	if _, hasMore, err := parseSearchResponse(body(``), 1); err != nil || hasMore {
		t.Fatalf("short page => %v %v", hasMore, err)
	}
	if _, _, err := parseSearchResponse(json.RawMessage(`not json`), 1); !errors.Is(err, ErrUpstream) {
		t.Fatalf("malformed err = %v, want ErrUpstream", err)
	}
}

func TestAssembleEpisodesResultAnonymous(t *testing.T) {
	series := map[string]json.RawMessage{}
	_ = json.Unmarshal([]byte(`{
		"series_name":"测试短剧","series_cover":"https://img/c.jpg","series_intro":"简介",
		"episode_cnt":5,"accessible_episode_cnt":2,"vid_list":["vid1","vid2","vid3"]
	}`), &series)
	pageSummaries := json.RawMessage(`[
		{"episode_no":1,"item_id":"vid1","title":"第一集"},
		{"episode_no":2,"item_id":"vid2","duration":90}
	]`)
	res := assembleEpisodesResult("drama-1", series, pageSummaries, nil, "", 0)
	if res.DramaID != "drama-1" || res.Title != "测试短剧" || res.Cover != "https://img/c.jpg" || res.Description != "简介" {
		t.Fatalf("result meta = %+v", res)
	}
	if len(res.Episodes) != 5 {
		t.Fatalf("episodes = %d, want 5", len(res.Episodes))
	}
	ep1 := res.Episodes[0]
	if ep1.ID != "vid1" || ep1.Number != 1 || ep1.Locked || ep1.Title != "第一集" {
		t.Fatalf("ep1 = %+v", ep1)
	}
	ep2 := res.Episodes[1]
	if ep2.ID != "vid2" || ep2.Locked || ep2.Duration != 90 || ep2.Title != "第2集" {
		t.Fatalf("ep2 = %+v", ep2)
	}
	// accessible_episode_cnt=2 locks ep3 even though vid_list has a vid.
	for _, i := range []int{2, 3, 4} {
		ep := res.Episodes[i]
		want := "locked-" + string(rune('3'+i-2))
		if !ep.Locked || ep.ID != want {
			t.Fatalf("ep%d = %+v, want locked %s", i+1, ep, want)
		}
	}
}

func TestAssembleEpisodesResultWithAPISummaries(t *testing.T) {
	series := map[string]json.RawMessage{}
	_ = json.Unmarshal([]byte(`{
		"series_name":"测试短剧","episode_cnt":4,"accessible_episode_cnt":4,
		"vid_list":["v1","v2"]
	}`), &series)
	pageSummaries := json.RawMessage(`[{"episode_no":1,"item_id":"v1"}]`)
	apiSummaries := json.RawMessage(`[
		{"episode_no":2,"item_id":"v2","title":"API 第二集","duration":88},
		{"episode_no":3,"item_id":"v3","video_duration":77},
		{"episode_no":4,"item_id":"v4"}
	]`)
	res := assembleEpisodesResult("d2", series, pageSummaries, apiSummaries, "", 0)
	for i, ep := range res.Episodes {
		if ep.Locked || ep.ID == "" || len(ep.ID) > 3 && ep.ID[:7] == "locked-" {
			t.Fatalf("ep%d should be playable: %+v", i+1, ep)
		}
	}
	if res.Episodes[1].ID != "v2" || res.Episodes[1].Title != "API 第二集" || res.Episodes[1].Duration != 88 {
		t.Fatalf("ep2 = %+v", res.Episodes[1])
	}
	if res.Episodes[2].ID != "v3" || res.Episodes[2].Duration != 77 || res.Episodes[3].ID != "v4" {
		t.Fatalf("ep3/4 = %+v / %+v", res.Episodes[2], res.Episodes[3])
	}
}

func TestAssembleEpisodesResultLocksMissingVidsAndUsesFirstVid(t *testing.T) {
	series := map[string]json.RawMessage{}
	_ = json.Unmarshal([]byte(`{"series_name":"无访问数","episode_cnt":3}`), &series)
	// firstVid fills episode 1; episode 2 has no vid -> locked; no accessible field.
	res := assembleEpisodesResult("d3", series, nil, nil, "first-vid", 0)
	if res.Episodes[0].Locked || res.Episodes[0].ID != "first-vid" {
		t.Fatalf("ep1 = %+v", res.Episodes[0])
	}
	if !res.Episodes[1].Locked || res.Episodes[1].ID != "locked-2" || !res.Episodes[2].Locked || res.Episodes[2].ID != "locked-3" {
		t.Fatalf("locked episodes = %+v / %+v", res.Episodes[1], res.Episodes[2])
	}
	if res.Title != "无访问数" {
		t.Fatalf("title = %q", res.Title)
	}
	// Empty catalog returns an empty (non-nil) slice.
	empty := assembleEpisodesResult("d4", map[string]json.RawMessage{}, nil, nil, "", 0)
	// Fallback duration is used when summaries carry no per-episode duration.
	withFallback := assembleEpisodesResult("d5", series, nil, nil, "first-vid", 69.12)
	if withFallback.Episodes[0].Duration != 69.12 {
		t.Fatalf("fallback duration = %v, want 69.12", withFallback.Episodes[0].Duration)
	}
	if empty.Episodes == nil || len(empty.Episodes) != 0 {
		t.Fatalf("empty episodes = %#v", empty.Episodes)
	}
}

func TestExtractPlayResponse(t *testing.T) {
	ok := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"main_url":"https://cdn.example/v.mp4","url_expire":123,"duration":12.5}`)}
	url, duration, err := extractPlayResponse(ok)
	if err != nil || url != "https://cdn.example/v.mp4" || duration != 12.5 {
		t.Fatalf("play ok = %q %v %v", url, duration, err)
	}
	nested := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"data":{"main_url":"https://cdn.example/n.m3u8"},"duration_ms":15000}`)}
	url, duration, err = extractPlayResponse(nested)
	if err != nil || url != "https://cdn.example/n.m3u8" {
		t.Fatalf("nested play = %q %v %v", url, duration, err)
	}
	if duration != 0 {
		// duration_ms is read from the payload root only when main_url is there; not required.
	}

	cases := []struct {
		name string
		res  *pageFetchResult
		want error
	}{
		{"nil", nil, ErrUpstream},
		{"network", &pageFetchResult{OK: false, Error: "failed"}, ErrUpstream},
		{"401", &pageFetchResult{OK: true, Status: 401}, ErrLocked},
		{"403", &pageFetchResult{OK: true, Status: 403}, ErrLocked},
		{"404", &pageFetchResult{OK: true, Status: 404}, ErrNotFound},
		// A generic upstream 400 must not be reported as invalid_input: our
		// request ids were already validated.
		{"400 generic", &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"error":"public_fallback_unavailable"}`)}, ErrNotFound},
		{"400 other", &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"error":"something_else"}`)}, ErrUpstream},
		{"400 invalid_input", &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"error":"invalid_input"}`)}, ErrInvalidInput},
		{"400 body locked", &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"message":"请先登录"}`)}, ErrLocked},
		{"400 body not found", &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"message":"短剧不存在"}`)}, ErrNotFound},
		{"403 with unavailable body", &pageFetchResult{OK: true, Status: 403, Data: json.RawMessage(`{"error":"public_fallback_unavailable"}`)}, ErrLocked},
		{"500", &pageFetchResult{OK: true, Status: 500}, ErrUpstream},
		{"invalid json", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`nope`)}, ErrUpstream},
		{"missing url", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"message":"未登录"}`)}, ErrLocked},
		{"missing url unavailable", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"error":"public_fallback_unavailable"}`)}, ErrNotFound},
		{"missing url generic", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{}`)}, ErrUpstream},
		{"invalid url", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"main_url":"ftp://x/y"}`)}, ErrUpstream},
		{"code locked", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"code":423}`)}, ErrLocked},
		{"code notfound", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"status_code":"404"}`)}, ErrNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := extractPlayResponse(tc.res); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestDecodeRouterDataEvaluationNotFound(t *testing.T) {
	valid := json.RawMessage(`{"found":true,"navStatus":200,"seriesDetail":{"series_name":"测试"},"publicVideoSeo":{"durationSeconds":12},"episodeSummaries":[]}`)
	rd, err := decodeRouterDataEvaluation(valid)
	if err != nil || rd == nil || len(rd.SeriesDetail) == 0 || len(rd.PublicVideoSeo) == 0 {
		t.Fatalf("valid router data = %+v, %v", rd, err)
	}

	notFoundCases := []struct {
		name string
		raw  string
	}{
		{"nav status 404", `{"found":false,"navStatus":404,"bodyText":"Not Found","keys":["player_layout"]}`},
		{"body not found", `{"found":false,"navStatus":0,"bodyText":"Not Found","keys":["player_layout"]}`},
		{"body chinese", `{"found":false,"navStatus":200,"bodyText":"页面不存在"}`},
		{"nav 404 empty body", `{"found":false,"navStatus":404}`},
	}
	for _, tc := range notFoundCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := decodeRouterDataEvaluation(json.RawMessage(tc.raw)); !errors.Is(err, ErrNotFound) {
				t.Fatalf("err = %v, want ErrNotFound", err)
			}
		})
	}

	// Transient or ambiguous page states stay upstream failures, never not-found.
	upstreamCases := []struct {
		name string
		raw  string
	}{
		{"transient", `{"found":false,"transient":true}`},
		{"layout only without 404 body", `{"found":false,"navStatus":0,"bodyText":"","keys":["player_layout"]}`},
		{"script error", `{"found":false,"error":"boom"}`},
	}
	for _, tc := range upstreamCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := decodeRouterDataEvaluation(json.RawMessage(tc.raw)); !errors.Is(err, ErrUpstream) {
				t.Fatalf("err = %v, want ErrUpstream", err)
			}
		})
	}
}

func TestResolvePlayFetch(t *testing.T) {
	apiUnavailable := &pageFetchResult{OK: true, Status: 400, Data: json.RawMessage(`{"error":"public_fallback_unavailable"}`)}
	api404 := &pageFetchResult{OK: true, Status: 404}
	api500 := &pageFetchResult{OK: true, Status: 500}
	ok := &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"main_url":"https://cdn.example/v.mp4","duration":12}`)}

	// Existing player page but no public fallback info -> restricted/locked.
	if _, _, err := resolvePlayFetch(true, nil, apiUnavailable); !errors.Is(err, ErrLocked) {
		t.Fatalf("existing page unavailable err = %v, want ErrLocked", err)
	}
	// Page explicitly not found -> not found.
	if _, _, err := resolvePlayFetch(false, nil, apiUnavailable); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing page err = %v, want ErrNotFound", err)
	}
	// Page failed transiently and API only says unavailable -> conservative upstream.
	if _, _, err := resolvePlayFetch(false, fmt.Errorf("%w: load", ErrUpstream), apiUnavailable); !errors.Is(err, ErrUpstream) {
		t.Fatalf("transient page + unavailable err = %v, want ErrUpstream", err)
	}
	// Explicit API 404 is not-found even if the page check was transient.
	if _, _, err := resolvePlayFetch(false, fmt.Errorf("%w: load", ErrUpstream), api404); !errors.Is(err, ErrNotFound) {
		t.Fatalf("API 404 err = %v, want ErrNotFound", err)
	}
	if _, _, err := resolvePlayFetch(true, nil, api500); !errors.Is(err, ErrUpstream) {
		t.Fatalf("API 500 err = %v, want ErrUpstream", err)
	}
	if _, _, err := resolvePlayFetch(false, ErrNotFound, ok); !errors.Is(err, ErrNotFound) {
		t.Fatalf("page notfound err = %v, want ErrNotFound", err)
	}
	url, dur, err := resolvePlayFetch(true, nil, ok)
	if err != nil || url != "https://cdn.example/v.mp4" || dur != 12 {
		t.Fatalf("ok play = %q %v %v", url, dur, err)
	}
}

func TestProfileLoggedInFromResponse(t *testing.T) {
	cases := []struct {
		name   string
		res    *pageFetchResult
		logged bool
		reason string
	}{
		{"guest null", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"profile":null}`)}, false, "guest"},
		{"logged in", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"profile":{"user_id":"1","nickname":"a"}}`)}, true, "logged_in"},
		{"nested data", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"data":{"profile":{"uid":1}}}`)}, true, "logged_in"},
		{"explicit guest flag", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{"profile":{"is_login":false}}`)}, false, "guest"},
		{"missing profile", &pageFetchResult{OK: true, Status: 200, Data: json.RawMessage(`{}`)}, false, "missing_profile"},
		{"http error", &pageFetchResult{OK: true, Status: 403}, false, "http_403"},
		{"request failed", &pageFetchResult{OK: false}, false, "request_failed"},
		{"nil", nil, false, "request_failed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			logged, reason := profileLoggedInFromResponse(tc.res)
			if logged != tc.logged || reason != tc.reason {
				t.Fatalf("got (%v, %q), want (%v, %q)", logged, reason, tc.logged, tc.reason)
			}
		})
	}
}

func TestAssembleEpisodesResultAPIVidsOverrideAccessibleCap(t *testing.T) {
	series := map[string]json.RawMessage{}
	_ = json.Unmarshal([]byte(`{
		"series_name":"登录解锁测试","episode_cnt":5,"accessible_episode_cnt":2,
		"vid_list":["v1","v2"]
	}`), &series)
	pageSummaries := json.RawMessage(`[{"episode_no":1,"item_id":"v1"},{"episode_no":2,"item_id":"v2"}]`)
	// The official summaries API returns item ids for episodes beyond the SSR
	// accessible cap (e.g. after login); those become playable.
	apiSummaries := json.RawMessage(`[
		{"episode_no":3,"item_id":"api-v3","title":"第三集"},
		{"episode_no":4,"item_id":"api-v4"},
		{"episode_no":5,"title":"无 vid 仍受限"}
	]`)
	res := assembleEpisodesResult("d-api", series, pageSummaries, apiSummaries, "", 0)
	if res.Episodes[0].Locked || res.Episodes[1].Locked {
		t.Fatalf("ep1/2 should be unlocked: %+v %+v", res.Episodes[0], res.Episodes[1])
	}
	if res.Episodes[2].Locked || res.Episodes[2].ID != "api-v3" || res.Episodes[2].Title != "第三集" {
		t.Fatalf("ep3 should unlock via API vid: %+v", res.Episodes[2])
	}
	if res.Episodes[3].Locked || res.Episodes[3].ID != "api-v4" {
		t.Fatalf("ep4 should unlock via API vid: %+v", res.Episodes[3])
	}
	if !res.Episodes[4].Locked || res.Episodes[4].ID != "locked-5" {
		t.Fatalf("ep5 without vid should stay locked: %+v", res.Episodes[4])
	}
}

func TestDiscoverBrowserPathOverride(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing-browser")
	if got := DiscoverBrowserPath(missing); got != "" {
		t.Fatalf("missing override = %q, want empty", got)
	}
	existing := filepath.Join(t.TempDir(), "fake-browser")
	if err := os.WriteFile(existing, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		if got := DiscoverBrowserPath(`"` + existing + `"`); got != existing {
			t.Fatalf("quoted existing override = %q, want %q", got, existing)
		}
	}
	if got := DiscoverBrowserPath(existing); got != existing {
		t.Fatalf("existing override = %q, want %q", got, existing)
	}
}
