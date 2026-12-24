// Package netease resolves NetEase Cloud Music (网易云音乐) song ids and
// playlists into metadata, fresh stream URLs and LRC lyrics. Signed stream
// URLs expire, so only song ids are persisted; URLs are resolved on demand.
package netease

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultAPIBase = "https://music.163.com"
	userAgent      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
	referer        = "https://music.163.com/"
	playCacheTTL   = 20 * time.Minute
	lyricCacheTTL  = time.Hour
	songBatchSize  = 100
	maxPlaylistLen = 1000
)

var (
	ErrInvalidInput = errors.New("invalid netease input")
	ErrUpstream     = errors.New("netease upstream request failed")
	ErrUnplayable   = errors.New("netease song is not playable")

	playlistQueryRe = regexp.MustCompile(`(?i)playlist\?(?:[^#]*?&)?id=(\d+)`)
	songQueryRe     = regexp.MustCompile(`(?i)song\?(?:[^#]*?&)?id=(\d+)`)
	playlistPathRe  = regexp.MustCompile(`(?i)playlist/(\d+)`)
	songPathRe      = regexp.MustCompile(`(?i)song/(\d+)`)
	digitsRe        = regexp.MustCompile(`^\d+$`)
)

// Song is one resolved track's metadata.
type Song struct {
	ID       int64
	Name     string
	Artists  string
	Album    string
	Cover    string
	Duration float64 // seconds
	Fee      int
	Vip      bool
	Playable bool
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

// Client talks to the public NetEase Cloud Music web APIs.
type Client struct {
	http    *http.Client
	apiBase string

	cacheMu sync.Mutex
	play    map[string]cachedPlay
	lyrics  map[int64]cachedLyric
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
		http:    &http.Client{Timeout: 15 * time.Second},
		apiBase: defaultAPIBase,
		play:    make(map[string]cachedPlay),
		lyrics:  make(map[int64]cachedLyric),
	}
}

// ParseInput extracts the kind ("song" or "playlist") and numeric id from a
// NetEase URL, query fragment or bare id (bare ids default to song).
func ParseInput(input string) (kind string, id int64, err error) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", 0, fmt.Errorf("%w: 请输入网易云歌曲/歌单链接或 ID", ErrInvalidInput)
	}
	if digitsRe.MatchString(trimmed) {
		n, err := strconv.ParseInt(trimmed, 10, 64)
		if err != nil || n <= 0 {
			return "", 0, fmt.Errorf("%w: 歌曲 ID 不正确", ErrInvalidInput)
		}
		return "song", n, nil
	}
	// Normalize URL-encoded fragments (#%2Fsong...) and hash routes (#/song...).
	normalized := strings.ReplaceAll(trimmed, "#/", "/")
	if decoded, err := url.QueryUnescape(normalized); err == nil {
		normalized = decoded
	}
	if m := playlistQueryRe.FindStringSubmatch(normalized); len(m) > 1 {
		n, err := strconv.ParseInt(m[1], 10, 64)
		if err == nil && n > 0 {
			return "playlist", n, nil
		}
	}
	if m := playlistPathRe.FindStringSubmatch(normalized); len(m) > 1 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n > 0 {
			return "playlist", n, nil
		}
	}
	if m := songQueryRe.FindStringSubmatch(normalized); len(m) > 1 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n > 0 {
			return "song", n, nil
		}
	}
	if m := songPathRe.FindStringSubmatch(normalized); len(m) > 1 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n > 0 {
			return "song", n, nil
		}
	}
	return "", 0, fmt.Errorf("%w: 无法识别网易云链接或 ID", ErrInvalidInput)
}

func (c *Client) apiGet(ctx context.Context, path string, dst any) error {
	return c.apiGetWithCookie(ctx, path, dst, "")
}

