// Package bilibili resolves Bilibili BV ids / URLs into video metadata and
// short-lived signed stream URLs. Stream URLs expire (~2h), so callers only
// persist the bvid/cid metadata and resolve a fresh URL when playback starts.
package bilibili

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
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

	"sharethefun/server/internal/netproxy"
)

const (
	// DefaultQuality is 720P (qn=64), the highest quality available from the
	// html5 playurl endpoint without a login cookie. It returns a single
	// progressive MP4 containing both video and audio.
	DefaultQuality = 64
	defaultAPIBase = "https://api.bilibili.com"
	userAgent      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
	refererBase    = "https://www.bilibili.com/"
	playCacheTTL   = 20 * time.Minute
)

var (
	ErrInvalidInput = errors.New("invalid bilibili input")
	ErrUpstream     = errors.New("bilibili upstream request failed")
	ErrLiveOffline  = errors.New("bilibili live is offline")

	liveInputRe = regexp.MustCompile(`(?i)live\.bilibili\.com/(?:blanc/|h5/)?(\d+)`)

	bvidRe = regexp.MustCompile(`BV[0-9A-Za-z]{10}`)

	aidRe = regexp.MustCompile(`(?i)(?:^|[^0-9a-z])av(\d{1,15})(?:[^0-9a-z]|$)`)

	bangumiInputRe = regexp.MustCompile(`(?i)(?:^|[^0-9a-z])(ep|ss)(\d{1,12})(?:[^0-9a-z]|$)`)

	urlRe = regexp.MustCompile(`https?://[^\s"'<>]+`)
)

// Page is one page (分P) of a Bilibili video.
type Page struct {
	Cid      int64
	Page     int
	Title    string
	Duration float64
}

// Episode is one entry of a Bilibili collection (ugc_season).
type Episode struct {
	Bvid     string
	Cid      int64
	Title    string
	Duration float64
	Page     int
	Vip      bool
}

// Season is a Bilibili collection the video belongs to.
type Season struct {
	ID       int64
	Title    string
	Total    int
	Episodes []Episode
}

// VideoInfo is the metadata returned by the Bilibili view API.
type VideoInfo struct {
	Bvid     string
	Title    string
	Owner    string
	Cover    string
	Duration float64
	Pages    []Page
	Season   *Season
	// Bangumi marks a 番剧 (ep/ss) result: Pages holds the primary episode and
	// Season lists every episode in the season.
	Bangumi bool
}

// PlayInfo is a freshly resolved, playable progressive stream URL.
type PlayInfo struct {
	URL      string
	Quality  int
	Duration float64
}

// ValidBvid reports whether s looks like a Bilibili BV id.
func ValidBvid(s string) bool {
	return bvidRe.FindString(s) == s && len(s) == 12
}

// ExtractBvid pulls the BV id out of a bare BV id or a Bilibili URL.
func ExtractBvid(input string) (string, bool) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", false
	}
	// URLs may percent-encode nothing in the path, but decode defensively.
	if decoded, err := url.PathUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	m := bvidRe.FindString(trimmed)
	if m == "" {
		return "", false
	}
	return m, true
}

// ExtractBangumi extracts a Bilibili bangumi episode ("ep") or season ("ss")
// id from a bare id (ep321808 / ss47750) or a bangumi URL.
func ExtractBangumi(input string) (kind string, id int64, ok bool) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", 0, false
	}
	if decoded, err := url.PathUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	m := bangumiInputRe.FindStringSubmatch(trimmed)
	if len(m) < 3 {
		return "", 0, false
	}
	n, err := strconv.ParseInt(m[2], 10, 64)
	if err != nil || n <= 0 {
		return "", 0, false
	}
	return strings.ToLower(m[1]), n, true
}

// ExtractAid extracts an av id ("av170001" or an av share URL/text) as a
// numeric aid. Bilibili web URLs mostly use BV ids now, but legacy av links
// and share text still appear.
func ExtractAid(input string) (int64, bool) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return 0, false
	}
	if decoded, err := url.PathUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	m := aidRe.FindStringSubmatch(trimmed)
	if len(m) < 2 {
		return 0, false
	}
	n, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}

// extractURL pulls the first http(s) URL out of pasted share text (mobile
// share sheets often wrap the link with a title and punctuation).
func extractURL(input string) string {
	return urlRe.FindString(strings.TrimSpace(input))
}

// ExtractPage returns the ?p= page hint from a Bilibili URL, or 1.
func ExtractPage(raw string) int {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return 1
	}
	p, err := strconv.Atoi(u.Query().Get("p"))
	if err != nil || p < 1 {
		return 1
	}
	return p
}

// Client talks to the public Bilibili web APIs.
type Client struct {
	http         *http.Client
	direct       *http.Client
	apiBase      string
	passportBase string
	liveBase     string

	cacheMu      sync.Mutex
	cache        map[string]cachedPlay
	danmakuCache map[int64]cachedDanmaku

	wbiMu      sync.Mutex
	wbiKey     string
	wbiExpires time.Time

	fpMu      sync.Mutex
	fpCookie  string
	fpExpires time.Time
}

const fingerprintTTL = 12 * time.Hour

