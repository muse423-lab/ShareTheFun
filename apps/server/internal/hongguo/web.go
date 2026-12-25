package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	defaultSiteBase  = "https://hongguoduanju.com"
	webOpTimeout     = 30 * time.Second
	webSearchAid     = "8662"
	webProbeAttempts = 20
)

// browserUA is a regular desktop browser user agent used for the official
// website's HTTP endpoints.
const browserUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

// WebProvider drives the real Hongguo website (hongguoduanju.com) in a
// headless Chromium/Edge browser. Page-context fetch calls are signed by the
// website's own SDK, so no request signing is implemented here.
type WebProvider struct {
	browserPath string
	timeout     time.Duration
	slot        chan struct{}

	mu      sync.Mutex
	browser *cdpBrowser
	logger  *slog.Logger

	bridge           AppBridge
	epCacheMu        sync.Mutex
	episodeDurations map[string]map[string]float64
}

// NewWebProvider creates a lazy web provider; the browser is launched on the
// first request and restarted if the connection dies.
func NewWebProvider(browserPath string, loggers ...*slog.Logger) *WebProvider {
	lg := slog.Default()
	if len(loggers) > 0 && loggers[0] != nil {
		lg = loggers[0]
	}
	return &WebProvider{browserPath: browserPath, timeout: webOpTimeout, slot: make(chan struct{}, 1), logger: lg}
}

// SetLogger overrides the logger used for non-sensitive diagnostics.
func (p *WebProvider) SetLogger(l *slog.Logger) {
	if l != nil {
		p.logger = l
	}
}

// SetAppBridge installs the optional mobile App bridge used to fetch full
// episode lists before falling back to the website's limited episode list.
func (p *WebProvider) SetAppBridge(bridge AppBridge) {
	p.bridge = bridge
}

// OpenHongguoMedia relays a prepared bridge media token for the HTTP handler.
func (p *WebProvider) OpenHongguoMedia(ctx context.Context, token, rangeHeader string) (*http.Response, error) {
	mediaBridge, ok := p.bridge.(AppBridgeMedia)
	if !ok {
		return nil, ErrDisabled
	}
	return mediaBridge.OpenMedia(ctx, token, rangeHeader)
}

func (p *WebProvider) logInfo(msg string, args ...any) {
	if p.logger != nil {
		p.logger.Info(msg, args...)
	}
}

// Close terminates the headless browser process and any App bridge child.
func (p *WebProvider) Close() error {
	p.mu.Lock()
	if p.browser != nil {
		_ = p.browser.close()
		p.browser = nil
	}
	bridge := p.bridge
	p.bridge = nil
	p.mu.Unlock()
	if closer, ok := bridge.(interface{ Close() error }); ok {
		_ = closer.Close()
	}
	return nil
}

func (p *WebProvider) resetBrowserLocked() {
	if p.browser != nil {
		_ = p.browser.close()
		p.browser = nil
	}
}

func (p *WebProvider) ensureBrowserLocked(ctx context.Context) (*cdpBrowser, error) {
	if p.browser != nil && !p.browser.isDead() {
		return p.browser, nil
	}
	p.resetBrowserLocked()
	b, err := startCDPBrowser(ctx, p.browserPath)
	if err != nil {
		return nil, err
	}
	p.browser = b
	return b, nil
}

// run serializes browser operations and retries once after a browser transport
// failure (restarting the browser).
func (p *WebProvider) run(ctx context.Context, credential, pageURL string, fn func(context.Context, *cdpBrowser) error) error {
	timeout := p.timeout
	if timeout <= 0 {
		timeout = webOpTimeout
	}
	// Bound both queuing behind another request and the operation itself.
	opCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if p.slot == nil {
		p.slot = make(chan struct{}, 1)
	}
	select {
	case p.slot <- struct{}{}:
		defer func() { <-p.slot }()
	case <-opCtx.Done():
		return fmt.Errorf("%w: 浏览器正忙，请稍后重试", ErrUpstream)
	}
	p.mu.Lock()
	defer p.mu.Unlock()

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		b, err := p.ensureBrowserLocked(opCtx)
		if err != nil {
			lastErr = err
			if attempt == 0 {
				continue
			}
			return err
		}
		err = b.clearAndSetCookies(opCtx, credential)
		if err == nil {
			err = p.preparePage(opCtx, b, pageURL)
		}
		if err == nil {
			err = fn(opCtx, b)
		}
		if err == nil {
			return nil
		}
		lastErr = err
		if attempt == 0 && isBrowserTransportError(err) {
			p.resetBrowserLocked()
			continue
		}
		return err
	}
	return lastErr
}

func (p *WebProvider) preparePage(ctx context.Context, b *cdpBrowser, pageURL string) error {
	if err := b.navigate(ctx, pageURL); err != nil {
		return err
	}
	if err := b.waitPageReady(ctx); err != nil {
		return err
	}
	return p.waitSDKReady(ctx, b)
}

