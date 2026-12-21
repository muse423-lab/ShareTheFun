package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/iptv"
	"sharethefun/server/internal/mediaproxy"
)

const iptvCacheTTL = 10 * time.Minute

type iptvCacheEntry struct {
	channels []iptv.Channel
	expires  time.Time
}

// iptvPlaylistCandidates maps the public iptv-org GitHub Pages URLs to the
// jsDelivr mirror first (the GitHub Pages host can be very slow), keeping the
// requested URL as a fallback.
func iptvPlaylistCandidates(playlistURL string) []string {
	u, err := url.Parse(playlistURL)
	if err != nil || !strings.EqualFold(u.Hostname(), "iptv-org.github.io") {
		return []string{playlistURL}
	}
	if !strings.HasPrefix(u.Path, "/iptv/") {
		return []string{playlistURL}
	}
	mirror := "https://cdn.jsdelivr.net/gh/iptv-org/iptv@gh-pages/" + strings.TrimPrefix(u.Path, "/iptv/")
	if u.RawQuery != "" {
		mirror += "?" + u.RawQuery
	}
	return []string{mirror, playlistURL}
}

func (s *Server) fetchIptvPlaylist(ctx context.Context, playlistURL string) ([]iptv.Channel, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := s.proxy.NewRequest(reqCtx, playlistURL, "")
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*")
	res, err := s.proxy.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("playlist http %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	channels, err := iptv.ParseM3U(bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if len(channels) == 0 {
		return nil, errors.New("playlist has no playable channels")
	}
	return channels, nil
}

func (s *Server) loadIptvPlaylist(ctx context.Context, playlistURL string) ([]iptv.Channel, error) {
	now := time.Now()
	s.iptvMu.Lock()
	if hit, ok := s.iptvCache[playlistURL]; ok && now.Before(hit.expires) {
		s.iptvMu.Unlock()
		return hit.channels, nil
	}
	s.iptvMu.Unlock()

	var (
		channels []iptv.Channel
		lastErr  error
	)
	for _, candidate := range iptvPlaylistCandidates(playlistURL) {
		channels, lastErr = s.fetchIptvPlaylist(ctx, candidate)
		if lastErr == nil {
			break
		}
		s.log.Warn("fetch iptv playlist candidate", "url", candidate, "error", lastErr)
	}
	if lastErr != nil {
		return nil, lastErr
	}

	s.iptvMu.Lock()
	for k, v := range s.iptvCache {
		if now.After(v.expires) {
			delete(s.iptvCache, k)
		}
	}
	s.iptvCache[playlistURL] = iptvCacheEntry{channels: channels, expires: now.Add(iptvCacheTTL)}
	s.iptvMu.Unlock()
	return channels, nil
}

// handleIptvChannels fetches (and caches) an IPTV M3U playlist and returns a
// filtered, paged slice of its channels for the IPTV picker.
func (s *Server) handleIptvChannels(c *gin.Context) {
	playlistURL := strings.TrimSpace(c.Query("url"))
	if playlistURL == "" {
		playlistURL = iptv.DefaultPlaylistURL
	}
	if err := mediaproxy.ValidateURL(c.Request.Context(), playlistURL); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_url", "播放列表链接格式不正确")
		return
	}
	channels, err := s.loadIptvPlaylist(c.Request.Context(), playlistURL)
	if err != nil {
		s.log.Warn("load iptv playlist", "url", playlistURL, "error", err)
		abortError(c, http.StatusBadGateway, "iptv_upstream", "获取 IPTV 播放列表失败，请稍后重试")
		return
	}

	groupSet := make(map[string]struct{})
	for _, ch := range channels {
		if ch.Group != "" {
			groupSet[ch.Group] = struct{}{}
		}
	}
	groups := make([]string, 0, len(groupSet))
	for g := range groupSet {
		groups = append(groups, g)
	}
	sort.Strings(groups)

	q := strings.ToLower(strings.TrimSpace(c.Query("q")))
	group := strings.TrimSpace(c.Query("group"))
	filtered := make([]iptv.Channel, 0, len(channels))
	for _, ch := range channels {
		if group != "" && ch.Group != group {
			continue
		}
		if q != "" &&
			!strings.Contains(strings.ToLower(ch.Name), q) &&
			!strings.Contains(strings.ToLower(ch.Group), q) {
			continue
		}
		filtered = append(filtered, ch)
	}

	limit := 100
	if v, err := strconv.Atoi(strings.TrimSpace(c.Query("limit"))); err == nil && v > 0 {
		limit = v
	}
	if limit > 200 {
		limit = 200
	}
	offset := 0
	if v, err := strconv.Atoi(strings.TrimSpace(c.Query("offset"))); err == nil && v > 0 {
		offset = v
	}
	items := make([]api.IptvChannel, 0)
	if offset < len(filtered) {
		end := offset + limit
		if end > len(filtered) {
			end = len(filtered)
		}
		for _, ch := range filtered[offset:end] {
			items = append(items, api.IptvChannel{Name: ch.Name, Url: ch.URL, Group: ch.Group})
		}
	}
	c.JSON(http.StatusOK, api.IptvChannelListResponse{
		Items:  items,
		Total:  len(filtered),
		Groups: groups,
	})
}
