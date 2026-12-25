package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/hongguo"
)

// newHongguoProvider selects the Hongguo backend from configuration:
//   - HONGGUO_PROVIDER=mock is an explicit test-only override using the
//     deterministic in-memory catalog;
//   - HONGGUO_API_BASE selects the optional HTTP upstream adapter;
//   - otherwise the real website is driven through a local headless browser;
//     if no browser is available the feature is disabled (never a mock fallback).
func newHongguoProvider(cfg config.Config, loggers ...*slog.Logger) hongguo.Provider {
	if strings.EqualFold(strings.TrimSpace(cfg.HongguoProvider), "mock") {
		return hongguo.NewMockProvider()
	}
	if base := strings.TrimSpace(cfg.HongguoAPIBase); base != "" {
		return hongguo.NewHTTPProvider(base, cfg.HongguoAPIKey)
	}
	browserPath := hongguo.DiscoverBrowserPath(cfg.HongguoBrowserPath)
	if browserPath == "" {
		return nil
	}
	provider := hongguo.NewWebProvider(browserPath, loggers...)
	var logger *slog.Logger
	if len(loggers) > 0 {
		logger = loggers[0]
	}
	if bridge := newHongguoAppBridge(cfg, logger); bridge != nil {
		provider.SetAppBridge(bridge)
	} else if logger != nil {
		logger.Info("hongguo app bridge disabled; using website episode list",
			"runtimeConfigured", strings.TrimSpace(cfg.HongguoRuntimeDir) != "",
			"externalBridgeConfigured", strings.TrimSpace(cfg.HongguoAppBridgeURL) != "",
		)
	}
	return provider
}

// newHongguoAppBridge selects the optional mobile App bridge. It stays disabled
// (nil) unless an external bridge URL is configured or the local runtime,
// bridge script and reference service modules are all present.
func newHongguoAppBridge(cfg config.Config, logger *slog.Logger) hongguo.AppBridge {
	bridge := hongguo.NewAppBridge(hongguo.AppBridgeOptions{
		RuntimeDir:    cfg.HongguoRuntimeDir,
		ScriptPath:    cfg.HongguoBridgeScript,
		ServiceDir:    cfg.HongguoBridgeServiceDir,
		DataDir:       cfg.HongguoBridgeDataDir,
		ExternalURL:   cfg.HongguoAppBridgeURL,
		ExternalToken: cfg.HongguoAppBridgeToken,
		Logger:        logger,
	})
	if bridge == nil {
		return nil
	}
	return bridge
}

func (s *Server) writeHongguoError(c *gin.Context, err error, fallback string) {
	switch {
	case errors.Is(err, hongguo.ErrDisabled):
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
	case errors.Is(err, hongguo.ErrInvalidInput):
		abortError(c, http.StatusBadRequest, "invalid_input", hongguo.UserMessage(err, fallback))
	case errors.Is(err, hongguo.ErrNotFound):
		abortError(c, http.StatusNotFound, "hongguo_not_found", hongguo.UserMessage(err, "短剧或剧集不存在"))
	case errors.Is(err, hongguo.ErrLocked):
		abortError(c, http.StatusBadRequest, "hongguo_locked", hongguo.UserMessage(err, "该剧集为受限剧集，暂不可播放"))
	default:
		s.log.Warn("hongguo upstream error", "error", err)
		abortError(c, http.StatusBadGateway, "hongguo_upstream", fallback)
	}
}

func (s *Server) handleHongguoConfig(c *gin.Context) {
	c.JSON(http.StatusOK, api.HongguoConfigResponse{Enabled: s.hongguo != nil})
}

// parseHongguoSearchQuery validates the keyword and page query parameters. All
// malformed values map to 400 invalid_input per the Hongguo API contract.
func parseHongguoSearchQuery(c *gin.Context) (q string, page int, ok bool) {
	q = strings.TrimSpace(c.Query("q"))
	if q == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入搜索关键词")
		return "", 0, false
	}
	if utf8.RuneCountInString(q) > hongguo.MaxQueryRunes {
		abortError(c, http.StatusBadRequest, "invalid_input", "搜索关键词不能超过 80 个字符")
		return "", 0, false
	}
	lower := strings.ToLower(q)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") {
		abortError(c, http.StatusBadRequest, "invalid_input", "只支持输入关键词搜索，不支持粘贴链接")
		return "", 0, false
	}
	page = 1
	if raw := strings.TrimSpace(c.Query("page")); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > hongguo.MaxPage {
			abortError(c, http.StatusBadRequest, "invalid_input", "页码需为 1–50 的整数")
			return "", 0, false
		}
		page = n
	}
	return q, page, true
}