func (c *Client) apiGetWithCookie(ctx context.Context, path string, dst any, cookie string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+path, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	req.Header.Set("Accept", "application/json")
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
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

type rawSong struct {
	ID   int64   `json:"id"`
	Name string  `json:"name"`
	Fee  int     `json:"fee"`
	Dt   float64 `json:"dt"`
	Ar   []struct {
		Name string `json:"name"`
	} `json:"ar"`
	Al struct {
		Name   string `json:"name"`
		PicURL string `json:"picUrl"`
	} `json:"al"`
}

type songDetailResponse struct {
	Code  int       `json:"code"`
	Songs []rawSong `json:"songs"`
}

func (c *Client) fetchSongDetails(ctx context.Context, ids []int64) ([]Song, error) {
	out := make([]Song, 0, len(ids))
	for start := 0; start < len(ids); start += songBatchSize {
		end := start + songBatchSize
		if end > len(ids) {
			end = len(ids)
		}
		items := make([]map[string]int64, 0, end-start)
		for _, id := range ids[start:end] {
			items = append(items, map[string]int64{"id": id})
		}
		payload, _ := json.Marshal(items)
		var resp songDetailResponse
		path := "/api/v3/song/detail?c=" + url.QueryEscape(string(payload))
		if err := c.apiGet(ctx, path, &resp); err != nil {
			return nil, err
		}
		byID := make(map[int64]Song, len(resp.Songs))
		for _, s := range resp.Songs {
			artists := make([]string, 0, len(s.Ar))
			for _, a := range s.Ar {
				if nb := strings.TrimSpace(a.Name); nb != "" {
					artists = append(artists, nb)
				}
			}
			cover := strings.Replace(s.Al.PicURL, "http://", "https://", 1)
			vip := s.Fee == 1 || s.Fee == 4
			byID[s.ID] = Song{
				ID:       s.ID,
				Name:     strings.TrimSpace(s.Name),
				Artists:  strings.Join(artists, " / "),
				Album:    strings.TrimSpace(s.Al.Name),
				Cover:    cover,
				Duration: s.Dt / 1000,
				Fee:      s.Fee,
				Vip:      vip,
				Playable: !vip,
			}
		}
		for _, id := range ids[start:end] {
			if s, ok := byID[id]; ok {
				out = append(out, s)
			}
		}
	}
	return out, nil
}

type playlistDetailResponse struct {
	Code     int    `json:"code"`
	Message  string `json:"message"`
	Playlist struct {
		ID          int64  `json:"id"`
		Name        string `json:"name"`
		CoverImgURL string `json:"coverImgUrl"`
		TrackCount  int    `json:"trackCount"`
		Creator     struct {
			Nickname string `json:"nickname"`
		} `json:"creator"`
		TrackIds []struct {
			ID int64 `json:"id"`
		} `json:"trackIds"`
		Tracks []rawSong `json:"tracks"`
	} `json:"playlist"`
}

// Resolve parses a song/playlist input and returns metadata. A bare numeric
// id is tried as a song id first and falls back to a playlist id when no song
// with that id exists (song and playlist ids live in separate namespaces).
func (c *Client) Resolve(ctx context.Context, input string) (*ResolveResult, error) {
	trimmed := strings.TrimSpace(input)
	kind, id, err := ParseInput(input)
	if err != nil {
		return nil, err
	}
	if kind == "song" {
		res, err := c.resolveSong(ctx, id)
		if err == nil {
			return res, nil
		}
		if digitsRe.MatchString(trimmed) {
			if pl, plErr := c.resolvePlaylist(ctx, id); plErr == nil {
				return pl, nil
			}
		}
		return nil, err
	}
	if kind == "playlist" {
		return c.resolvePlaylist(ctx, id)
	}
	return nil, fmt.Errorf("%w: 不支持的网易云链接", ErrInvalidInput)
}

func (c *Client) resolveSong(ctx context.Context, id int64) (*ResolveResult, error) {
	songs, err := c.fetchSongDetails(ctx, []int64{id})
	if err != nil {
		return nil, err
	}
	if len(songs) == 0 {
		return nil, fmt.Errorf("%w: 歌曲不存在或已下架", ErrUpstream)
	}
	s := songs[0]
	return &ResolveResult{
		Kind:    "song",
		Name:    s.Name,
		Creator: s.Artists,
		Cover:   s.Cover,
		Total:   1,
		Songs:   []Song{s},
	}, nil
}

func (c *Client) resolvePlaylist(ctx context.Context, id int64) (*ResolveResult, error) {
	var resp playlistDetailResponse
	if err := c.apiGet(ctx, "/api/v6/playlist/detail?id="+strconv.FormatInt(id, 10), &resp); err != nil {
		return nil, err
	}
	if resp.Code != 200 && resp.Code != 0 {
		msg := strings.TrimSpace(resp.Message)
		return nil, fmt.Errorf("%w: 歌单接口返回错误（%d %s）", ErrUpstream, resp.Code, msg)
	}
	p := resp.Playlist
	if p.ID == 0 && p.Name == "" && len(p.TrackIds) == 0 && len(p.Tracks) == 0 {
		return nil, fmt.Errorf("%w: 歌单不存在或已下架", ErrUpstream)
	}
	ids := make([]int64, 0, len(p.TrackIds))
	for _, t := range p.TrackIds {
		if t.ID > 0 {
			ids = append(ids, t.ID)
		}
		if len(ids) >= maxPlaylistLen {
			break
		}
	}
	if len(ids) == 0 {
		for _, s := range p.Tracks {
			if s.ID > 0 {
				ids = append(ids, s.ID)
			}
		}
	}
	songs, err := c.fetchSongDetails(ctx, ids)
	if err != nil {
		return nil, err
	}
	total := p.TrackCount
	if total <= 0 {
		total = len(ids)
	}
	cover := strings.Replace(p.CoverImgURL, "http://", "https://", 1)
	return &ResolveResult{
		Kind:    "playlist",
		Name:    strings.TrimSpace(p.Name),
		Creator: strings.TrimSpace(p.Creator.Nickname),
		Cover:   cover,
		Total:   total,
		Songs:   songs,
	}, nil
}

type playerURLResponse struct {
	Code int `json:"code"`
	Data []struct {
		ID   int64  `json:"id"`
		URL  string `json:"url"`
		Code int    `json:"code"`
		Br   int    `json:"br"`
		Type string `json:"type"`
	} `json:"data"`
}

// httpsURL upgrades NetEase's http CDN links to https so HTTPS-hosted pages
// do not block direct playback as mixed content.
func httpsURL(u string) string {
	if strings.HasPrefix(u, "http://") {
		return "https://" + strings.TrimPrefix(u, "http://")
	}
	return u
}

func (c *Client) resolveOuterURL(ctx context.Context, id int64) (string, error) {
	client := &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+"/song/media/outer/url?id="+strconv.FormatInt(id, 10)+".mp3", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	loc := res.Header.Get("Location")
	if loc != "" {
		if strings.Contains(loc, "/404") || strings.Contains(loc, "404.htm") {
			return "", ErrUnplayable
		}
		return loc, nil
	}
	if res.StatusCode == http.StatusOK {
		return req.URL.String(), nil
	}
	return "", ErrUnplayable
}

// CheckLogin reports whether the cookie header still belongs to a logged-in
// NetEase account. It returns false with a nil error when the upstream
// explicitly rejects the credential, and a non-nil error when the check could
// not be completed.
func (c *Client) CheckLogin(ctx context.Context, cookie string) (bool, error) {
	var resp struct {
		Code    int `json:"code"`
		Account *struct {
			ID int64 `json:"id"`
		} `json:"account"`
		Profile *struct {
			UserID int64 `json:"userId"`
		} `json:"profile"`
	}
	if err := c.apiGetWithCookie(ctx, "/api/nuser/account/get", &resp, cookie); err != nil {
		return false, err
	}
	if resp.Code != 200 {
		return false, nil
	}
	if resp.Profile != nil && resp.Profile.UserID != 0 {
		return true, nil
	}
	return resp.Account != nil && resp.Account.ID != 0, nil
}

// Play resolves a fresh stream URL for a song id (320kbps preferred, 128kbps
// outer-url fallback).
func (c *Client) Play(ctx context.Context, id int64) (*PlayInfo, error) {
	return c.PlayWithCookie(ctx, id, "")
}

// shortHash returns a short stable digest (used for per-cookie cache keys).
func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func (c *Client) rawGet(ctx context.Context, fullURL, cookie string) ([]byte, []*http.Cookie, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, nil)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	req.Header.Set("Accept", "application/json")
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, nil, res.StatusCode, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return body, res.Cookies(), res.StatusCode, nil
}