// fingerprintCookie returns a cached buvid3/buvid4 device cookie. Bilibili's
// risk control rejects requests without it (HTTP 412, code -412) on some
// networks, so every API call carries it. Failures are best-effort.
func (c *Client) fingerprintCookie(ctx context.Context) string {
	c.fpMu.Lock()
	if time.Now().Before(c.fpExpires) {
		fp := c.fpCookie
		c.fpMu.Unlock()
		return fp
	}
	c.fpMu.Unlock()

	var resp struct {
		Code int `json:"code"`
		Data struct {
			B3 string `json:"b_3"`
			B4 string `json:"b_4"`
		} `json:"data"`
	}
	fp := ""
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+"/x/frontend/finger/spi", nil)
	if err == nil {
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Referer", refererBase)
		req.Header.Set("Accept", "application/json")
		if res, err := c.http.Do(req); err == nil {
			body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
			_ = res.Body.Close()
			if res.StatusCode >= 200 && res.StatusCode < 300 && json.Unmarshal(body, &resp) == nil && resp.Code == 0 {
				parts := make([]string, 0, 2)
				if b3 := strings.TrimSpace(resp.Data.B3); b3 != "" {
					parts = append(parts, "buvid3="+b3)
				}
				if b4 := strings.TrimSpace(resp.Data.B4); b4 != "" {
					parts = append(parts, "buvid4="+b4)
				}
				fp = strings.Join(parts, "; ")
			}
		}
	}
	c.fpMu.Lock()
	c.fpCookie = fp
	if fp != "" {
		c.fpExpires = time.Now().Add(fingerprintTTL)
	} else {
		// Retry soon, but avoid an extra request on every API call.
		c.fpExpires = time.Now().Add(time.Minute)
	}
	c.fpMu.Unlock()
	return fp
}

// mergeCookies appends fingerprint cookies whose names are not already
// present in the caller's cookie header.
func mergeCookies(cookie, fp string) string {
	cookie = strings.TrimSpace(cookie)
	fp = strings.TrimSpace(fp)
	if fp == "" {
		return cookie
	}
	if cookie == "" {
		return fp
	}
	have := make(map[string]bool)
	for _, part := range strings.Split(cookie, ";") {
		if kv := strings.SplitN(strings.TrimSpace(part), "=", 2); len(kv) == 2 {
			have[strings.TrimSpace(kv[0])] = true
		}
	}
	extra := make([]string, 0, 2)
	for _, part := range strings.Split(fp, ";") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) == 2 && !have[strings.TrimSpace(kv[0])] {
			extra = append(extra, strings.TrimSpace(part))
		}
	}
	if len(extra) == 0 {
		return cookie
	}
	return cookie + "; " + strings.Join(extra, "; ")
}

type cachedPlay struct {
	info    PlayInfo
	expires time.Time
}

// NewClient returns a client with sane timeouts and a plenty-sized transport.
func NewClient() *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = netproxy.ProxyFunc()
	directTransport := http.DefaultTransport.(*http.Transport).Clone()
	directTransport.Proxy = nil
	return &Client{
		http: &http.Client{Transport: transport, Timeout: 15 * time.Second},
		// Some networks route through a system proxy whose exit IP trips
		// Bilibili's risk control (HTTP 412 / code -412 / HTML challenge);
		// API requests fall back to a direct connection in that case.
		direct: &http.Client{Transport: directTransport, Timeout: 15 * time.Second},
		// Direct media streaming is handled by mediaproxy; this client only
		// calls small JSON APIs.
		apiBase:      defaultAPIBase,
		passportBase: "https://passport.bilibili.com",
		liveBase:     "https://api.live.bilibili.com",
		cache:        make(map[string]cachedPlay),
		danmakuCache: make(map[int64]cachedDanmaku),
	}
}

func (c *Client) apiGet(ctx context.Context, path string, dst any, referer string) error {
	return c.apiGetWithCookie(ctx, path, dst, referer, "")
}

// isRiskControlResponse reports whether a Bilibili API response looks like an
// anti-bot rejection (HTTP 412, JSON code -412/-404, or an HTML challenge).
func isRiskControlResponse(status int, body []byte) bool {
	if status == http.StatusPreconditionFailed {
		return true
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) > 0 && trimmed[0] == '<' {
		return true
	}
	var probe struct {
		Code int `json:"code"`
	}
	if json.Unmarshal(trimmed, &probe) == nil {
		return probe.Code == -412 || probe.Code == -404
	}
	return false
}

