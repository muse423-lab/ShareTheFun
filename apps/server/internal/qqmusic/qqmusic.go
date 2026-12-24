// Package qqmusic resolves QQ Music song mids/links into metadata, fresh
// stream URLs and LRC lyrics. Signed stream URLs expire, so only the song mid
// is persisted; playback URLs are resolved on demand.
package qqmusic

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	defaultAPIBase    = "https://c.y.qq.com"
	defaultMusicuBase = "https://u.y.qq.com"
	userAgent         = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
	referer           = "https://y.qq.com/"
	playCacheTTL      = 20 * time.Minute
	lyricCacheTTL     = time.Hour
	maxPlaylistLen    = 1000
)

var (
	ErrInvalidInput = errors.New("invalid qq music input")
	ErrUpstream     = errors.New("qq music upstream request failed")
	ErrUnplayable   = errors.New("qq music song is not playable")

	songDetailPathRe = regexp.MustCompile(`(?i)songDetail/([0-9A-Za-z]{8,24})`)
	legacySongPathRe = regexp.MustCompile(`(?i)/song/([0-9A-Za-z]{8,24})\.html`)
	songMidQueryRe   = regexp.MustCompile(`(?i)(?:[?&]|^)songmid=([0-9A-Za-z]{8,24})`)
	midRe            = regexp.MustCompile(`^[0-9A-Za-z]{8,24}$`)
	playlistPathRe   = regexp.MustCompile(`(?i)/playlist/(\d+)`)
	playlistQueryRe  = regexp.MustCompile(`(?i)playlist(?:\.html)?\?(?:[^#]*?&)?(?:id|disstid)=(\d+)`)
	playlistDisstRe  = regexp.MustCompile(`(?i)(?:[?&]|^)disstid=(\d+)`)
	barePlaylistRe   = regexp.MustCompile(`^\d{5,20}$`)
)

// Song is one resolved QQ Music track.
type Song struct {
	Mid      string
	Name     string
	Artists  string
	Album    string
	Cover    string
	Duration float64 // seconds
	Vip      bool
}

// ResolveResult is the parsed metadata for a song or playlist.
type ResolveResult struct {
	Kind    string // song | playlist
	Name    string
	Creator string
	Cover   string
	Total   int
	Songs   []Song
}

// PlayInfo is a freshly resolved stream URL.
type PlayInfo struct {
	URL     string
	Bitrate int
}

// Client talks to the public QQ Music web APIs.
type Client struct {
	http       *http.Client
	apiBase    string
	musicuBase string
	graphBase  string

	cacheMu sync.Mutex
	play    map[string]cachedPlay
	lyrics  map[string]cachedLyric
}

type cachedPlay struct {
	info    PlayInfo
	expires time.Time
}

type cachedLyric struct {
	text        string
	translation string
	expires     time.Time
}

func NewClient() *Client {
	return &Client{
		http:       &http.Client{Timeout: 15 * time.Second},
		apiBase:    defaultAPIBase,
		musicuBase: defaultMusicuBase,
		graphBase:  "https://graph.qq.com",
		play:       make(map[string]cachedPlay),
		lyrics:     make(map[string]cachedLyric),
	}
}

// ValidMid reports whether s looks like a QQ Music song mid.
func ValidMid(s string) bool {
	return midRe.MatchString(strings.TrimSpace(s))
}

// SongURL returns the canonical QQ Music song detail page URL for a mid.
func SongURL(mid string) string {
	return "https://y.qq.com/n/ryqq_v2/songDetail/" + mid
}

// ParsePlaylistID extracts a numeric QQ Music playlist id from a playlist URL
// or bare numeric id. The second result is false for song inputs.
func ParsePlaylistID(input string) (string, bool) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", false
	}
	if decoded, err := url.QueryUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	if barePlaylistRe.MatchString(trimmed) {
		return trimmed, true
	}
	for _, re := range []*regexp.Regexp{playlistPathRe, playlistQueryRe, playlistDisstRe} {
		if m := re.FindStringSubmatch(trimmed); len(m) > 1 {
			return m[1], true
		}
	}
	return "", false
}

// ParseInput extracts a song mid from a QQ Music song URL or bare mid.
func ParseInput(input string) (string, error) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", fmt.Errorf("%w: 请输入 QQ 音乐歌曲链接或歌曲 mid", ErrInvalidInput)
	}
	if decoded, err := url.QueryUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	var mid string
	if midRe.MatchString(trimmed) {
		mid = trimmed
	} else {
		for _, re := range []*regexp.Regexp{songDetailPathRe, legacySongPathRe, songMidQueryRe} {
			if m := re.FindStringSubmatch(trimmed); len(m) > 1 {
				mid = m[1]
				break
			}
		}
	}
	if !ValidMid(mid) {
		return "", fmt.Errorf("%w: 无法识别 QQ 音乐歌曲链接或 mid", ErrInvalidInput)
	}
	return mid, nil
}