// QRSession is a pending NetEase QR login.
type QRSession struct {
	Key     string
	URL     string
	ChainID string
	Cookie  string // cookies returned when the unikey was issued, sent on poll
}

// QRPollResult is the result of polling a NetEase QR login.
type QRPollResult struct {
	Status  string // waiting | scanned | expired | confirmed | captcha | verify | error
	Code    int    // upstream status code when Status is error
	Message string // upstream message when Status is error, captcha or verify
	Raw     string // upstream response body when Status is error, captcha or verify
	Verify  *QRVerifyParams
	Cookies map[string]string
	UID     string
	Name    string
	Avatar  string
}

// QRVerifyParams is the risk-control challenge NetEase returns with code 8821
// after a QR login is scanned from a risky client. Depending on the response it
// carries a Yidun captcha id, a risk-verification redirect URL, or the
// behavior-verification challenge consumed by QRVerifyURL.
type QRVerifyParams struct {
	VerifyID    string
	VerifyType  int
	Token       string
	EventID     string
	Sign        string
	CaptchaID   string
	RedirectURL string
}

// QRGenerate creates a new NetEase Cloud Music QR login session.
func (c *Client) QRGenerate(ctx context.Context) (*QRSession, error) {
	body, cookies, status, err := c.weapiPost(ctx, "/weapi/login/qrcode/unikey", map[string]any{
		"type":         1,
		"noCheckToken": true,
	}, "")
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code    int    `json:"code"`
		Unikey  string `json:"unikey"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 200 || strings.TrimSpace(resp.Unikey) == "" {
		return nil, fmt.Errorf("%w: 获取二维码失败（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	key := strings.TrimSpace(resp.Unikey)
	cmap := map[string]string{}
	for _, ck := range cookies {
		if ck.Name != "" && ck.Value != "" {
			cmap[ck.Name] = ck.Value
		}
	}
	// Matches the official web login flow: the QR must carry the login chain id
	// and the poll must present it via X-login-chain-id.
	chainID := fmt.Sprintf("v1_unknown-%d_web_login_%d", time.Now().UnixNano()%1000000, time.Now().UnixMilli())
	qrURL := "https://music.163.com/st/platform/scanlogin?codekey=" + url.QueryEscape(key) +
		"&chainId=" + url.QueryEscape(chainID) + "&hdw_device=web&hdw_appid=web&hitExp=1"
	return &QRSession{
		Key:     key,
		URL:     qrURL,
		ChainID: chainID,
		Cookie:  cookieHeader(cmap),
	}, nil
}

func cookieHeader(cookies map[string]string) string {
	keys := make([]string, 0, len(cookies))
	for k, v := range cookies {
		if k != "" && v != "" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+cookies[k])
	}
	return strings.Join(parts, "; ")
}

// QRPoll polls a pending NetEase QR login session. On success it returns the
// captured login cookies plus the account profile (best-effort).
func (c *Client) QRPoll(ctx context.Context, key, sessionCookie, chainID string) (*QRPollResult, error) {
	return c.QRPollWithCaptcha(ctx, key, sessionCookie, chainID, "")
}

// QRPollWithCaptcha polls a pending NetEase QR login session, presenting the
// Yidun captcha validate token returned after solving a code 8821 challenge.
func (c *Client) QRPollWithCaptcha(ctx context.Context, key, sessionCookie, chainID, secureCaptcha string) (*QRPollResult, error) {
	if strings.TrimSpace(key) == "" {
		return nil, fmt.Errorf("%w: 二维码信息不正确", ErrInvalidInput)
	}
	payload := map[string]any{
		"key":           key,
		"type":          1,
		"noCheckToken":  true,
		"ydDeviceToken": "",
	}
	if token := strings.TrimSpace(secureCaptcha); token != "" {
		payload["secureCaptcha"] = token
	}
	body, cookies, status, err := c.weapiPostWithHeaders(ctx, "/weapi/login/qrcode/client/login", payload, sessionCookie, map[string]string{
		"X-login-chain-id": chainID,
		"X-loginMethod":    "QrCode",
	})
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code        int             `json:"code"`
		Message     string          `json:"message"`
		Data        json.RawMessage `json:"data"`
		CaptchaID   string          `json:"captchaId"`
		RedirectURL string          `json:"redirectUrl"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	raw := string(body)
	switch resp.Code {
	case 801:
		return &QRPollResult{Status: "waiting"}, nil
	case 802:
		return &QRPollResult{Status: "scanned"}, nil
	case 800:
		return &QRPollResult{Status: "expired"}, nil
	case 803:
		return c.finishQRLogin(ctx, sessionCookie, cookies), nil
	case 8821:
		// NetEase's risk control asks for a Yidun captcha in the browser and/or
		// a verification QR scanned in the app before the login may complete.
		if verify := parseQRVerify(resp.Data); verify != nil {
			return &QRPollResult{Status: "verify", Message: resp.Message, Raw: raw, Verify: verify}, nil
		}
		captchaID := strings.TrimSpace(resp.CaptchaID)
		redirectURL := strings.TrimSpace(resp.RedirectURL)
		if captchaID != "" || redirectURL != "" {
			status := "verify"
			if captchaID != "" {
				status = "captcha"
			}
			cacheKey := captchaID
			if cacheKey == "" {
				cacheKey = redirectURL
			}
			return &QRPollResult{
				Status:  status,
				Message: resp.Message,
				Raw:     raw,
				Verify: &QRVerifyParams{
					CaptchaID:   captchaID,
					RedirectURL: redirectURL,
					Token:       cacheKey,
				},
			}, nil
		}
		return &QRPollResult{Status: "error", Code: resp.Code, Message: resp.Message, Raw: raw}, nil
	default:
		// Some QR sessions return an unexpected code alongside credential
		// cookies once the user has confirmed in the app; accept them.
		cmap := mergeCookieMaps(parseCookieHeader(sessionCookie), responseCookieMap(cookies))
		if cmap["MUSIC_U"] != "" && resp.Code != 800 {
			return c.finishQRLogin(ctx, sessionCookie, cookies), nil
		}
		return &QRPollResult{Status: "error", Code: resp.Code, Message: resp.Message, Raw: raw}, nil
	}
}