// doGet performs a GET against Bilibili, retrying directly when the configured
// proxy path is rejected by risk control.
func (c *Client) doGet(ctx context.Context, fullURL string, headers map[string]string) ([]byte, []*http.Cookie, int, error) {
	attempt := func(client *http.Client) ([]byte, []*http.Cookie, int, error) {
		if client == nil {
			return nil, nil, 0, fmt.Errorf("%w: no http client", ErrUpstream)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, nil)
		if err != nil {
			return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Accept", "application/json")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
		if err != nil {
			return nil, nil, res.StatusCode, fmt.Errorf("%w: %v", ErrUpstream, err)
		}
		return body, res.Cookies(), res.StatusCode, nil
	}
	body, cookies, status, err := attempt(c.http)
	if c.direct != nil && c.direct != c.http &&
		(err != nil || isRiskControlResponse(status, body)) {
		if dBody, dCookies, dStatus, dErr := attempt(c.direct); dErr == nil {
			return dBody, dCookies, dStatus, nil
		}
	}
	if err != nil {
		return body, cookies, status, err
	}
	return body, cookies, status, nil
}

func (c *Client) apiGetWithCookie(ctx context.Context, path string, dst any, referer, cookie string) error {
	headers := map[string]string{"Accept": "application/json"}
	if referer == "" {
		referer = refererBase
	}
	headers["Referer"] = referer
	if cookie = mergeCookies(cookie, c.fingerprintCookie(ctx)); cookie != "" {
		headers["Cookie"] = cookie
	}
	body, _, status, err := c.doGet(ctx, c.apiBase+path, headers)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return nil
}

// ResolveShortLink follows a b23.tv style short link to its final URL.
func (c *Client) resolveShortLink(ctx context.Context, raw string) (string, error) {
	cur := strings.TrimSpace(raw)
	if u := extractURL(cur); u != "" {
		cur = u
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		Transport: c.http.Transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	for i := 0; i < 5; i++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, cur, nil)
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrInvalidInput, err)
		}
		req.Header.Set("User-Agent", userAgent)
		res, err := client.Do(req)
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrUpstream, err)
		}
		_ = res.Body.Close()
		loc := res.Header.Get("Location")
		if loc == "" {
			// No redirect: maybe the final page itself contains the BV id.
			return cur, nil
		}
		next, err := req.URL.Parse(loc)
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrInvalidInput, err)
		}
		cur = next.String()
		if bv, ok := ExtractBvid(cur); ok && bv != "" {
			return cur, nil
		}
	}
	return cur, nil
}

type viewResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Bvid     string  `json:"bvid"`
		Title    string  `json:"title"`
		Pic      string  `json:"pic"`
		Duration float64 `json:"duration"`
		Owner    struct {
			Name string `json:"name"`
		} `json:"owner"`
		Pages []struct {
			Cid      int64   `json:"cid"`
			Page     int     `json:"page"`
			Part     string  `json:"part"`
			Duration float64 `json:"duration"`
		} `json:"pages"`
		UGCSeason *struct {
			ID       int64  `json:"id"`
			Title    string `json:"title"`
			EpCount  int    `json:"ep_count"`
			Sections []struct {
				Episodes []struct {
					Bvid  string `json:"bvid"`
					Cid   int64  `json:"cid"`
					Title string `json:"title"`
					Arc   struct {
						Title    string  `json:"title"`
						Duration float64 `json:"duration"`
					} `json:"arc"`
					Page struct {
						Duration float64 `json:"duration"`
					} `json:"page"`
				} `json:"episodes"`
			} `json:"sections"`
		} `json:"ugc_season"`
	} `json:"data"`
}

// Resolve fetches video metadata, pages and its collection (if any) for a BV
// id or Bilibili URL (b23.tv short links are expanded first).
func (c *Client) Resolve(ctx context.Context, input string) (*VideoInfo, error) {
	if kind, id, ok := ExtractBangumi(input); ok {
		return c.resolveBangumi(ctx, kind, id)
	}
	bvid, ok := ExtractBvid(input)
	if !ok {
		// Maybe a short link (b23.tv) without a visible BV id.
		if extractURL(input) != "" {
			finalURL, err := c.resolveShortLink(ctx, input)
			if err == nil {
				if kind, id, ok := ExtractBangumi(finalURL); ok {
					return c.resolveBangumi(ctx, kind, id)
				}
				bvid, ok = ExtractBvid(finalURL)
			}
		}
	}
	aid, hasAid := ExtractAid(input)
	if (!ok || !ValidBvid(bvid)) && !hasAid {
		return nil, fmt.Errorf("%w: 无法识别 BV 号、av 号、番剧 ep/ss 号或视频链接", ErrInvalidInput)
	}

	var resp viewResponse
	query := "?bvid=" + url.QueryEscape(bvid)
	if !ok || !ValidBvid(bvid) {
		query = "?aid=" + strconv.FormatInt(aid, 10)
	}
	if err := c.apiGet(ctx, "/x/web-interface/view"+query, &resp, refererBase); err != nil {
		return nil, err
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站接口返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	d := resp.Data
	bvid = d.Bvid
	info := &VideoInfo{
		Bvid:     bvid,
		Title:    strings.TrimSpace(d.Title),
		Owner:    strings.TrimSpace(d.Owner.Name),
		Cover:    d.Pic,
		Duration: d.Duration,
	}
	if info.Bvid == "" {
		info.Bvid = bvid
	}
	for _, p := range d.Pages {
		title := strings.TrimSpace(p.Part)
		if title == "" {
			title = info.Title
		}
		info.Pages = append(info.Pages, Page{
			Cid:      p.Cid,
			Page:     p.Page,
			Title:    title,
			Duration: p.Duration,
		})
	}
	if len(info.Pages) == 0 && info.Duration > 0 {
		// Some endpoints omit pages; still surface a single entry if possible.
		info.Pages = append(info.Pages, Page{Page: 1, Title: info.Title, Duration: info.Duration})
	}
	if s := d.UGCSeason; s != nil {
		season := &Season{ID: s.ID, Title: strings.TrimSpace(s.Title), Total: s.EpCount}
		for _, sec := range s.Sections {
			for _, ep := range sec.Episodes {
				title := strings.TrimSpace(ep.Title)
				if title == "" {
					title = strings.TrimSpace(ep.Arc.Title)
				}
				dur := ep.Page.Duration
				if dur <= 0 {
					dur = ep.Arc.Duration
				}
				season.Episodes = append(season.Episodes, Episode{
					Bvid:     ep.Bvid,
					Cid:      ep.Cid,
					Title:    title,
					Duration: dur,
					Page:     1,
				})
			}
		}
		if season.Total <= 0 {
			season.Total = len(season.Episodes)
		}
		if len(season.Episodes) > 0 {
			info.Season = season
		}
	}
	return info, nil
}

type bangumiResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Result  struct {
		SeasonID int64  `json:"season_id"`
		Title    string `json:"title"`
		Cover    string `json:"cover"`
		UpInfo   struct {
			Name string `json:"uname"`
		} `json:"up_info"`
		Episodes []struct {
			ID        int64   `json:"id"`
			EpID      int64   `json:"ep_id"`
			Bvid      string  `json:"bvid"`
			Cid       int64   `json:"cid"`
			Title     string  `json:"title"`
			LongTitle string  `json:"long_title"`
			ShowTitle string  `json:"show_title"`
			Duration  float64 `json:"duration"`
			Badge     string  `json:"badge"`
			BadgeInfo struct {
				Text string `json:"text"`
			} `json:"badge_info"`
		} `json:"episodes"`
	} `json:"result"`
}