// waitSDKReady probes the signed search API from the page context until the
// website's fetch wrapper is active and returns JSON.
func (p *WebProvider) waitSDKReady(ctx context.Context, b *cdpBrowser) error {
	probeURL := defaultSiteBase + "/api/search/result?aid=" + webSearchAid + "&query=test&query_type=0&offset=0&count=1"
	var lastReason string
	for attempt := 0; attempt < webProbeAttempts; attempt++ {
		if attempt == 8 {
			_ = b.reload(ctx)
			_ = b.waitPageReady(ctx)
		}
		res, err := b.fetchJSON(ctx, http.MethodGet, probeURL, nil)
		if err != nil {
			if isBrowserTransportError(err) {
				return err
			}
			lastReason = err.Error()
		} else if res.OK && res.Status == http.StatusOK &&
			strings.Contains(strings.ToLower(res.ContentType), "json") {
			return nil
		} else if res.OK {
			lastReason = fmt.Sprintf("status=%d content-type=%s", res.Status, res.ContentType)
		} else {
			lastReason = res.Error
		}
		if err := sleepCtx(ctx, 350*time.Millisecond); err != nil {
			return transportErr(err)
		}
	}
	if lastReason != "" {
		return fmt.Errorf("%w: 官网页面未就绪（%s）", ErrUpstream, lastReason)
	}
	return fmt.Errorf("%w: 官网页面未就绪", ErrUpstream)
}