// parseQRVerify extracts the behavior-verification challenge from the `data`
// field of a code 8821 response. The data value may arrive with numeric or
// string ids and with `params` as either an object or an encoded JSON string.
func parseQRVerify(raw json.RawMessage) *QRVerifyParams {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var data struct {
		VerifyID    json.RawMessage `json:"verifyId"`
		VerifyType  json.RawMessage `json:"verifyType"`
		VerifyToken string          `json:"verifyToken"`
		Params      json.RawMessage `json:"params"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil
	}
	verifyID := rawScalarString(data.VerifyID)
	token := strings.TrimSpace(data.VerifyToken)
	verifyType, err := strconv.Atoi(rawScalarString(data.VerifyType))
	if verifyID == "" || token == "" || err != nil || verifyType <= 0 {
		return nil
	}
	paramsRaw := strings.TrimSpace(string(data.Params))
	if strings.HasPrefix(paramsRaw, `"`) {
		var inner string
		if json.Unmarshal(data.Params, &inner) != nil {
			return nil
		}
		paramsRaw = strings.TrimSpace(inner)
	}
	var params struct {
		EventID string `json:"event_id"`
		Sign    string `json:"sign"`
	}
	if paramsRaw == "" || json.Unmarshal([]byte(paramsRaw), &params) != nil {
		return nil
	}
	params.EventID = strings.TrimSpace(params.EventID)
	params.Sign = strings.TrimSpace(params.Sign)
	if params.EventID == "" || params.Sign == "" {
		return nil
	}
	return &QRVerifyParams{
		VerifyID:   verifyID,
		VerifyType: verifyType,
		Token:      token,
		EventID:    params.EventID,
		Sign:       params.Sign,
	}
}