func (c *Client) apiGet(ctx context.Context, base, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	req.Header.Set("Accept", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("%w: http %d", ErrUpstream, res.StatusCode)
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return nil
}

type songDetailResponse struct {
	Code int `json:"code"`
	Data []struct {
		Mid      string  `json:"mid"`
		Name     string  `json:"name"`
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
	} `json:"data"`
}

// Resolve fetches metadata for a QQ Music song or playlist link/id.
func (c *Client) Resolve(ctx context.Context, input string) (*ResolveResult, error) {
	if playlistID, ok := ParsePlaylistID(input); ok {
		return c.resolvePlaylist(ctx, playlistID)
	}
	mid, err := ParseInput(input)
	if err != nil {
		return nil, err
	}
	var resp songDetailResponse
	path := "/v8/fcg-bin/fcg_play_single_song.fcg?songmid=" + url.QueryEscape(mid) + "&format=json"
	if err := c.apiGet(ctx, c.apiBase, path, &resp); err != nil {
		return nil, err
	}
	if resp.Code != 0 || len(resp.Data) == 0 {
		return nil, fmt.Errorf("%w: 歌曲不存在或已下架", ErrUpstream)
	}
	d := resp.Data[0]
	artists := make([]string, 0, len(d.Singer))
	for _, s := range d.Singer {
		if name := strings.TrimSpace(s.Name); name != "" {
			artists = append(artists, name)
		}
	}
	cover := ""
	if strings.TrimSpace(d.Album.Mid) != "" {
		cover = "https://y.qq.com/music/photo_new/T002R300x300M000" + d.Album.Mid + ".jpg"
	}
	song := Song{
		Mid:      d.Mid,
		Name:     strings.TrimSpace(d.Name),
		Artists:  strings.Join(artists, " / "),
		Album:    strings.TrimSpace(d.Album.Name),
		Cover:    cover,
		Duration: d.Interval,
		Vip:      d.Pay.PayPlay == 1,
	}
	if song.Mid == "" {
		song.Mid = mid
	}
	return &ResolveResult{
		Kind:    "song",
		Name:    song.Name,
		Creator: song.Artists,
		Cover:   song.Cover,
		Total:   1,
		Songs:   []Song{song},
	}, nil
}

type playlistResponse struct {
	Code int `json:"code"`
	Data struct {
		CDList []struct {
			DisstID  string `json:"disstid"`
			DissName string `json:"dissname"`
			Logo     string `json:"logo"`
			IfPicURL string `json:"ifpicurl"`
			Nickname string `json:"nickname"`
			SongNum  int    `json:"songnum"`
			SongList []struct {
				Mid      string  `json:"mid"`
				Name     string  `json:"name"`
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
			} `json:"songlist"`
		} `json:"cdlist"`
	} `json:"data"`
}

func (c *Client) resolvePlaylist(ctx context.Context, id string) (*ResolveResult, error) {
	var resp playlistResponse
	path := "/v8/fcg-bin/fcg_v8_playlist_cp.fcg?id=" + url.QueryEscape(id) + "&format=json&newsong=1"
	if err := c.apiGet(ctx, c.apiBase, path, &resp); err != nil {
		return nil, err
	}
	if resp.Code != 0 || len(resp.Data.CDList) == 0 {
		return nil, fmt.Errorf("%w: 歌单不存在或已下架", ErrUpstream)
	}
	pl := resp.Data.CDList[0]
	songs := make([]Song, 0, len(pl.SongList))
	for _, d := range pl.SongList {
		if len(songs) >= maxPlaylistLen {
			break
		}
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
		cover := ""
		if albumMid := strings.TrimSpace(d.Album.Mid); albumMid != "" {
			cover = "https://y.qq.com/music/photo_new/T002R300x300M000" + albumMid + ".jpg"
		}
		songs = append(songs, Song{
			Mid:      mid,
			Name:     strings.TrimSpace(d.Name),
			Artists:  strings.Join(artists, " / "),
			Album:    strings.TrimSpace(d.Album.Name),
			Cover:    cover,
			Duration: d.Interval,
			Vip:      d.Pay.PayPlay == 1,
		})
	}
	if len(songs) == 0 {
		return nil, fmt.Errorf("%w: 歌单中没有可解析的歌曲", ErrUpstream)
	}
	cover := strings.TrimSpace(pl.Logo)
	if cover == "" {
		cover = strings.TrimSpace(pl.IfPicURL)
	}
	cover = strings.Replace(cover, "http://", "https://", 1)
	total := pl.SongNum
	if total <= 0 {
		total = len(songs)
	}
	return &ResolveResult{
		Kind:    "playlist",
		Name:    strings.TrimSpace(pl.DissName),
		Creator: strings.TrimSpace(pl.Nickname),
		Cover:   cover,
		Total:   total,
		Songs:   songs,
	}, nil
}

type vkeyResponse struct {
	Code int `json:"code"`
	Req0 struct {
		Code int `json:"code"`
		Data struct {
			SIP        []string `json:"sip"`
			Midurlinfo []struct {
				Purl    string `json:"purl"`
				Errtype string `json:"errtype"`
			} `json:"midurlinfo"`
		} `json:"data"`
	} `json:"req_0"`
}

// Play resolves a fresh playable stream URL for a QQ Music song mid without
// a login cookie.
func (c *Client) Play(ctx context.Context, mid string) (*PlayInfo, error) {
	return c.PlayWithCookie(ctx, mid, "")
}

// PlayWithCookie resolves a fresh playable stream URL for a QQ Music song
// mid, using an optional bound QQ Music cookie so VIP tracks can be played.
func (c *Client) PlayWithCookie(ctx context.Context, mid, cookie string) (*PlayInfo, error) {
	mid = strings.TrimSpace(mid)
	if !ValidMid(mid) {
		return nil, fmt.Errorf("%w: 歌曲 mid 不正确", ErrInvalidInput)
	}
	cookie = strings.TrimSpace(cookie)
	now := time.Now()
	key := mid + ":" + shortHash(cookie)
	c.cacheMu.Lock()
	if hit, ok := c.play[key]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		info := hit.info
		return &info, nil
	}
	c.cacheMu.Unlock()

	cookies := parseCookieMap(cookie)
	uinVal := digitsOnly(cookieUin(cookies))
	if uinVal == "" {
		uinVal = "0"
	}
	musicKey := cookieMusicKey(cookies)
	gTk := 5381
	if musicKey != "" {
		gTk = getGTK(musicKey)
	}
	guid := cookies["guid"]
	if guid == "" {
		if uinVal != "0" {
			guid = stableGUID(uinVal)
		} else {
			guid = "10000"
		}
	}
	comm := map[string]any{
		"ct":                24,
		"cv":                4747474,
		"platform":          "yqq.json",
		"chid":              "0",
		"uin":               uinVal,
		"g_tk":              gTk,
		"g_tk_new_20200303": gTk,
		"format":            "json",
		"inCharset":         "utf-8",
		"outCharset":        "utf-8",
		"notice":            0,
		"need_new_code":     1,
	}
	payload := map[string]any{
		"comm": comm,
		"req_0": map[string]any{
			"module": "vkey.GetVkeyServer",
			"method": "CgiGetVkey",
			"param": map[string]any{
				"guid":      guid,
				"songmid":   []string{mid},
				"songtype":  []int{0},
				"uin":       uinVal,
				"loginflag": 1,
				"platform":  "20",
				"ctx":       0,
			},
		},
	}
	headers := map[string]string{
		"Origin":  "https://y.qq.com",
		"Referer": "https://y.qq.com/",
	}
	if cookie != "" {
		headers["Cookie"] = cookie
	}
	body, _, _, err := c.postJSON(ctx, c.musicuBase+"/cgi-bin/musicu.fcg", payload, headers)
	if err != nil {
		return nil, err
	}
	var resp vkeyResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 || resp.Req0.Code != 0 || len(resp.Req0.Data.Midurlinfo) == 0 {
		return nil, fmt.Errorf("%w: 获取播放地址失败", ErrUpstream)
	}
	info0 := resp.Req0.Data.Midurlinfo[0]
	purl := strings.TrimSpace(info0.Purl)
	if purl == "" || strings.Contains(purl, "RS02") {
		return nil, fmt.Errorf("%w: 歌曲暂不可播放（可能需要 VIP 或已下架）", ErrUnplayable)
	}
	streamURL := purl
	if !strings.HasPrefix(purl, "http://") && !strings.HasPrefix(purl, "https://") {
		base := ""
		for _, sip := range resp.Req0.Data.SIP {
			if strings.TrimSpace(sip) != "" {
				base = strings.TrimSpace(sip)
				break
			}
		}
		if base == "" {
			base = "https://dl.stream.qqmusic.qq.com/"
		}
		if !strings.HasSuffix(base, "/") {
			base += "/"
		}
		streamURL = base + strings.TrimPrefix(purl, "/")
	}
	streamURL = strings.Replace(streamURL, "http://", "https://", 1)
	info := PlayInfo{URL: streamURL, Bitrate: 128000}

	c.cacheMu.Lock()
	for k, v := range c.play {
		if now.After(v.expires) {
			delete(c.play, k)
		}
	}
	c.play[key] = cachedPlay{info: info, expires: now.Add(playCacheTTL)}
	c.cacheMu.Unlock()
	return &info, nil
}

