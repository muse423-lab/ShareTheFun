package qqmusic

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const searchPageSize = 20

// SearchPlaylist is one QQ Music playlist search result row.
type SearchPlaylist struct {
	ID        string
	Name      string
	Cover     string
	Creator   string
	SongCount int
}

// SearchItem is one normalized QQ Music search row.
type SearchItem struct {
	Kind     string // song | playlist
	Song     *Song
	Playlist *SearchPlaylist
}

type qqSearchEnvelope struct {
	Code int `json:"code"`
	Req  struct {
		Code int `json:"code"`
		Data struct {
			Body struct {
				ItemSong []struct {
					Mid      string  `json:"mid"`
					Name     string  `json:"name"`
					Title    string  `json:"title"`
					Interval float64 `json:"interval"`
					Singer   []struct {
						Name string `json:"name"`
					} `json:"singer"`
					Album struct {
						Mid  string `json:"mid"`
						Name string `json:"name"`
					} `json:"album"`
					Pay struct {
						PayPlay int `json:"pay_play"`
					} `json:"pay"`
				} `json:"item_song"`
				ItemSonglist []struct {
					DissID   json.RawMessage `json:"dissid"`
					DissName string          `json:"dissname"`
					Logo     string          `json:"logo"`
					SongNum  int             `json:"songnum"`
					Nickname string          `json:"nickname"`
				} `json:"item_songlist"`
			} `json:"body"`
		} `json:"data"`
	} `json:"req_0"`
}

type qqSmartboxResponse struct {
	Code int `json:"code"`
	Data struct {
		Song struct {
			ItemList []struct {
				Mid    string `json:"mid"`
				Name   string `json:"name"`
				Singer string `json:"singer"`
			} `json:"itemlist"`
		} `json:"song"`
	} `json:"data"`
}

func qqSearchID() string {
	return strconv.FormatInt(rand.Int64N(1_000_000_000_000_000_000)+time.Now().Unix(), 10)
}

func qqRawID(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var str string
	if err := json.Unmarshal(raw, &str); err == nil {
		return strconv.FormatInt(parseInt64Loose(str), 10)
	}
	return strconv.FormatInt(parseInt64Loose(s), 10)
}

func parseInt64Loose(raw string) int64 {
	var n int64
	_, _ = fmt.Sscanf(strings.Trim(raw, `"`), "%d", &n)
	return n
}

func (c *Client) searchMusicu(ctx context.Context, keyword, kind string, page int, cookie string) ([]SearchItem, bool, error) {
	searchType := 0
	if kind == "playlist" {
		searchType = 3
	}
	cookies := parseCookieMap(cookie)
	uinVal := digitsOnly(cookieUin(cookies))
	if uinVal == "" {
		uinVal = "0"
	}
	gTk := 5381
	if key := cookieMusicKey(cookies); key != "" {
		gTk = getGTK(key)
	}
	payload := map[string]any{
		"comm": map[string]any{
			"ct":                24,
			"cv":                4747474,
			"platform":          "yqq.json",
			"uin":               uinVal,
			"g_tk":              gTk,
			"g_tk_new_20200303": gTk,
			"format":            "json",
			"inCharset":         "utf-8",
			"outCharset":        "utf-8",
			"notice":            0,
		},
		"req_0": map[string]any{
			"module": "music.search.SearchCgiService",
			"method": "DoSearchForQQMusicMobile",
			"param": map[string]any{
				"query":        keyword,
				"search_type":  searchType,
				"num_per_page": searchPageSize,
				"page_num":     page,
				"search_id":    qqSearchID(),
				"highlight":    1,
			},
		},
	}
	headers := map[string]string{
		"Origin":  "https://y.qq.com",
		"Referer": referer,
		"Accept":  "application/json",
	}
	if strings.TrimSpace(cookie) != "" {
		headers["Cookie"] = strings.TrimSpace(cookie)
	}
	body, _, _, err := c.postJSON(ctx, c.musicuBase+"/cgi-bin/musicu.fcg", payload, headers)
	if err != nil {
		return nil, false, err
	}
	var resp qqSearchEnvelope
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, false, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 || (resp.Req.Code != 0 && resp.Req.Code != 200) {
		code := resp.Req.Code
		if code == 0 {
			code = resp.Code
		}
		return nil, false, fmt.Errorf("%w: QQ 音乐搜索返回错误（%d）", ErrUpstream, code)
	}
	if kind == "playlist" {
		items := make([]SearchItem, 0, len(resp.Req.Data.Body.ItemSonglist))
		for _, p := range resp.Req.Data.Body.ItemSonglist {
			id := qqRawID(p.DissID)
			if id == "" || id == "0" {
				continue
			}
			items = append(items, SearchItem{
				Kind: "playlist",
				Playlist: &SearchPlaylist{
					ID:        id,
					Name:      strings.TrimSpace(p.DissName),
					Cover:     strings.Replace(strings.TrimSpace(p.Logo), "http://", "https://", 1),
					Creator:   strings.TrimSpace(p.Nickname),
					SongCount: p.SongNum,
				},
			})
		}
		hasMore := len(resp.Req.Data.Body.ItemSonglist) >= searchPageSize
		return items, hasMore, nil
	}
	items := make([]SearchItem, 0, len(resp.Req.Data.Body.ItemSong))
	for _, d := range resp.Req.Data.Body.ItemSong {
		mid := strings.TrimSpace(d.Mid)
		if !ValidMid(mid) {
			continue
		}
		artists := make([]string, 0, len(d.Singer))
		for _, s := range d.Singer {
			if name := strings.TrimSpace(s.Name); name != "" {
				artists = append(artists, name)
			}
		}
		name := strings.TrimSpace(d.Name)
		if name == "" {
			name = strings.TrimSpace(d.Title)
		}
		cover := ""
		if strings.TrimSpace(d.Album.Mid) != "" {
			cover = "https://y.qq.com/music/photo_new/T002R300x300M000" + d.Album.Mid + ".jpg"
		}
		items = append(items, SearchItem{
			Kind: "song",
			Song: &Song{
				Mid:      mid,
				Name:     name,
				Artists:  strings.Join(artists, " / "),
				Album:    strings.TrimSpace(d.Album.Name),
				Cover:    cover,
				Duration: d.Interval,
				Vip:      d.Pay.PayPlay == 1,
			},
		})
	}
	hasMore := len(resp.Req.Data.Body.ItemSong) >= searchPageSize
	return items, hasMore, nil
}