func bangumiEpisodeVip(badge, badgeText string) bool {
	for _, s := range []string{badge, badgeText} {
		if strings.Contains(s, "会员") || strings.Contains(s, "付费") {
			return true
		}
	}
	return false
}

func bangumiEpisodeTitle(title, longTitle, showTitle string) string {
	if s := strings.TrimSpace(showTitle); s != "" {
		return s
	}
	parts := make([]string, 0, 2)
	if s := strings.TrimSpace(title); s != "" {
		parts = append(parts, s)
	}
	if s := strings.TrimSpace(longTitle); s != "" {
		parts = append(parts, s)
	}
	return strings.Join(parts, " ")
}

// resolveBangumi fetches a Bilibili 番剧 season by episode (ep) or season (ss)
// id. The requested episode (or the first episode for ss) becomes the primary
// page while every episode is exposed through Season.
func (c *Client) resolveBangumi(ctx context.Context, kind string, id int64) (*VideoInfo, error) {
	query := "ep_id=" + strconv.FormatInt(id, 10)
	if kind == "ss" {
		query = "season_id=" + strconv.FormatInt(id, 10)
	}
	var resp bangumiResponse
	if err := c.apiGet(ctx, "/pgc/view/web/season?"+query, &resp, "https://www.bilibili.com/bangumi/"); err != nil {
		return nil, err
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站番剧接口返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	r := resp.Result
	episodes := make([]Episode, 0, len(r.Episodes))
	primaryIdx := -1
	for _, ep := range r.Episodes {
		bvid := strings.TrimSpace(ep.Bvid)
		if !ValidBvid(bvid) || ep.Cid <= 0 {
			continue
		}
		epID := ep.EpID
		if epID == 0 {
			epID = ep.ID
		}
		if primaryIdx < 0 && (kind == "ss" || epID == id) {
			primaryIdx = len(episodes)
		}
		episodes = append(episodes, Episode{
			Bvid:     bvid,
			Cid:      ep.Cid,
			Title:    bangumiEpisodeTitle(ep.Title, ep.LongTitle, ep.ShowTitle),
			Duration: ep.Duration / 1000,
			Page:     1,
			Vip:      bangumiEpisodeVip(ep.Badge, ep.BadgeInfo.Text),
		})
	}
	if len(episodes) == 0 {
		return nil, fmt.Errorf("%w: 未找到可播放的番剧剧集", ErrUpstream)
	}
	if primaryIdx < 0 {
		if kind == "ep" {
			return nil, fmt.Errorf("%w: 未找到指定番剧剧集 ep%d", ErrUpstream, id)
		}
		primaryIdx = 0
	}
	primary := episodes[primaryIdx]
	seasonTitle := strings.TrimSpace(r.Title)
	if seasonTitle == "" {
		seasonTitle = primary.Title
	}
	return &VideoInfo{
		Bvid:     primary.Bvid,
		Title:    seasonTitle,
		Owner:    strings.TrimSpace(r.UpInfo.Name),
		Cover:    r.Cover,
		Duration: primary.Duration,
		Pages: []Page{{
			Cid:      primary.Cid,
			Page:     1,
			Title:    primary.Title,
			Duration: primary.Duration,
		}},
		Season: &Season{
			ID:       r.SeasonID,
			Title:    seasonTitle,
			Total:    len(episodes),
			Episodes: episodes,
		},
		Bangumi: true,
	}, nil
}

type playData struct {
	Quality    int     `json:"quality"`
	TimeLength float64 `json:"timelength"`
	Durl       []struct {
		URL    string `json:"url"`
		Size   int64  `json:"size"`
		Length int64  `json:"length"`
	} `json:"durl"`
}

type playResponse struct {
	Code    int       `json:"code"`
	Message string    `json:"message"`
	Data    playData  `json:"data"`
	Result  *playData `json:"result"`
}

func usablePlayData(resp *playResponse) *playData {
	if resp == nil || resp.Code != 0 {
		return nil
	}
	if resp.Result != nil && len(resp.Result.Durl) > 0 && strings.TrimSpace(resp.Result.Durl[0].URL) != "" {
		return resp.Result
	}
	if len(resp.Data.Durl) > 0 && strings.TrimSpace(resp.Data.Durl[0].URL) != "" {
		return &resp.Data
	}
	return nil
}

// CookieHeader serializes a cookie map into an HTTP Cookie header value.
func CookieHeader(cookies map[string]string) string {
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

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func (c *Client) rawGet(ctx context.Context, fullURL string, headers map[string]string) ([]byte, []*http.Cookie, int, error) {
	if fp := c.fingerprintCookie(ctx); fp != "" {
		merged := mergeCookies(headers["Cookie"], fp)
		if merged != headers["Cookie"] {
			headers = make(map[string]string, len(headers)+1)
			for k, v := range headers {
				headers[k] = v
			}
			headers["Cookie"] = merged
		}
	}
	return c.doGet(ctx, fullURL, headers)
}

// QRSession is a pending Bilibili QR-code login.
type QRSession struct {
	Key string
	URL string
}

// QRPollResult is the result of polling a Bilibili QR login.
type QRPollResult struct {
	Status       string // waiting | scanned | expired | confirmed
	Cookies      map[string]string
	RefreshToken string
	UID          string
	Name         string
	Avatar       string
}

// QRGenerate creates a new Bilibili web QR login session.
func (c *Client) QRGenerate(ctx context.Context) (*QRSession, error) {
	body, _, status, err := c.rawGet(ctx, c.passportBase+"/x/passport-login/web/qrcode/generate", map[string]string{
		"Referer": refererBase,
		"Origin":  "https://www.bilibili.com",
	})
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			URL string `json:"url"`
			Key string `json:"qrcode_key"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 || resp.Data.Key == "" || resp.Data.URL == "" {
		return nil, fmt.Errorf("%w: 获取二维码失败（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	return &QRSession{Key: resp.Data.Key, URL: resp.Data.URL}, nil
}

// QRPoll polls a pending Bilibili QR login session. On success it returns the
// captured login cookies plus the account profile (best-effort).
func (c *Client) QRPoll(ctx context.Context, key string) (*QRPollResult, error) {
	if strings.TrimSpace(key) == "" {
		return nil, fmt.Errorf("%w: 二维码信息不正确", ErrInvalidInput)
	}
	full := c.passportBase + "/x/passport-login/web/qrcode/poll?qrcode_key=" + url.QueryEscape(key)
	body, cookies, status, err := c.rawGet(ctx, full, map[string]string{
		"Referer": refererBase,
		"Origin":  "https://www.bilibili.com",
	})
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			URL          string `json:"url"`
			RefreshToken string `json:"refresh_token"`
			Timestamp    int64  `json:"timestamp"`
			Code         int    `json:"code"`
			Message      string `json:"message"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站接口返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	switch resp.Data.Code {
	case 86101:
		return &QRPollResult{Status: "waiting"}, nil
	case 86090:
		return &QRPollResult{Status: "scanned"}, nil
	case 86038:
		return &QRPollResult{Status: "expired"}, nil
	case 0:
		cmap := make(map[string]string, len(cookies))
		for _, ck := range cookies {
			if ck.Name != "" && ck.Value != "" {
				cmap[ck.Name] = ck.Value
			}
		}
		cookieHeader := CookieHeader(cmap)
		out := &QRPollResult{
			Status:       "confirmed",
			Cookies:      cmap,
			RefreshToken: resp.Data.RefreshToken,
			UID:          cmap["DedeUserID"],
		}
		if nav, err := c.FetchNav(ctx, cookieHeader); err == nil {
			if nav.UID != "" {
				out.UID = nav.UID
			}
			out.Name = nav.Name
			out.Avatar = nav.Avatar
		}
		if out.UID == "" {
			out.UID = "bili-" + shortHash(cookieHeader)
		}
		return out, nil
	default:
		return &QRPollResult{Status: "error"}, nil
	}
}

// NavProfile is the logged-in Bilibili account info.
type NavProfile struct {
	UID    string
	Name   string
	Avatar string
}

// FetchNav returns the logged-in Bilibili account profile for a cookie header.
func (c *Client) FetchNav(ctx context.Context, cookie string) (*NavProfile, error) {
	body, _, status, err := c.rawGet(ctx, c.apiBase+"/x/web-interface/nav", map[string]string{
		"Referer": refererBase,
		"Cookie":  cookie,
	})
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			IsLogin bool   `json:"isLogin"`
			Mid     int64  `json:"mid"`
			Uname   string `json:"uname"`
			Face    string `json:"face"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 || resp.Data.Mid == 0 {
		return nil, fmt.Errorf("%w: 获取 B 站账号信息失败", ErrUpstream)
	}
	return &NavProfile{
		UID:    strconv.FormatInt(resp.Data.Mid, 10),
		Name:   strings.TrimSpace(resp.Data.Uname),
		Avatar: strings.Replace(resp.Data.Face, "http://", "https://", 1),
	}, nil
}

// CheckLogin reports whether the cookie header still belongs to a logged-in
// Bilibili account. It returns false with a nil error when the upstream
// explicitly rejects the credential, and a non-nil error when the check could
// not be completed.
func (c *Client) CheckLogin(ctx context.Context, cookie string) (bool, error) {
	body, _, status, err := c.rawGet(ctx, c.apiBase+"/x/web-interface/nav", map[string]string{
		"Referer": refererBase,
		"Cookie":  cookie,
	})
	if err != nil {
		return false, err
	}
	if status < 200 || status >= 300 {
		return false, fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			IsLogin bool  `json:"isLogin"`
			Mid     int64 `json:"mid"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return false, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code == 0 && resp.Data.IsLogin && resp.Data.Mid != 0 {
		return true, nil
	}
	if resp.Code == 0 || resp.Code == -101 {
		return false, nil
	}
	return false, fmt.Errorf("%w: code %d", ErrUpstream, resp.Code)
}

// Play resolves a fresh progressive (audio+video) stream URL for bvid/cid.
// Results are cached briefly to avoid hammering Bilibili with concurrent
// clients resolving the same page.
func (c *Client) Play(ctx context.Context, bvid string, cid int64) (*PlayInfo, error) {
	return c.PlayWithCookie(ctx, bvid, cid, "")
}

// PlayWithCookie resolves a stream URL using an optional logged-in cookie
// header. With a binding cookie it requests 1080P first (qn=80) and falls back
// to the default quality if that fails.
func (c *Client) PlayWithCookie(ctx context.Context, bvid string, cid int64, cookie string) (*PlayInfo, error) {
	if !ValidBvid(bvid) || cid <= 0 {
		return nil, fmt.Errorf("%w: BV 号或 cid 不正确", ErrInvalidInput)
	}
	cookie = strings.TrimSpace(cookie)
	key := fmt.Sprintf("%s:%d:%s", bvid, cid, shortHash(cookie))
	now := time.Now()
	c.cacheMu.Lock()
	if hit, ok := c.cache[key]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		info := hit.info
		return &info, nil
	}
	c.cacheMu.Unlock()

	tryPlay := func(path string, qn int) (*playResponse, error) {
		q := url.Values{}
		q.Set("bvid", bvid)
		q.Set("cid", strconv.FormatInt(cid, 10))
		q.Set("qn", strconv.Itoa(qn))
		q.Set("fnval", "1")
		q.Set("platform", "html5")
		var resp playResponse
		ref := refererBase + "video/" + bvid + "/"
		if err := c.apiGetWithCookie(ctx, path+"?"+q.Encode(), &resp, ref, cookie); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	// fetch tries the regular UGC playurl endpoint first and falls back to the
	// PGC (番剧) endpoint, which returns its payload under "result".
	fetch := func(qn int) (*playResponse, *playData, error) {
		resp, err := tryPlay("/x/player/playurl", qn)
		if err != nil {
			return nil, nil, err
		}
		if data := usablePlayData(resp); data != nil {
			return resp, data, nil
		}
		pgc, err := tryPlay("/pgc/player/web/playurl", qn)
		if err != nil {
			return resp, nil, nil
		}
		if data := usablePlayData(pgc); data != nil {
			return pgc, data, nil
		}
		return pgc, nil, nil
	}

	qn := DefaultQuality
	if cookie != "" {
		qn = 80
	}
	resp, data, err := fetch(qn)
	if err != nil {
		return nil, err
	}
	if data == nil && qn != DefaultQuality {
		resp, data, err = fetch(DefaultQuality)
		if err != nil {
			return nil, err
		}
	}
	if data == nil {
		if resp != nil && resp.Code != 0 {
			return nil, fmt.Errorf("%w: B 站接口返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
		}
		return nil, fmt.Errorf("%w: 未获取到可播放的视频流", ErrUpstream)
	}
	info := PlayInfo{
		URL:      data.Durl[0].URL,
		Quality:  data.Quality,
		Duration: data.TimeLength / 1000,
	}
	c.cacheMu.Lock()
	// Opportunistically drop expired entries to bound memory.
	for k, v := range c.cache {
		if now.After(v.expires) {
			delete(c.cache, k)
		}
	}
	c.cache[key] = cachedPlay{info: info, expires: now.Add(playCacheTTL)}
	c.cacheMu.Unlock()
	return &info, nil
}

const danmakuCacheTTL = 10 * time.Minute

type cachedDanmaku struct {
	items   []DanmakuItem
	expires time.Time
}

// DanmakuItem is one Bilibili bullet comment.
type DanmakuItem struct {
	Time     float64 `json:"time"`
	Mode     int     `json:"mode"`
	Color    int     `json:"color"`
	FontSize int     `json:"fontSize"`
	Text     string  `json:"text"`
}

func decompressDanmaku(raw []byte, encoding string) []byte {
	switch strings.ToLower(strings.TrimSpace(encoding)) {
	case "deflate":
		if zr, err := zlib.NewReader(bytes.NewReader(raw)); err == nil {
			out, err := io.ReadAll(io.LimitReader(zr, 16<<20))
			_ = zr.Close()
			if err == nil {
				return out
			}
		}
		// Some Bilibili nodes send raw deflate without a zlib header.
		fr := flate.NewReader(bytes.NewReader(raw))
		out, err := io.ReadAll(io.LimitReader(fr, 16<<20))
		_ = fr.Close()
		if err == nil {
			return out
		}
	case "gzip":
		if gr, err := gzip.NewReader(bytes.NewReader(raw)); err == nil {
			out, err := io.ReadAll(io.LimitReader(gr, 16<<20))
			_ = gr.Close()
			if err == nil {
				return out
			}
		}
	}
	return raw
}

// Danmaku fetches and parses the danmaku XML for a page cid. Results are
// cached briefly since danmaku lists are mostly static.
func (c *Client) Danmaku(ctx context.Context, cid int64) ([]DanmakuItem, error) {
	if cid <= 0 {
		return nil, fmt.Errorf("%w: cid 不正确", ErrInvalidInput)
	}
	now := time.Now()
	c.cacheMu.Lock()
	if hit, ok := c.danmakuCache[cid]; ok && now.Before(hit.expires) {
		c.cacheMu.Unlock()
		return hit.items, nil
	}
	c.cacheMu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+"/x/v1/dm/list.so?oid="+strconv.FormatInt(cid, 10), nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", refererBase)
	req.Header.Set("Accept", "application/xml,text/xml,*/*")
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("%w: http %d", ErrUpstream, res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	raw = decompressDanmaku(raw, res.Header.Get("Content-Encoding"))

	var parsed struct {
		D []struct {
			P    string `xml:"p,attr"`
			Text string `xml:",chardata"`
		} `xml:"d"`
	}
	if err := xml.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	items := make([]DanmakuItem, 0, len(parsed.D))
	for _, d := range parsed.D {
		parts := strings.Split(d.P, ",")
		if len(parts) < 4 {
			continue
		}
		at, err := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		if err != nil {
			continue
		}
		mode, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
		fontSize, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
		color, _ := strconv.Atoi(strings.TrimSpace(parts[3]))
		text := strings.TrimSpace(d.Text)
		if text == "" {
			continue
		}
		items = append(items, DanmakuItem{
			Time:     at,
			Mode:     mode,
			Color:    color,
			FontSize: fontSize,
			Text:     text,
		})
	}
	c.cacheMu.Lock()
	for k, v := range c.danmakuCache {
		if now.After(v.expires) {
			delete(c.danmakuCache, k)
		}
	}
	c.danmakuCache[cid] = cachedDanmaku{items: items, expires: now.Add(danmakuCacheTTL)}
	c.cacheMu.Unlock()
	return items, nil
}

// ParseLiveRoom extracts a Bilibili live room id from a live URL or bare id.
func ParseLiveRoom(input string) (int64, bool) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return 0, false
	}
	if n, err := strconv.ParseInt(trimmed, 10, 64); err == nil && n > 0 {
		return n, true
	}
	if decoded, err := url.PathUnescape(trimmed); err == nil {
		trimmed = decoded
	}
	m := liveInputRe.FindStringSubmatch(trimmed)
	if len(m) > 1 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n > 0 {
			return n, true
		}
	}
	return 0, false
}

// LiveInfo is Bilibili live room metadata.
type LiveInfo struct {
	RoomID     int64
	ShortID    int64
	UID        int64
	Title      string
	Owner      string
	Cover      string
	AreaName   string
	LiveStatus int // 1 = live, 0 = offline, 2 = replay
	Online     int
}

type liveInitResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		RoomID     int64 `json:"room_id"`
		ShortID    int64 `json:"short_id"`
		UID        int64 `json:"uid"`
		LiveStatus int   `json:"live_status"`
	} `json:"data"`
}

