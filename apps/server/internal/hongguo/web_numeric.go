package hongguo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var numericMobileVideoIDRe = regexp.MustCompile(`^[0-9]{8,24}$`)

func isNumericMobileVideoID(id string) bool {
	return numericMobileVideoIDRe.MatchString(strings.TrimSpace(id))
}

// playNumericEpisode resolves a mobile numeric vid through the official
// website's signed play endpoints. Website player pages use v1_* ids, so the
// numeric branch skips player navigation entirely.
func (p *WebProvider) playNumericEpisode(ctx context.Context, dramaID, episodeID, credential string) (*PlayInfo, error) {
	var info *PlayInfo
	// Navigate to the series player page so the browser sends the official
	// Referer (/player/<seriesId>) for the signed playback API requests.
	err := p.run(ctx, credential, defaultSiteBase+"/player/"+url.PathEscape(dramaID), func(ctx context.Context, b *cdpBrowser) (retErr error) {
		credentialPresent := credential != ""
		fallbackStatus := 0
		playInfoStatus := 0
		playResolved := false
		defer func() {
			p.logInfo("hongguo web play diagnostics",
				"dramaId", dramaID,
				"episodeId", episodeID,
				"playMode", "numeric",
				"credentialPresent", credentialPresent,
				"fallbackStatus", fallbackStatus,
				"playInfoStatus", playInfoStatus,
				"playResolved", playResolved,
				"resultErrorKind", errorKind(retErr),
			)
		}()

		fallbackTarget := defaultSiteBase + "/api/video/protected/fallback-play-info?aid=" + webSearchAid
		firstRes, err := b.fetchJSON(ctx, http.MethodPost, fallbackTarget, map[string]any{
			"item_id":       episodeID,
			"force_refresh": false,
		})
		if err != nil {
			return err
		}
		if firstRes != nil {
			fallbackStatus = firstRes.Status
		}
		firstURL, firstDuration, firstErr := extractPlayResponse(firstRes)
		if firstErr == nil {
			return finishNumericPlay(&info, p, dramaID, episodeID, firstURL, firstDuration, &playResolved)
		}

		// 403/401 (or unavailable) on the public fallback may still resolve via
		// the protected play-info endpoint with the same signed page context.
		playInfoTarget := defaultSiteBase + "/api/video/protected/play-info?aid=" + webSearchAid
		secondRes, err := b.fetchJSON(ctx, http.MethodPost, playInfoTarget, map[string]any{
			"item_id":    episodeID,
			"series_id":  dramaID,
			"definition": "720p",
		})
		if err != nil {
			if isBrowserTransportError(err) {
				return err
			}
			return mergeNumericPlayErrors(firstRes, firstErr, nil, err)
		}
		if secondRes != nil {
			playInfoStatus = secondRes.Status
		}
		secondURL, secondDuration, secondErr := extractPlayInfoResponse(secondRes)
		if secondErr == nil {
			return finishNumericPlay(&info, p, dramaID, episodeID, secondURL, secondDuration, &playResolved)
		}
		return mergeNumericPlayErrors(firstRes, firstErr, secondRes, secondErr)
	})
	if err == nil {
		return info, nil
	}
	// Website playback routes may still reject episodes beyond the free preview
	// even with a bound cookie. When the mobile App bridge is available, try
	// resolving official mobile playback tracks with the user's cookie/token.
	if p.bridge != nil && (errors.Is(err, ErrLocked) || errors.Is(err, ErrUpstream)) {
		if bridgeInfo, bridgeErr := p.playViaAppBridge(ctx, dramaID, episodeID, credential); bridgeErr == nil && bridgeInfo != nil {
			return bridgeInfo, nil
		} else if bridgeErr != nil && errors.Is(bridgeErr, ErrUpstream) {
			return nil, bridgeErr
		}
	}
	return nil, err
}