type lyricResponse struct {
	Code    int    `json:"code"`
	Retcode int    `json:"retcode"`
	Lyric   string `json:"lyric"`
	Trans   string `json:"trans"`
}

func decodeQQLyricText(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	// crypt=0 responses are standard LRC text; some endpoints return base64
	// encoded LRC instead.
	if !strings.HasPrefix(trimmed, "[") {
		if decoded, err := base64.StdEncoding.DecodeString(trimmed); err == nil && len(decoded) > 0 {
			if text := string(decoded); strings.Contains(text, "[") {
				return html.UnescapeString(text)
			}
		}
	}
	return html.UnescapeString(raw)
}

func (c *Client) fetchPlayLyric(ctx context.Context, mid string) (string, string, bool) {
	payload := map[string]any{
		"comm": map[string]any{
			"ct":                24,
			"cv":                4747474,
			"platform":          "yqq.json",
			"uin":               "0",
			"g_tk":              5381,
			"g_tk_new_20200303": 5381,
			"format":            "json",
			"inCharset":         "utf-8",
			"outCharset":        "utf-8",
		},
		"req_0": map[string]any{
			"module": "music.musichallSong.PlayLyricInfo",
			"method": "GetPlayLyricInfo",
			"param": map[string]any{
				"crypt":   0,
				"lrc_t":   0,
				"qrc":     0,
				"qrc_t":   0,
				"roma":    0,
				"roma_t":  0,
				"trans":   1,
				"trans_t": 0,
				"type":    1,
				"songMid": mid,
			},
		},
	}
	body, _, _, err := c.postJSON(ctx, c.musicuBase+"/cgi-bin/musicu.fcg", payload, map[string]string{
		"Origin":  "https://y.qq.com",
		"Referer": referer,
		"Accept":  "application/json",
	})
	if err != nil {
		return "", "", false
	}
	var resp struct {
		Code int `json:"code"`
		Req0 struct {
			Code int `json:"code"`
			Data struct {
				Lyric string `json:"lyric"`
				Trans string `json:"trans"`
			} `json:"data"`
		} `json:"req_0"`
	}
	if err := json.Unmarshal(body, &resp); err != nil || resp.Code != 0 || resp.Req0.Code != 0 {
		return "", "", false
	}
	lyric := decodeQQLyricText(resp.Req0.Data.Lyric)
	trans := decodeQQLyricText(resp.Req0.Data.Trans)
	if strings.TrimSpace(lyric) == "" && strings.TrimSpace(trans) == "" {
		return "", "", false
	}
	return lyric, trans, true
}