func (c *Client) liveJSON(ctx context.Context, path string, dst any) error {
	body, _, status, err := c.rawGet(ctx, c.liveBase+path, map[string]string{
		"Referer": "https://live.bilibili.com/",
	})
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return nil
}

// ResolveLive fetches metadata for a Bilibili live room.
func (c *Client) ResolveLive(ctx context.Context, input string) (*LiveInfo, error) {
	roomID, ok := ParseLiveRoom(input)
	if !ok {
		return nil, fmt.Errorf("%w: 无法识别 B 站直播间链接或房间号", ErrInvalidInput)
	}
	var initResp liveInitResponse
	if err := c.liveJSON(ctx, "/room/v1/Room/room_init?id="+strconv.FormatInt(roomID, 10), &initResp); err != nil {
		return nil, err
	}
	if initResp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站直播接口返回错误（%d %s）", ErrUpstream, initResp.Code, strings.TrimSpace(initResp.Message))
	}
	realID := initResp.Data.RoomID
	if realID <= 0 {
		realID = roomID
	}
	var infoResp struct {
		Code int `json:"code"`
		Data struct {
			RoomID         int64  `json:"room_id"`
			Title          string `json:"title"`
			UserCover      string `json:"user_cover"`
			Keyframe       string `json:"keyframe"`
			AreaName       string `json:"area_name"`
			ParentAreaName string `json:"parent_area_name"`
			Online         int    `json:"online"`
			LiveStatus     int    `json:"live_status"`
		} `json:"data"`
	}
	cover := ""
	area := ""
	if err := c.liveJSON(ctx, "/room/v1/Room/get_info?room_id="+strconv.FormatInt(realID, 10), &infoResp); err == nil && infoResp.Code == 0 {
		cover = infoResp.Data.UserCover
		if cover == "" {
			cover = infoResp.Data.Keyframe
		}
		area = infoResp.Data.ParentAreaName
		if area == "" {
			area = infoResp.Data.AreaName
		}
	}
	owner := ""
	if initResp.Data.UID > 0 {
		var masterResp struct {
			Code int `json:"code"`
			Data struct {
				Info struct {
					Uname string `json:"uname"`
					Face  string `json:"face"`
				} `json:"info"`
			} `json:"data"`
		}
		if err := c.liveJSON(ctx, "/live_user/v1/Master/info?uid="+strconv.FormatInt(initResp.Data.UID, 10), &masterResp); err == nil && masterResp.Code == 0 {
			owner = strings.TrimSpace(masterResp.Data.Info.Uname)
		}
	}
	liveStatus := initResp.Data.LiveStatus
	if infoResp.Code == 0 && infoResp.Data.LiveStatus > 0 {
		liveStatus = infoResp.Data.LiveStatus
	}
	return &LiveInfo{
		RoomID:     realID,
		ShortID:    initResp.Data.ShortID,
		UID:        initResp.Data.UID,
		Title:      strings.TrimSpace(infoResp.Data.Title),
		Owner:      owner,
		Cover:      strings.Replace(cover, "http://", "https://", 1),
		AreaName:   strings.TrimSpace(area),
		LiveStatus: liveStatus,
		Online:     infoResp.Data.Online,
	}, nil
}