func (p *WebProvider) playViaAppBridge(ctx context.Context, dramaID, episodeID, credential string) (*PlayInfo, error) {
	cookie, token := ParseCredential(credential)
	result, err := p.bridge.Play(ctx, dramaID, episodeID, cookie, token)
	if err != nil {
		p.logInfo("hongguo web play diagnostics",
			"dramaId", dramaID,
			"episodeId", episodeID,
			"playMode", "numeric",
			"source", "app_bridge_failed",
			"credentialPresent", cookie != "" || token != "",
		)
		return nil, err
	}
	info, found, encrypted := selectBridgePlayInfo(result, p.lookupEpisodeDuration(dramaID, episodeID))
	trackCount := 0
	if result != nil {
		trackCount = len(result.Tracks)
	}
	p.logInfo("hongguo web play diagnostics",
		"dramaId", dramaID,
		"episodeId", episodeID,
		"playMode", "numeric",
		"source", "app_bridge",
		"tracks", trackCount,
		"resolved", found,
		"encryptedOnly", encrypted && !found,
	)
	if found {
		return info, nil
	}
	if encrypted {
		if mediaBridge, ok := p.bridge.(AppBridgeMedia); ok {
			if track, okTrack := selectEncryptedBridgeTrack(result); okTrack {
				prepared, prepErr := mediaBridge.PrepareTrack(ctx, AppBridgePrepareRequest{
					SeriesID:   dramaID,
					Vid:        episodeID,
					URLs:       bridgeTrackURLs(track),
					Encrypt:    track.Encrypt,
					SpadeA:     strings.TrimSpace(track.SpadeA),
					CodecType:  track.CodecType,
					Definition: track.Definition,
					Size:       track.Size,
				})
				if prepErr != nil {
					p.logInfo("hongguo web play diagnostics",
						"dramaId", dramaID,
						"episodeId", episodeID,
						"playMode", "numeric",
						"source", "app_bridge_prepare_failed",
						"tracks", trackCount,
						"resultErrorKind", errorKind(prepErr),
					)
					if errors.Is(prepErr, ErrInvalidInput) {
						return nil, prepErr
					}
					return nil, fmt.Errorf("%w: 红果 App 播放源处理失败，请稍后重试", ErrUpstream)
				}
				if prepared == nil || !bridgeMediaTokenRe.MatchString(prepared.Token) {
					return nil, fmt.Errorf("%w: 红果 App 播放源处理失败，请稍后重试", ErrUpstream)
				}
				duration := p.lookupEpisodeDuration(dramaID, episodeID)
				if duration < 0 || duration > 24*3600 {
					duration = 0
				}
				if duration <= 0 && prepared.Duration > 0 && prepared.Duration < 24*3600 {
					duration = prepared.Duration
				}
				p.logInfo("hongguo web play diagnostics",
					"dramaId", dramaID,
					"episodeId", episodeID,
					"playMode", "numeric",
					"source", "app_bridge_prepared",
					"tracks", trackCount,
					"resolved", true,
					"size", prepared.Size,
				)
				return &PlayInfo{URL: "/api/v1/hongguo/media/" + prepared.Token, Duration: duration}, nil
			}
		}
		return nil, fmt.Errorf("%w: 红果 App 加密播放线路暂不支持", ErrUpstream)
	}
	return nil, fmt.Errorf("%w: 红果 App 未返回可播放线路", ErrUpstream)
}

// selectEncryptedBridgeTrack chooses the best encrypted mobile track following
// the same codec/resolution preferences as selectBridgePlayInfo.
func selectEncryptedBridgeTrack(result *AppBridgePlayResult) (AppBridgeTrack, bool) {
	if result == nil {
		return AppBridgeTrack{}, false
	}
	bestScore := -1
	var best AppBridgeTrack
	found := false
	for _, track := range result.Tracks {
		if !track.Encrypt || strings.TrimSpace(track.SpadeA) == "" {
			continue
		}
		if len(bridgeTrackURLs(track)) == 0 {
			continue
		}
		score := 0
		switch strings.ToLower(strings.TrimSpace(track.CodecType)) {
		case "avc1", "avc", "h264", "mp4":
			score += 5000
		case "hevc", "h265", "hvc1", "bytevc1":
			score += 1000
		default:
			score += 100
		}
		if track.MainURL != "" && strings.HasPrefix(strings.TrimSpace(track.MainURL), "https://") {
			score += 50
		}
		if d := resolutionScore(track.Definition, track.Width, track.Height); d > 0 {
			score += d
		}
		if score > bestScore {
			bestScore = score
			best = track
			found = true
		}
	}
	return best, found
}