func (p *WebProvider) Search(ctx context.Context, q string, page int, credential string) ([]Drama, bool, error) {
	q, err := ValidateSearchQuery(q, page)
	if err != nil {
		return nil, false, err
	}
	var items []Drama
	var hasMore bool
	err = p.run(ctx, credential, defaultSiteBase+"/", func(ctx context.Context, b *cdpBrowser) error {
		offset := (page - 1) * PageSize
		query := url.Values{}
		query.Set("aid", webSearchAid)
		query.Set("query", q)
		query.Set("query_type", "0")
		query.Set("offset", fmt.Sprintf("%d", offset))
		query.Set("count", fmt.Sprintf("%d", PageSize))
		target := defaultSiteBase + "/api/search/result?" + query.Encode()
		res, err := b.fetchJSON(ctx, http.MethodGet, target, nil)
		if err != nil {
			return err
		}
		if res == nil || !res.OK {
			return fmt.Errorf("%w: 搜索请求失败", ErrUpstream)
		}
		if res.Status != http.StatusOK {
			return mapStatusError(res.Status)
		}
		parsed, more, err := parseSearchResponse(res.Data, page)
		if err != nil {
			return err
		}
		items, hasMore = parsed, more
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	if items == nil {
		items = []Drama{}
	}
	return items, hasMore, nil
}

func mapStatusError(status int) error {
	switch status {
	case http.StatusBadRequest:
		return fmt.Errorf("%w: 请求参数不正确", ErrInvalidInput)
	case http.StatusNotFound:
		return fmt.Errorf("%w: 短剧或剧集不存在", ErrNotFound)
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusLocked:
		return fmt.Errorf("%w: 该内容需要登录或为受限内容", ErrLocked)
	default:
		return fmt.Errorf("%w: 官网请求失败（HTTP %d）", ErrUpstream, status)
	}
}

func (p *WebProvider) Episodes(ctx context.Context, dramaID, credential string) (*EpisodesResult, error) {
	dramaID = strings.TrimSpace(dramaID)
	if !ValidID(dramaID) {
		return nil, fmt.Errorf("%w: 短剧 ID 不正确", ErrInvalidInput)
	}
	if p.bridge != nil {
		bridgeRes, bridgeErr := p.bridge.Episodes(ctx, dramaID)
		if bridgeErr == nil && bridgeRes != nil && len(bridgeRes.Episodes) > 0 {
			p.rememberEpisodeDurations(dramaID, bridgeRes)
			p.logInfo("hongguo web episodes diagnostics",
				"dramaId", dramaID,
				"source", "app_bridge",
				"episodeCnt", len(bridgeRes.Episodes),
				"unlocked", len(bridgeRes.Episodes),
			)
			return bridgeRes, nil
		}
		p.logInfo("hongguo web episodes diagnostics",
			"dramaId", dramaID,
			"source", "app_bridge_fallback",
			"bridgeFailed", bridgeErr != nil,
		)
	}
	var result *EpisodesResult
	err := p.run(ctx, credential, defaultSiteBase+"/player/"+url.PathEscape(dramaID), func(ctx context.Context, b *cdpBrowser) error {
		page, err := waitRouterData(ctx, b)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				p.logInfo("hongguo web episodes diagnostics",
					"dramaId", dramaID,
					"credentialPresent", credential != "",
					"result", "not_found",
				)
			}
			return err
		}
		series := page.SeriesDetail
		if len(series) == 0 {
			return fmt.Errorf("%w: 未读取到短剧信息", ErrUpstream)
		}
		// Supplementary episode metadata (may include logged-in episodes).
		api := fetchEpisodeSummaries(ctx, b, dramaID)
		loggedIn, profileProbe := probeProfileLogin(ctx, b)
		accessibleVal, accessiblePresent := mapInt(series, "accessible_episode_cnt", "accessibleEpisodeCnt", "accessible_episode_count")
		episodeCntVal, episodeCntPresent := mapInt(series, "episode_cnt", "episodeCnt", "total_episodes", "totalEpisodes")
		p.logInfo("hongguo web episodes diagnostics",
			"dramaId", dramaID,
			"credentialPresent", credential != "",
			"profileLoggedIn", loggedIn,
			"profileProbe", profileProbe,
			"accessibleEpisodeCnt", accessibleVal,
			"accessibleEpisodeCntPresent", accessiblePresent,
			"episodeCnt", episodeCntVal,
			"episodeCntPresent", episodeCntPresent,
			"vidListLen", len(extractVidList(series)),
			"pageEpisodeSummaries", countEpisodeSummaries(page.EpisodeSummaries),
			"apiEpisodeSummariesStatus", api.Status,
			"apiEpisodeSummariesOK", api.OK,
			"episodeSummariesEnabled", api.Enabled,
			"episodeSummariesEnabledPresent", api.EnabledPresent,
			"apiEpisodeSummaries", api.Count,
			"apiFirstVidPresent", api.FirstVid != "",
		)
		fallbackDuration, _ := mapFloat(page.PublicVideoSeo, "durationSeconds", "duration_seconds", "duration")
		result = assembleEpisodesResult(dramaID, series, page.EpisodeSummaries, api.Summaries, api.FirstVid, fallbackDuration)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// assembleEpisodesResult builds the episode list from the player page's
// seriesDetail plus optional supplementary summaries from the signed API.
// Episodes without a known vid, or numbered above accessible_episode_cnt, are
// locked and use a non-playable "locked-<n>" placeholder id.
func assembleEpisodesResult(dramaID string, series map[string]json.RawMessage, pageSummaries, apiSummaries json.RawMessage, firstVid string, fallbackDuration float64) *EpisodesResult {
	meta := map[int]*episodeMeta{}
	maxFromPage := collectEpisodeSummaries(pageSummaries, meta, false)
	maxFromAPI := collectEpisodeSummaries(apiSummaries, meta, true)
	vidList := extractVidList(series)
	if strings.TrimSpace(firstVid) != "" {
		if e := meta[1]; e == nil {
			meta[1] = &episodeMeta{number: 1, vid: strings.TrimSpace(firstVid)}
		} else if e.vid == "" {
			e.vid = strings.TrimSpace(firstVid)
		}
	}

	total, hasTotal := mapInt(series, "episode_cnt", "episodeCnt", "total_episodes", "totalEpisodes")
	if !hasTotal || total <= 0 {
		total = maxInt(maxFromPage, maxFromAPI, len(vidList))
	}
	if extra := maxInt(maxFromPage, maxFromAPI, len(vidList)); extra > total {
		total = extra
	}
	accessible, hasAccessible := mapInt(series, "accessible_episode_cnt", "accessibleEpisodeCnt", "accessible_episode_count")
	if !hasAccessible {
		accessible = -1
	}
	seriesTitle := mapString(series, "series_name", "series_title", "name", "title")
	if seriesTitle == "" {
		seriesTitle = dramaID
	}
	seriesCover := mapString(series, "series_cover", "cover", "cover_url")
	seriesIntro := mapString(series, "series_intro", "intro", "description")
	episodes := make([]Episode, 0, total)
	for n := 1; n <= total; n++ {
		m := meta[n]
		vid := ""
		vidFromAPI := false
		title := ""
		cover := seriesCover
		duration := fallbackDuration
		if duration < 0 || duration > 24*3600 {
			duration = 0
		}
		if v := vidList[n]; v != "" {
			vid = v
		}
		if m != nil {
			if m.vid != "" {
				vid = m.vid
				vidFromAPI = m.vidFromAPI
			}
			if m.title != "" {
				title = m.title
			}
			if m.cover != "" {
				cover = m.cover
			}
			if m.duration > 0 {
				duration = m.duration
			}
		}
		// A vid coming from the official episode-summaries API is treated as
		// actually playable even when the SSR accessible count is lower (for
		// example when a logged-in account unlocks more episodes).
		locked := vid == "" || (accessible >= 0 && n > accessible && !vidFromAPI)
		epID := vid
		if locked {
			epID = fmt.Sprintf("locked-%d", n)
		}
		if title == "" {
			title = fmt.Sprintf("第%d集", n)
		}
		episodes = append(episodes, Episode{
			ID:       epID,
			Number:   n,
			Title:    title,
			Duration: duration,
			Cover:    cover,
			Locked:   locked,
		})
	}
	return &EpisodesResult{
		DramaID:     dramaID,
		Title:       seriesTitle,
		Cover:       seriesCover,
		Description: seriesIntro,
		Episodes:    episodes,
	}
}

func (p *WebProvider) rememberEpisodeDurations(seriesID string, res *EpisodesResult) {
	if res == nil || len(res.Episodes) == 0 {
		return
	}
	next := make(map[string]float64, len(res.Episodes))
	for _, ep := range res.Episodes {
		if ep.Duration > 0 {
			next[ep.ID] = ep.Duration
		}
	}
	if len(next) == 0 {
		return
	}
	p.epCacheMu.Lock()
	defer p.epCacheMu.Unlock()
	if p.episodeDurations == nil {
		p.episodeDurations = make(map[string]map[string]float64)
	}
	cur := p.episodeDurations[seriesID]
	if cur == nil {
		p.episodeDurations[seriesID] = next
		return
	}
	for id, duration := range next {
		cur[id] = duration
	}
}

func (p *WebProvider) lookupEpisodeDuration(seriesID, videoID string) float64 {
	p.epCacheMu.Lock()
	defer p.epCacheMu.Unlock()
	if p.episodeDurations == nil {
		return 0
	}
	return p.episodeDurations[seriesID][videoID]
}

func (p *WebProvider) Play(ctx context.Context, dramaID, episodeID, credential string) (*PlayInfo, error) {
	dramaID = strings.TrimSpace(dramaID)
	episodeID = strings.TrimSpace(episodeID)
	if !ValidID(dramaID) || !ValidID(episodeID) {
		return nil, fmt.Errorf("%w: 短剧或剧集 ID 不正确", ErrInvalidInput)
	}
	if strings.HasPrefix(strings.ToLower(episodeID), "locked-") {
		return nil, fmt.Errorf("%w: 该剧集为受限剧集，暂不可播放", ErrLocked)
	}
	if isNumericMobileVideoID(episodeID) {
		return p.playNumericEpisode(ctx, dramaID, episodeID, credential)
	}
	var info *PlayInfo
	err := p.run(ctx, credential, defaultSiteBase+"/player/"+url.PathEscape(dramaID)+"/"+url.PathEscape(episodeID), func(ctx context.Context, b *cdpBrowser) (retErr error) {
		credentialPresent := credential != ""
		pageExists := false
		pageErrKind := ""
		profileLoggedIn := false
		profileProbe := ""
		pageDuration := 0.0
		apiStatus := 0
		playResolved := false
		defer func() {
			p.logInfo("hongguo web play diagnostics",
				"dramaId", dramaID,
				"episodeId", episodeID,
				"credentialPresent", credentialPresent,
				"profileLoggedIn", profileLoggedIn,
				"profileProbe", profileProbe,
				"pageExists", pageExists,
				"pageErrorKind", pageErrKind,
				"pageDuration", pageDuration,
				"apiStatus", apiStatus,
				"playResolved", playResolved,
				"resultErrorKind", errorKind(retErr),
			)
		}()

		var pageErr error
		page, err := waitRouterData(ctx, b)
		if err == nil && page != nil {
			pageExists = len(page.SeriesDetail) > 0 || len(page.PublicVideoSeo) > 0
			if d, ok := mapFloat(page.PublicVideoSeo, "durationSeconds", "duration_seconds", "duration"); ok && d > 0 {
				pageDuration = d
			}
		} else if err != nil {
			pageErr = err
			pageErrKind = errorKind(err)
			if isBrowserTransportError(err) {
				return err
			}
		}
		profileLoggedIn, profileProbe = probeProfileLogin(ctx, b)
		if pageErr != nil && errors.Is(pageErr, ErrNotFound) {
			// The player page itself is an explicit not-found page.
			return pageErr
		}
		target := defaultSiteBase + "/api/video/protected/fallback-play-info?aid=" + webSearchAid
		res, err := b.fetchJSON(ctx, http.MethodPost, target, map[string]any{
			"item_id":       episodeID,
			"force_refresh": false,
		})
		if err != nil {
			return err
		}
		if res != nil {
			apiStatus = res.Status
		}
		playURL, respDuration, err := resolvePlayFetch(pageExists, pageErr, res)
		if err != nil {
			return err
		}
		duration := pageDuration
		if duration <= 0 {
			duration = respDuration
		}
		if duration < 0 || duration > 24*3600 {
			return fmt.Errorf("%w: 返回的时长不正确", ErrUpstream)
		}
		info = &PlayInfo{URL: playURL, Duration: duration}
		playResolved = true
		return nil
	})
	if err != nil {
		return nil, err
	}
	return info, nil
}

// ---- response mapping helpers (pure, unit-tested) ----

type episodeMeta struct {
	number     int
	vid        string
	vidFromAPI bool
	title      string
	duration   float64
	cover      string
}

type routerData struct {
	SeriesDetail     map[string]json.RawMessage
	PublicVideoSeo   map[string]json.RawMessage
	EpisodeSummaries json.RawMessage
}

const routerDataJS = `(() => {
  try {
    if (String(location.href || '').indexOf('chrome-error://') === 0) return { transient: true };
    let rd = window._ROUTER_DATA;
    if (typeof rd === 'string') { try { rd = JSON.parse(rd); } catch (e) {} }
    const ld = (rd && rd.loaderData) || {};
    const keys = Object.keys(ld);
    let node = null;
    for (const k of keys) {
      const v = ld[k];
      if (v && typeof v === 'object' && v.seriesDetail) { node = v; break; }
    }
    if (!node) {
      for (const k of keys) {
        const v = ld[k];
        if (v && typeof v === 'object' && (v.publicVideoSeo || v.episodeSummaries)) { node = v; break; }
      }
    }
    const nav = (typeof performance !== 'undefined' && performance.getEntriesByType)
      ? (performance.getEntriesByType('navigation')[0] || {}) : {};
    const navStatus = Number(nav.responseStatus || 0);
    const bodyText = ((document.body && document.body.innerText) || '').trim().slice(0, 300);
    if (!node) return { found: false, navStatus: navStatus, bodyText: bodyText, keys: keys.slice(0, 20) };
    return {
      found: true,
      navStatus: navStatus,
      seriesDetail: node.seriesDetail || {},
      publicVideoSeo: node.publicVideoSeo || {},
      episodeSummaries: node.episodeSummaries || []
    };
  } catch (e) { return { found: false, error: String(e) }; }
})()`

type routerEvalResponse struct {
	Found            bool            `json:"found"`
	Transient        bool            `json:"transient"`
	NavStatus        int             `json:"navStatus"`
	BodyText         string          `json:"bodyText"`
	Keys             []string        `json:"keys"`
	Error            string          `json:"error"`
	SeriesDetail     json.RawMessage `json:"seriesDetail"`
	PublicVideoSeo   json.RawMessage `json:"publicVideoSeo"`
	EpisodeSummaries json.RawMessage `json:"episodeSummaries"`
}

func isNotFoundRouterPage(resp routerEvalResponse) bool {
	if resp.NavStatus == http.StatusNotFound {
		return true
	}
	body := strings.ToLower(strings.TrimSpace(resp.BodyText))
	if body == "" {
		return false
	}
	return body == "not found" ||
		strings.Contains(body, "404 not found") ||
		strings.Contains(body, "页面不存在") ||
		strings.Contains(body, "内容不存在")
}

// decodeRouterDataEvaluation maps one page evaluation into router data,
// preserving the distinction between an explicit not-found page and transient
// loading/parse failures.
func decodeRouterDataEvaluation(raw json.RawMessage) (*routerData, error) {
	var resp routerEvalResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, &pageError{msg: "解析页面数据失败"}
	}
	if resp.Found {
		out := &routerData{EpisodeSummaries: resp.EpisodeSummaries}
		out.SeriesDetail, _ = decodeObject(resp.SeriesDetail)
		out.PublicVideoSeo, _ = decodeObject(resp.PublicVideoSeo)
		if len(out.SeriesDetail) == 0 && len(out.PublicVideoSeo) == 0 && len(bytesTrimSpace(resp.EpisodeSummaries)) == 0 {
			return nil, fmt.Errorf("%w: 页面数据为空", ErrUpstream)
		}
		return out, nil
	}
	if resp.Transient {
		return nil, fmt.Errorf("%w: 页面加载失败", ErrUpstream)
	}
	if isNotFoundRouterPage(resp) {
		return nil, fmt.Errorf("%w: 短剧或剧集不存在", ErrNotFound)
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%w: %s", ErrUpstream, resp.Error)
	}
	return nil, fmt.Errorf("%w: 页面未包含短剧数据", ErrUpstream)
}

func bytesTrimSpace(raw json.RawMessage) []byte {
	return []byte(strings.TrimSpace(string(raw)))
}

func waitRouterData(ctx context.Context, b *cdpBrowser) (*routerData, error) {
	var lastReason string
	for attempt := 0; attempt < 15; attempt++ {
		raw, err := b.evaluate(ctx, routerDataJS)
		if err != nil {
			if isBrowserTransportError(err) {
				return nil, err
			}
			lastReason = err.Error()
		} else {
			data, decErr := decodeRouterDataEvaluation(raw)
			if decErr == nil {
				return data, nil
			}
			if errors.Is(decErr, ErrNotFound) {
				return nil, decErr
			}
			lastReason = decErr.Error()
		}
		if err := sleepCtx(ctx, 300*time.Millisecond); err != nil {
			return nil, transportErr(err)
		}
	}
	if lastReason != "" {
		return nil, fmt.Errorf("%w: 未读取到页面数据（%s）", ErrUpstream, lastReason)
	}
	return nil, fmt.Errorf("%w: 未读取到页面数据", ErrUpstream)
}

// probeProfileLogin calls the official profile endpoint from the page
// context to determine whether the injected binding cookie authenticates.
// It returns only a boolean and a non-sensitive reason code for logs.
func probeProfileLogin(ctx context.Context, b *cdpBrowser) (bool, string) {
	target := defaultSiteBase + "/api/pc/profile?aid=" + webSearchAid
	res, err := b.fetchJSON(ctx, http.MethodGet, target, nil)
	if err != nil {
		return false, "request_error"
	}
	return profileLoggedInFromResponse(res)
}

func profileLoggedInFromResponse(res *pageFetchResult) (bool, string) {
	if res == nil || !res.OK {
		return false, "request_failed"
	}
	if res.Status != http.StatusOK {
		return false, fmt.Sprintf("http_%d", res.Status)
	}
	root, ok := decodeObject(res.Data)
	if !ok {
		return false, "invalid_response"
	}
	profileRaw, ok := root["profile"]
	if !ok {
		if data, okData := mapObject(root, "data"); okData {
			if v, okProfile := data["profile"]; okProfile {
				profileRaw, ok = v, true
			}
		}
		if !ok {
			return false, "missing_profile"
		}
	}
	if obj, ok := decodeObject(profileRaw); ok {
		if len(obj) == 0 {
			return false, "guest"
		}
		if login, ok := mapBool(obj, "is_login", "isLogin", "isLoginUser", "is_login_user"); ok && !login {
			return false, "guest"
		}
		return true, "logged_in"
	}
	if s, ok := rawString(profileRaw); ok && strings.TrimSpace(s) != "" && !strings.EqualFold(strings.TrimSpace(s), "null") {
		return true, "logged_in"
	}
	return false, "guest"
}

func errorKind(err error) string {
	switch {
	case err == nil:
		return ""
	case isBrowserTransportError(err):
		return "browser_transport"
	case errors.Is(err, ErrNotFound):
		return "not_found"
	case errors.Is(err, ErrLocked):
		return "locked"
	case errors.Is(err, ErrInvalidInput):
		return "invalid_input"
	case errors.Is(err, ErrUpstream):
		return "upstream"
	default:
		return "other"
	}
}

type episodeSummariesFetch struct {
	Summaries      json.RawMessage
	FirstVid       string
	Enabled        bool
	EnabledPresent bool
	Count          int
	Status         int
	OK             bool
}

func countEpisodeSummaries(raw json.RawMessage) int {
	if len(raw) == 0 {
		return 0
	}
	var arr []json.RawMessage
	if err := json.Unmarshal(raw, &arr); err != nil {
		return 0
	}
	return len(arr)
}

func fetchEpisodeSummaries(ctx context.Context, b *cdpBrowser, dramaID string) episodeSummariesFetch {
	out := episodeSummariesFetch{}
	target := defaultSiteBase + "/api/player/episode-summaries?series_id=" + url.QueryEscape(dramaID) + "&scope=all"
	res, err := b.fetchJSON(ctx, http.MethodGet, target, nil)
	if err != nil || res == nil {
		return out
	}
	out.Status = res.Status
	if !res.OK || res.Status != http.StatusOK {
		return out
	}
	root, ok := decodeObject(res.Data)
	if !ok {
		return out
	}
	out.OK = true
	if enabled, ok := mapBool(root, "episodeSummariesEnabled", "episode_summaries_enabled"); ok {
		out.Enabled = enabled
		out.EnabledPresent = true
	}
	if okField, ok := mapBool(root, "isSuccess", "is_success", "success"); ok && !okField {
		return out
	}
	summaries, _ := mapSlice(root, "episodeSummaries", "episode_summaries", "episodes")
	out.FirstVid = mapString(root, "firstVid", "first_vid")
	if len(summaries) > 0 {
		out.Count = len(summaries)
		out.Summaries, _ = json.Marshal(summaries)
	}
	return out
}

func collectEpisodeSummaries(raw json.RawMessage, out map[int]*episodeMeta, fromAPI bool) int {
	if len(raw) == 0 {
		return 0
	}
	var arr []json.RawMessage
	if err := json.Unmarshal(raw, &arr); err != nil {
		return 0
	}
	maxNum := 0
	for i, el := range arr {
		obj, ok := decodeObject(el)
		if !ok {
			continue
		}
		num, ok := mapInt(obj, "episode_no", "episodeNo", "episode_number", "episodeNumber", "number", "episode", "ep_no")
		if !ok || num <= 0 {
			num = i + 1
		}
		if num > maxNum {
			maxNum = num
		}
		meta := out[num]
		if meta == nil {
			meta = &episodeMeta{number: num}
			out[num] = meta
		}
		if vid := mapString(obj, "item_id", "itemId", "vid", "video_id", "videoId", "play_id", "playId"); vid != "" {
			meta.vid = vid
			if fromAPI {
				meta.vidFromAPI = true
			}
		}
		if title := mapString(obj, "title", "episode_title", "episodeTitle", "name"); title != "" {
			meta.title = title
		}
		if d, ok := mapFloat(obj, "duration", "video_duration", "videoDuration", "duration_seconds", "durationSeconds"); ok && d > 0 {
			meta.duration = d
		}
		if cover := mapString(obj, "cover", "cover_url", "coverUrl", "episode_cover", "episodeCover", "image"); cover != "" {
			meta.cover = cover
		}
	}
	return maxNum
}

func extractVidList(series map[string]json.RawMessage) map[int]string {
	out := map[int]string{}
	raw, ok := mapSlice(series, "vid_list", "vidList", "vids")
	if !ok {
		return out
	}
	for i, el := range raw {
		if s, ok := rawString(el); ok && strings.TrimSpace(s) != "" {
			out[i+1] = strings.TrimSpace(s)
			continue
		}
		if obj, ok := decodeObject(el); ok {
			if v := mapString(obj, "vid", "item_id", "itemId", "id"); v != "" {
				out[i+1] = v
			}
		}
	}
	return out
}

func parseSearchResponse(raw json.RawMessage, page int) ([]Drama, bool, error) {
	root, ok := decodeObject(raw)
	if !ok {
		return nil, false, fmt.Errorf("%w: 搜索响应格式不正确", ErrUpstream)
	}
	if inner, ok := mapObject(root, "data"); ok {
		if _, hasList := mapSlice(inner, "searchList", "search_list", "items"); hasList {
			root = inner
		}
	}
	itemsRaw, _ := mapSlice(root, "searchList", "search_list", "items")
	dramas := make([]Drama, 0, len(itemsRaw))
	for _, el := range itemsRaw {
		item, ok := decodeObject(el)
		if !ok {
			continue
		}
		vd, ok := mapObject(item, "video_data", "videoData")
		if !ok {
			vd = item
		}
		id := mapString(vd, "series_id", "seriesId", "id")
		if id == "" {
			id = mapString(item, "series_id", "seriesId", "id")
		}
		if id == "" {
			continue
		}
		title := mapString(vd, "series_title", "seriesTitle", "title", "name")
		if title == "" {
			title = mapString(item, "name", "title")
		}
		cover := mapString(vd, "series_cover", "seriesCover", "cover")
		if cover == "" {
			cover = mapString(item, "cover")
		}
		desc := mapString(vd, "series_intro", "seriesIntro", "intro", "description")
		if desc == "" {
			desc = mapString(item, "intro", "description")
		}
		var tags []string
		if rawTags, ok := mapSlice(vd, "category_list", "categoryList", "tags"); ok {
			tags = mapNamesRaw(rawTags)
		}
		if len(tags) == 0 {
			if rawTags, ok := mapSlice(item, "category_list", "categoryList", "tags"); ok {
				tags = mapNamesRaw(rawTags)
			}
		}
		if tags == nil {
			tags = []string{}
		}
		episodes, hasEpisodes := mapInt(vd, "episode_cnt", "episodeCnt", "total_episodes", "totalEpisodes")
		if !hasEpisodes {
			episodes, _ = mapInt(item, "episode_cnt", "episodeCnt")
		}
		dramas = append(dramas, Drama{
			ID:            id,
			Title:         title,
			Cover:         cover,
			Description:   desc,
			Tags:          tags,
			TotalEpisodes: episodes,
		})
	}
	hasMore, hasHasMore := mapBool(root, "hasMore", "has_more")
	if !hasHasMore {
		if totalPages, ok := mapInt(root, "totalPages", "total_pages"); ok {
			hasMore = page < totalPages
		} else if totalCount, ok := mapInt(root, "totalCount", "total_count"); ok {
			hasMore = page*PageSize < totalCount
		} else {
			hasMore = len(dramas) >= PageSize
		}
	}
	return dramas, hasMore, nil
}

func mapNamesRaw(arr []json.RawMessage) []string {
	out := make([]string, 0, len(arr))
	for _, el := range arr {
		if s, ok := rawString(el); ok {
			if s = strings.TrimSpace(s); s != "" {
				out = append(out, s)
			}
			continue
		}
		if obj, ok := decodeObject(el); ok {
			if s := mapString(obj, "name", "title", "text", "value"); s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

// extractPlayResponse maps a page-context fallback-play-info response to a
// stream URL and optional duration, returning hongguo sentinel errors.
func extractPlayResponse(res *pageFetchResult) (string, float64, error) {
	if res == nil {
		return "", 0, fmt.Errorf("%w: 官网播放解析无响应", ErrUpstream)
	}
	if !res.OK {
		return "", 0, fmt.Errorf("%w: 官网播放解析请求失败", ErrUpstream)
	}
	var root map[string]json.RawMessage
	if len(strings.TrimSpace(string(res.Data))) > 0 {
		root, _ = decodeObject(res.Data)
	}
	if res.Status != http.StatusOK {
		return "", 0, classifyPlayFailure(root, res.Status)
	}
	if root == nil {
		return "", 0, fmt.Errorf("%w: 播放解析响应格式不正确", ErrUpstream)
	}
	payload := root
	payloadIsRoot := true
	if nested, ok := mapObject(root, "data"); ok {
		if _, hasURL := nested["main_url"]; hasURL {
			payload = nested
			payloadIsRoot = false
		} else if _, hasURL := nested["mainUrl"]; hasURL {
			payload = nested
			payloadIsRoot = false
		}
	}
	playURL := mapString(payload, "main_url", "mainUrl", "url")
	if playURL == "" {
		if payloadIsRoot {
			return "", 0, classifyPlayFailure(payload, 0)
		}
		if err := classifyPlayFailure(payload, 0); !errors.Is(err, ErrUpstream) {
			return "", 0, err
		}
		return "", 0, classifyPlayFailure(root, 0)
	}
	u, err := url.ParseRequestURI(playURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", 0, fmt.Errorf("%w: 官网返回的播放地址不正确", ErrUpstream)
	}
	duration, _ := mapFloat(payload, "duration", "video_duration", "videoDuration", "duration_seconds", "durationSeconds")
	if duration <= 0 {
		if ms, ok := mapFloat(payload, "duration_ms", "durationMs"); ok && ms > 0 {
			duration = ms / 1000
		}
	}
	return playURL, duration, nil
}

// resolvePlayFetch combines the page-existence check with the play-info API
// response so missing drama/episode pages map to ErrNotFound while an existing
// episode page without public play info is treated as restricted.
func resolvePlayFetch(pageExists bool, pageErr error, res *pageFetchResult) (string, float64, error) {
	if errors.Is(pageErr, ErrNotFound) {
		return "", 0, pageErr
	}
	playURL, duration, err := extractPlayResponse(res)
	if err == nil {
		return playURL, duration, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return "", 0, err
	}
	if res != nil && res.Status == http.StatusNotFound {
		return "", 0, err
	}
	if pageExists {
		return "", 0, fmt.Errorf("%w: 该剧集暂不可公开播放，可能需要登录或为受限内容", ErrLocked)
	}
	if pageErr != nil {
		return "", 0, fmt.Errorf("%w: 官网播放信息不可用", ErrUpstream)
	}
	return "", 0, err
}

func classifyPlayFailure(root map[string]json.RawMessage, status int) error {
	statusText, detail := "", ""
	if root != nil {
		statusText = strings.ToLower(mapString(root, "error", "code", "status_code", "error_code", "err_code"))
		detail = strings.ToLower(mapString(root, "message", "msg", "error_message", "errmsg"))
	}
	combined := statusText + " " + detail
	switch {
	case status == http.StatusNotFound || statusText == "404" || statusText == "not_found" || statusText == "notfound":
		return fmt.Errorf("%w: 短剧或剧集不存在或暂无播放信息", ErrNotFound)
	case status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusLocked ||
		statusText == "401" || statusText == "403" || statusText == "423" || statusText == "locked" ||
		containsAny(combined, "locked", "login", "未登录", "登录", "受限", "锁定", "会员"):
		return fmt.Errorf("%w: 该剧集需要登录或为受限内容", ErrLocked)
	case containsAny(combined, "not_found", "not found", "notfound", "不存在", "下架", "public_fallback_unavailable", "unavailable"):
		return fmt.Errorf("%w: 短剧或剧集不存在或暂无播放信息", ErrNotFound)
	case statusText == "invalid_input" || statusText == "invalid_param" || statusText == "invalid_params" ||
		strings.Contains(detail, "参数"):
		return fmt.Errorf("%w: 播放参数不正确", ErrInvalidInput)
	case status != 0 && status != http.StatusOK:
		return fmt.Errorf("%w: 官网请求失败（HTTP %d）", ErrUpstream, status)
	default:
		return fmt.Errorf("%w: 官网未返回播放地址", ErrUpstream)
	}
}

func containsAny(s string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(s, n) {
			return true
		}
	}
	return false
}

func maxInt(values ...int) int {
	max := 0
	for _, v := range values {
		if v > max {
			max = v
		}
	}
	return max
}