// rawScalarString stringifies a JSON string or number without quotes.
func rawScalarString(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	if strings.HasPrefix(s, `"`) {
		var out string
		if json.Unmarshal(raw, &out) == nil {
			return strings.TrimSpace(out)
		}
		return ""
	}
	return s
}

// QRVerifyURL fetches the behavior-verification QR for a code 8821 challenge
// and returns the URL that should be rendered as a QR code. The returned value
// is stable for a given challenge token.
func (c *Client) QRVerifyURL(ctx context.Context, v *QRVerifyParams, sessionCookie string) (string, error) {
	if v == nil || v.VerifyID == "" || v.Token == "" || v.VerifyType <= 0 {
		return "", fmt.Errorf("%w: 验证信息不完整", ErrUpstream)
	}
	paramsJSON, err := json.Marshal(struct {
		EventID string `json:"event_id"`
		Sign    string `json:"sign"`
	}{EventID: v.EventID, Sign: v.Sign})
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	body, _, status, err := c.weapiPost(ctx, "/weapi/frontrisk/verify/getqrcode", map[string]any{
		"verifyConfigId": v.VerifyID,
		"verifyType":     v.VerifyType,
		"token":          v.Token,
		"params":         string(paramsJSON),
		"size":           150,
	}, sessionCookie)
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			QRCode string `json:"qrCode"`
			QRURL  string `json:"qrurl"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if u := strings.TrimSpace(resp.Data.QRURL); u != "" && resp.Code == 200 {
		return u, nil
	}
	if resp.Code != 200 || strings.TrimSpace(resp.Data.QRCode) == "" {
		return "", fmt.Errorf("%w: 获取验证二维码失败（%d %s）", ErrUpstream, resp.Code, resp.Message)
	}
	// The upstream only returns the ticket; the wrapper URL mirrors the
	// official login widget's behavior-verification page.
	return fmt.Sprintf("https://st.music.163.com/encrypt-pages?qrCode=%s&verifyToken=%s&verifyId=%s&verifyType=%d&params=%s",
		resp.Data.QRCode, v.Token, v.VerifyID, v.VerifyType, string(paramsJSON)), nil
}

func responseCookieMap(cookies []*http.Cookie) map[string]string {
	cmap := make(map[string]string, len(cookies))
	for _, ck := range cookies {
		if ck.Name != "" && ck.Value != "" {
			cmap[ck.Name] = ck.Value
		}
	}
	return cmap
}

func parseCookieHeader(header string) map[string]string {
	cmap := map[string]string{}
	for _, part := range strings.Split(header, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		name, value, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		if name = strings.TrimSpace(name); name != "" && value != "" {
			cmap[name] = value
		}
	}
	return cmap
}

func mergeCookieMaps(base, extra map[string]string) map[string]string {
	merged := make(map[string]string, len(base)+len(extra))
	for k, v := range base {
		merged[k] = v
	}
	for k, v := range extra {
		merged[k] = v
	}
	return merged
}

// finishQRLogin builds the confirmed result and fetches the account profile.
func (c *Client) finishQRLogin(ctx context.Context, sessionCookie string, cookies []*http.Cookie) *QRPollResult {
	cmap := mergeCookieMaps(parseCookieHeader(sessionCookie), responseCookieMap(cookies))
	header := cookieHeader(cmap)
	out := &QRPollResult{Status: "confirmed", Cookies: cmap}
	var account struct {
		Code    int `json:"code"`
		Profile struct {
			UserID    int64  `json:"userId"`
			Nickname  string `json:"nickname"`
			AvatarURL string `json:"avatarUrl"`
		} `json:"profile"`
		Account struct {
			ID int64 `json:"id"`
		} `json:"account"`
	}
	if err := c.apiGetWithCookie(ctx, "/api/nuser/account/get", &account, header); err == nil {
		uid := account.Profile.UserID
		if uid == 0 {
			uid = account.Account.ID
		}
		if uid != 0 {
			out.UID = strconv.FormatInt(uid, 10)
		}
		out.Name = strings.TrimSpace(account.Profile.Nickname)
		out.Avatar = strings.Replace(account.Profile.AvatarURL, "http://", "https://", 1)
	}
	if out.UID == "" {
		out.UID = "netease-" + shortHash(header)
	}
	return out
}

// PlayWithCookie resolves a stream URL with an optional NetEase login cookie
// (MUSIC_U) so VIP tracks become playable for bound users.
func (c *Client) PlayWithCookie(ctx context.Context, id int64, cookie string) (*PlayInfo, error) {
	if id <= 0 {
		return nil, fmt.Errorf("%w: 歌曲 ID 不正确", ErrInvalidInput)
	}
	cookie = strings.TrimSpace(cookie)
	key := fmt.Sprintf("%d:%s", id, shortHash(cookie))
	now := time.Now()
	c.cacheMu.Lock()
	if hit, ok := c.play[key]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		info := hit.info
		return &info, nil
	}
	c.cacheMu.Unlock()

	var resp playerURLResponse
	if err := c.apiGetWithCookie(ctx, "/api/song/enhance/player/url?ids=["+strconv.FormatInt(id, 10)+"]&br=320000", &resp, cookie); err != nil {
		return nil, err
	}
	var info PlayInfo
	if len(resp.Data) > 0 && strings.TrimSpace(resp.Data[0].URL) != "" {
		info = PlayInfo{URL: httpsURL(resp.Data[0].URL), Bitrate: resp.Data[0].Br}
	} else {
		// For songs unavailable from the enhanced endpoint, fall back to the
		// public outer-url endpoint (128kbps).
		fallback, err := c.resolveOuterURL(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("%w: 歌曲暂不可播放（可能需要 VIP 或已下架）", ErrUnplayable)
		}
		info = PlayInfo{URL: httpsURL(fallback), Bitrate: 128000}
	}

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
	Code int `json:"code"`
	Lrc  struct {
		Lyric string `json:"lyric"`
	} `json:"lrc"`
	Tlyric struct {
		Lyric string `json:"lyric"`
	} `json:"tlyric"`
}

// LyricWithTranslation returns the original LRC lyric text and its Chinese
// translation (tlyric) for a song. Either value may be empty when absent.
func (c *Client) LyricWithTranslation(ctx context.Context, id int64) (string, string, error) {
	if id <= 0 {
		return "", "", fmt.Errorf("%w: 歌曲 ID 不正确", ErrInvalidInput)
	}
	now := time.Now()
	c.cacheMu.Lock()
	if hit, ok := c.lyrics[id]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		return hit.text, hit.translation, nil
	}
	c.cacheMu.Unlock()

	var resp lyricResponse
	if err := c.apiGet(ctx, "/api/song/lyric?id="+strconv.FormatInt(id, 10)+"&lv=1&kv=1&tv=-1", &resp); err != nil {
		return "", "", err
	}
	text := resp.Lrc.Lyric
	translation := strings.TrimSpace(resp.Tlyric.Lyric)
	c.cacheMu.Lock()
	for k, v := range c.lyrics {
		if now.After(v.expires) {
			delete(c.lyrics, k)
		}
	}
	c.lyrics[id] = cachedLyric{text: text, translation: translation, expires: now.Add(lyricCacheTTL)}
	c.cacheMu.Unlock()
	return text, translation, nil
}

// Lyric returns only the original LRC lyric text for a song.
func (c *Client) Lyric(ctx context.Context, id int64) (string, error) {
	text, _, err := c.LyricWithTranslation(ctx, id)
	return text, err
}