func bridgeTrackURLs(track AppBridgeTrack) []string {
	urls := make([]string, 0, 5)
	for _, raw := range append([]string{track.MainURL}, track.BackupURLs...) {
		candidate := strings.TrimSpace(raw)
		if candidate == "" || !strings.HasPrefix(candidate, "https://") {
			continue
		}
		duplicate := false
		for _, existing := range urls {
			if existing == candidate {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		urls = append(urls, candidate)
		if len(urls) == 5 {
			break
		}
	}
	return urls
}

// selectBridgePlayInfo chooses a directly playable (unencrypted) track URL.
// MP4/H.264 compatible tracks and higher resolutions are preferred; encrypted
// tracks are never returned as playable URLs.
func selectBridgePlayInfo(result *AppBridgePlayResult, cachedDuration float64) (info *PlayInfo, found bool, sawEncrypted bool) {
	if result == nil {
		return nil, false, false
	}
	bestScore := -1
	var bestURL string
	for _, track := range result.Tracks {
		if track.Encrypt {
			sawEncrypted = true
			continue
		}
		playURL := ""
		for _, candidate := range append([]string{track.MainURL}, track.BackupURLs...) {
			candidate = strings.TrimSpace(candidate)
			if isAbsoluteHTTPURL(candidate) {
				playURL = candidate
				break
			}
		}
		if playURL == "" {
			continue
		}
		score := 0
		switch strings.ToLower(strings.TrimSpace(track.CodecType)) {
		case "avc1", "avc", "h264", "mp4":
			score += 5000
		case "hevc", "h265", "hvc1":
			score += 1000
		}
		if track.MainURL != "" && strings.TrimSpace(track.MainURL) == playURL {
			score += 50
		}
		if d := resolutionScore(track.Definition, track.Width, track.Height); d > 0 {
			score += d
		}
		if score > bestScore {
			bestScore = score
			bestURL = playURL
		}
	}
	if bestURL == "" {
		return nil, false, sawEncrypted
	}
	duration := cachedDuration
	if duration < 0 || duration > 24*3600 {
		duration = 0
	}
	return &PlayInfo{URL: bestURL, Duration: duration}, true, sawEncrypted
}

func resolutionScore(definition string, width, height int) int {
	if width > 0 && height > 0 {
		short := width
		if height < short {
			short = height
		}
		return short
	}
	def := strings.ToLower(strings.TrimSpace(definition))
	def = strings.TrimSuffix(def, "p")
	if n, err := strconv.Atoi(def); err == nil && n > 0 {
		return n
	}
	return 0
}

func finishNumericPlay(info **PlayInfo, p *WebProvider, dramaID, episodeID, rawURL string, responseDuration float64, resolved *bool) error {
	playURL := strings.TrimSpace(rawURL)
	u, err := url.ParseRequestURI(playURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("%w: 官网返回的播放地址不正确", ErrUpstream)
	}
	duration := responseDuration
	if duration <= 0 {
		duration = p.lookupEpisodeDuration(dramaID, episodeID)
	}
	if duration < 0 || duration > 24*3600 {
		return fmt.Errorf("%w: 返回的时长不正确", ErrUpstream)
	}
	*info = &PlayInfo{URL: playURL, Duration: duration}
	*resolved = true
	return nil
}

// extractPlayInfoResponse parses the protected play-info endpoint. It first
// applies the standard fallback response mapping, then tolerates known nested
// player-model shapes by searching for a playable http(s) URL.
func extractPlayInfoResponse(res *pageFetchResult) (string, float64, error) {
	playURL, duration, err := extractPlayResponse(res)
	if err == nil {
		return playURL, duration, nil
	}
	if res == nil || !res.OK || res.Status != http.StatusOK || !errors.Is(err, ErrUpstream) {
		return "", 0, err
	}
	if foundURL, ok := findPlayableURLInJSON(res.Data); ok {
		if dur, ok := findNumberKeyInJSON(res.Data, "duration", "video_duration", "duration_seconds", "videoDuration"); ok {
			return foundURL, dur, nil
		}
		return foundURL, 0, nil
	}
	return "", 0, err
}

func findPlayableURLInJSON(raw json.RawMessage) (string, bool) {
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return "", false
	}
	preferred := []string{"main_url", "mainUrl", "play_url", "playUrl", "video_url", "videoUrl", "url"}
	for _, key := range preferred {
		if found, ok := findStringForKey(root, key, 0, 5); ok {
			if isAbsoluteHTTPURL(found) {
				return found, true
			}
		}
	}
	return "", false
}

func findStringForKey(node any, key string, depth, maxDepth int) (string, bool) {
	if depth > maxDepth || node == nil {
		return "", false
	}
	switch v := node.(type) {
	case map[string]any:
		if raw, ok := v[key]; ok {
			if s, ok := raw.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s), true
			}
		}
		for _, child := range v {
			if s, ok := findStringForKey(child, key, depth+1, maxDepth); ok {
				return s, true
			}
		}
	case []any:
		for _, child := range v {
			if s, ok := findStringForKey(child, key, depth+1, maxDepth); ok {
				return s, true
			}
		}
	}
	return "", false
}