func (s *Server) handleHongguoSearch(c *gin.Context) {
	if s.hongguo == nil {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
		return
	}
	q, page, ok := parseHongguoSearchQuery(c)
	if !ok {
		return
	}
	credential := s.userBindingCookie(c, "hongguo")
	user, _ := currentUser(c)
	credKey := ""
	if credential != "" {
		sum := sha256.Sum256([]byte(credential))
		credKey = hex.EncodeToString(sum[:4])
	}
	cacheKey := "hongguo:" + user.ID.String() + ":" + credKey + ":" + q + ":" + strconv.Itoa(page)
	s.serveCachedSearch(c, cacheKey, func() (any, error) {
		items, hasMore, err := s.hongguo.Search(c.Request.Context(), q, page, credential)
		if err != nil {
			return nil, err
		}
		resp := api.HongguoSearchResponse{
			Items:   make([]api.HongguoDrama, 0, len(items)),
			Page:    page,
			HasMore: hasMore,
		}
		for _, item := range items {
			row := api.HongguoDrama{
				Id:            item.ID,
				Title:         item.Title,
				TotalEpisodes: item.TotalEpisodes,
			}
			if item.Cover != "" {
				v := item.Cover
				row.Cover = &v
			}
			if item.Description != "" {
				v := item.Description
				row.Description = &v
			}
			if len(item.Tags) > 0 {
				tags := append([]string(nil), item.Tags...)
				row.Tags = &tags
			}
			resp.Items = append(resp.Items, row)
		}
		return resp, nil
	}, func(err error) {
		s.writeHongguoError(c, err, "搜索红果短剧失败，请稍后重试")
	})
}

func (s *Server) handleHongguoEpisodes(c *gin.Context) {
	if s.hongguo == nil {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
		return
	}
	dramaID := strings.TrimSpace(c.Query("dramaId"))
	if !hongguo.ValidID(dramaID) {
		abortError(c, http.StatusBadRequest, "invalid_input", "短剧 ID 不正确")
		return
	}
	res, err := s.hongguo.Episodes(c.Request.Context(), dramaID, s.userBindingCookie(c, "hongguo"))
	if err != nil {
		s.writeHongguoError(c, err, "获取红果短剧剧集失败，请稍后重试")
		return
	}
	if res == nil {
		abortError(c, http.StatusBadGateway, "hongguo_upstream", "获取红果短剧剧集失败，请稍后重试")
		return
	}
	resp := api.HongguoEpisodesResponse{
		DramaId:  res.DramaID,
		Title:    res.Title,
		Episodes: make([]api.HongguoEpisode, 0, len(res.Episodes)),
	}
	if resp.DramaId == "" {
		resp.DramaId = dramaID
	}
	if res.Cover != "" {
		v := res.Cover
		resp.Cover = &v
	}
	if res.Description != "" {
		v := res.Description
		resp.Description = &v
	}
	for _, ep := range res.Episodes {
		row := api.HongguoEpisode{
			Id:       ep.ID,
			Number:   ep.Number,
			Duration: ep.Duration,
			Locked:   ep.Locked,
		}
		if ep.Title != "" {
			v := ep.Title
			row.Title = &v
		}
		if ep.Cover != "" {
			v := ep.Cover
			row.Cover = &v
		}
		resp.Episodes = append(resp.Episodes, row)
	}
	c.JSON(http.StatusOK, resp)
}

func (s *Server) handleHongguoPlay(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if s.hongguo == nil {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
		return
	}
	dramaID := strings.TrimSpace(c.Query("dramaId"))
	episodeID := strings.TrimSpace(c.Query("episodeId"))
	if !hongguo.ValidID(dramaID) || !hongguo.ValidID(episodeID) {
		abortError(c, http.StatusBadRequest, "invalid_input", "短剧或剧集 ID 不正确")
		return
	}
	ctx := c.Request.Context()
	user, _ := currentUser(c)
	own := s.userBindingCookie(c, "hongguo")
	shared := ""
	if s.queries != nil {
		shared = s.roomSharedBinding(ctx, c.Query("room"), "hongguo", user.ID)
	}
	var info *hongguo.PlayInfo
	var lastErr error
	for _, credential := range playbackCredentialCandidates(own, shared) {
		got, err := s.hongguo.Play(ctx, dramaID, episodeID, credential)
		if err == nil {
			info = got
			lastErr = nil
			break
		}
		lastErr = err
	}
	if info == nil {
		s.writeHongguoError(c, lastErr, "获取红果短剧播放地址失败，请稍后重试")
		return
	}
	if info == nil || strings.TrimSpace(info.URL) == "" {
		abortError(c, http.StatusBadGateway, "hongguo_upstream", "获取红果短剧播放地址失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.HongguoPlayResponse{Url: info.URL, Duration: info.Duration})
}