// LivePlayInfo is a freshly resolved live stream URL.
type LivePlayInfo struct {
	URL    string
	Format string // flv or hls
}

func (c *Client) liveURLDirectPlayable(ctx context.Context, rawURL string) bool {
	if strings.TrimSpace(rawURL) == "" {
		return false
	}
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return false
	}
	req.Header.Set("User-Agent", userAgent)
	client := &http.Client{Timeout: 4 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode == http.StatusOK || res.StatusCode == http.StatusPartialContent
}

// ResolveLivePlay fetches a fresh live stream URL for a room. When direct is
// true it prefers a CDN URL that works without a Bilibili Referer (browser
// direct playback); the server proxy handles the Referer-protected URL.
func (c *Client) ResolveLivePlay(ctx context.Context, roomID int64, direct bool) (*LivePlayInfo, error) {
	if roomID <= 0 {
		return nil, fmt.Errorf("%w: 直播间号不正确", ErrInvalidInput)
	}
	var initResp liveInitResponse
	if err := c.liveJSON(ctx, "/room/v1/Room/room_init?id="+strconv.FormatInt(roomID, 10), &initResp); err != nil {
		return nil, err
	}
	if initResp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站直播接口返回错误（%d %s）", ErrUpstream, initResp.Code, strings.TrimSpace(initResp.Message))
	}
	if initResp.Data.LiveStatus != 1 {
		return nil, ErrLiveOffline
	}
	realID := initResp.Data.RoomID
	if realID <= 0 {
		realID = roomID
	}
	var playResp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			Durl []struct {
				URL string `json:"url"`
			} `json:"durl"`
		} `json:"data"`
	}
	if err := c.liveJSON(ctx, "/room/v1/Room/playUrl?cid="+strconv.FormatInt(realID, 10)+"&quality=4&platform=web", &playResp); err != nil {
		return nil, err
	}
	if playResp.Code != 0 {
		return nil, fmt.Errorf("%w: B 站直播接口返回错误（%d %s）", ErrUpstream, playResp.Code, strings.TrimSpace(playResp.Message))
	}
	urls := make([]string, 0, len(playResp.Data.Durl))
	for _, d := range playResp.Data.Durl {
		if u := strings.TrimSpace(d.URL); u != "" {
			urls = append(urls, u)
		}
	}
	if len(urls) == 0 {
		return nil, fmt.Errorf("%w: 未获取到直播流地址", ErrUpstream)
	}
	chosen := urls[0]
	if direct {
		for i := len(urls) - 1; i >= 0; i-- {
			if c.liveURLDirectPlayable(ctx, urls[i]) {
				chosen = urls[i]
				break
			}
		}
	}
	format := "flv"
	lower := strings.ToLower(chosen)
	if strings.Contains(lower, ".m3u8") {
		format = "hls"
	}
	return &LivePlayInfo{URL: chosen, Format: format}, nil
}