func findNumberKeyInJSON(raw json.RawMessage, keys ...string) (float64, bool) {
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return 0, false
	}
	for _, key := range keys {
		if value, ok := findNumberForKey(root, key, 0, 5); ok {
			return value, true
		}
	}
	return 0, false
}

func findNumberForKey(node any, key string, depth, maxDepth int) (float64, bool) {
	if depth > maxDepth || node == nil {
		return 0, false
	}
	switch v := node.(type) {
	case map[string]any:
		if raw, ok := v[key]; ok {
			switch n := raw.(type) {
			case float64:
				if n > 0 {
					return n, true
				}
			case string:
				if parsed, err := strconv.ParseFloat(strings.TrimSpace(n), 64); err == nil && parsed > 0 {
					return parsed, true
				}
			}
		}
		for _, child := range v {
			if num, ok := findNumberForKey(child, key, depth+1, maxDepth); ok {
				return num, true
			}
		}
	case []any:
		for _, child := range v {
			if num, ok := findNumberForKey(child, key, depth+1, maxDepth); ok {
				return num, true
			}
		}
	}
	return 0, false
}

func isAbsoluteHTTPURL(raw string) bool {
	u, err := url.ParseRequestURI(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func mergeNumericPlayErrors(firstRes *pageFetchResult, firstErr error, secondRes *pageFetchResult, secondErr error) error {
	if (firstRes != nil && firstRes.Status == http.StatusNotFound) || (secondRes != nil && secondRes.Status == http.StatusNotFound) {
		return fmt.Errorf("%w: 短剧或剧集不存在或暂不可播放", ErrNotFound)
	}
	if errors.Is(firstErr, ErrNotFound) || errors.Is(secondErr, ErrNotFound) {
		return fmt.Errorf("%w: 短剧或剧集不存在或暂不可播放", ErrNotFound)
	}
	if errors.Is(firstErr, ErrLocked) || errors.Is(secondErr, ErrLocked) {
		return fmt.Errorf("%w: 该剧集需要登录或为受限内容", ErrLocked)
	}
	if errors.Is(firstErr, ErrInvalidInput) || errors.Is(secondErr, ErrInvalidInput) {
		return fmt.Errorf("%w: 播放参数不正确", ErrInvalidInput)
	}
	return fmt.Errorf("%w: 官网播放解析失败", ErrUpstream)
}