// LyricWithTranslation returns the original LRC lyric and its Chinese
// translation (trans, may be empty) for a song.
func (c *Client) LyricWithTranslation(ctx context.Context, mid string) (string, string, error) {
	mid = strings.TrimSpace(mid)
	if !ValidMid(mid) {
		return "", "", fmt.Errorf("%w: 歌曲 mid 不正确", ErrInvalidInput)
	}
	now := time.Now()
	c.cacheMu.Lock()
	if hit, ok := c.lyrics[mid]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		return hit.text, hit.translation, nil
	}
	c.cacheMu.Unlock()

	text, translation := "", ""
	if lrc, trans, ok := c.fetchPlayLyric(ctx, mid); ok {
		text, translation = lrc, trans
	}
	if strings.TrimSpace(text) == "" {
		// Fallback to the legacy endpoint which returns plain LRC and may
		// include a trans field.
		var resp lyricResponse
		path := "/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=" + url.QueryEscape(mid) + "&format=json&nobase64=1"
		if err := c.apiGet(ctx, c.apiBase, path, &resp); err != nil {
			return "", "", err
		}
		if resp.Retcode != 0 {
			return "", "", fmt.Errorf("%w: 获取歌词失败（%d）", ErrUpstream, resp.Retcode)
		}
		text = html.UnescapeString(resp.Lyric)
		if strings.TrimSpace(translation) == "" {
			translation = strings.TrimSpace(html.UnescapeString(resp.Trans))
		}
	}
	translation = strings.TrimSpace(translation)
	c.cacheMu.Lock()
	for k, v := range c.lyrics {
		if now.After(v.expires) {
			delete(c.lyrics, k)
		}
	}
	c.lyrics[mid] = cachedLyric{text: text, translation: translation, expires: now.Add(lyricCacheTTL)}
	c.cacheMu.Unlock()
	return text, translation, nil
}

// Lyric returns only the original LRC lyric text for a song.
func (c *Client) Lyric(ctx context.Context, mid string) (string, error) {
	text, _, err := c.LyricWithTranslation(ctx, mid)
	return text, err
}