func (c *Client) searchSmartbox(ctx context.Context, keyword, cookie string) ([]SearchItem, bool, error) {
	_ = cookie
	path := "/splcloud/fcgi-bin/smartbox_new.fcg?key=" + url.QueryEscape(keyword) + "&format=json"
	var resp qqSmartboxResponse
	if err := c.apiGet(ctx, c.apiBase, path, &resp); err != nil {
		return nil, false, err
	}
	if resp.Code != 0 {
		return nil, false, fmt.Errorf("%w: QQ 音乐搜索返回错误（%d）", ErrUpstream, resp.Code)
	}
	items := make([]SearchItem, 0, len(resp.Data.Song.ItemList))
	for _, s := range resp.Data.Song.ItemList {
		mid := strings.TrimSpace(s.Mid)
		if !ValidMid(mid) {
			continue
		}
		song := Song{
			Mid:     mid,
			Name:    strings.TrimSpace(s.Name),
			Artists: strings.TrimSpace(strings.ReplaceAll(s.Singer, " / ", " / ")),
		}
		items = append(items, SearchItem{Kind: "song", Song: &song})
	}
	return items, false, nil
}

// Search searches QQ Music songs or playlists. The mobile CGI search is tried
// first; when it returns no rows for songs, the lightweight smartbox endpoint
// supplies a small fallback result set.
func (c *Client) Search(ctx context.Context, keyword, kind string, page int) ([]SearchItem, bool, error) {
	return c.SearchWithCookie(ctx, keyword, kind, page, "")
}

// SearchWithCookie searches with an optional bound QQ Music cookie so
// authenticated accounts receive full search results (including playlists).
func (c *Client) SearchWithCookie(ctx context.Context, keyword, kind string, page int, cookie string) ([]SearchItem, bool, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return nil, false, fmt.Errorf("%w: 请输入搜索关键词", ErrInvalidInput)
	}
	if page < 1 {
		page = 1
	}
	if kind == "" {
		kind = "song"
	}
	if kind != "song" && kind != "playlist" {
		return nil, false, fmt.Errorf("%w: 搜索类型只能是 song 或 playlist", ErrInvalidInput)
	}
	items, hasMore, err := c.searchMusicu(ctx, keyword, kind, page, cookie)
	if err == nil && (len(items) > 0 || kind == "playlist") {
		return items, hasMore, nil
	}
	if kind == "song" && page == 1 {
		if fallback, _, fallbackErr := c.searchSmartbox(ctx, keyword, cookie); fallbackErr == nil && len(fallback) > 0 {
			return fallback, false, nil
		}
	}
	if err != nil {
		return nil, false, err
	}
	return items, false, nil
}
