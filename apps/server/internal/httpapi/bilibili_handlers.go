package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bilibili"
)

func (s *Server) writeBilibiliError(c *gin.Context, err error, fallback string) {
	if errors.Is(err, bilibili.ErrInvalidInput) {
		msg := strings.TrimPrefix(err.Error(), bilibili.ErrInvalidInput.Error()+": ")
		if msg == "" || msg == err.Error() {
			msg = fallback
		}
		abortError(c, http.StatusBadRequest, "invalid_bilibili", msg)
		return
	}
	s.log.Warn("bilibili upstream error", "error", err)
	abortError(c, http.StatusBadGateway, "bilibili_upstream", fallback)
}

// handleBilibiliResolve parses a BV id / bilibili URL into pages and the
// optional collection (ugc_season) for the add-video parse panel.
func (s *Server) handleBilibiliResolve(c *gin.Context) {
	input := strings.TrimSpace(c.Query("input"))
	if input == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入 BV 号、ep/ss 号、视频链接或直播间链接")
		return
	}
	if _, ok := bilibili.ParseLiveRoom(input); ok {
		live, err := s.bilibili.ResolveLive(c.Request.Context(), input)
		if err != nil {
			s.writeBilibiliError(c, err, "解析直播间失败，请检查链接或稍后重试")
			return
		}
		resp := api.BilibiliResolveResponse{
			Kind:  "live",
			Title: live.Title,
			Owner: live.Owner,
			Cover: live.Cover,
			Live: &api.BilibiliLiveInfo{
				RoomId:     live.RoomID,
				Title:      live.Title,
				Owner:      live.Owner,
				Cover:      live.Cover,
				LiveStatus: live.LiveStatus,
				Online:     live.Online,
				AreaName:   live.AreaName,
			},
		}
		c.JSON(http.StatusOK, resp)
		return
	}
	info, err := s.bilibili.Resolve(c.Request.Context(), input)
	if err != nil {
		s.writeBilibiliError(c, err, "解析视频失败，请检查 BV 号、ep/ss 号或稍后重试")
		return
	}
	kind := "video"
	if info.Bangumi {
		kind = "bangumi"
	}
	resp := api.BilibiliResolveResponse{
		Kind:     kind,
		Bvid:     info.Bvid,
		Title:    info.Title,
		Owner:    info.Owner,
		Cover:    info.Cover,
		Duration: float32(info.Duration),
	}
	for _, p := range info.Pages {
		resp.Pages = append(resp.Pages, api.BilibiliPage{
			Cid:      p.Cid,
			Page:     p.Page,
			Title:    p.Title,
			Duration: float32(p.Duration),
		})
	}
	if info.Season != nil {
		season := &api.BilibiliSeason{
			Id:    info.Season.ID,
			Title: info.Season.Title,
			Total: info.Season.Total,
		}
		for _, ep := range info.Season.Episodes {
			season.Episodes = append(season.Episodes, api.BilibiliEpisode{
				Bvid:     ep.Bvid,
				Cid:      ep.Cid,
				Title:    ep.Title,
				Duration: float32(ep.Duration),
				Page:     ep.Page,
				Vip:      ep.Vip,
			})
		}
		resp.Season = season
	}
	c.JSON(http.StatusOK, resp)
}

// handleBilibiliLivePlay resolves a fresh stream URL for a Bilibili live room.
func (s *Server) handleBilibiliLivePlay(c *gin.Context) {
	roomID, err := strconv.ParseInt(strings.TrimSpace(c.Query("roomId")), 10, 64)
	if err != nil || roomID <= 0 {
		abortError(c, http.StatusBadRequest, "invalid_input", "直播间号不正确")
		return
	}
	direct := strings.TrimSpace(c.Query("direct"))
	isDirect := direct == "1" || strings.EqualFold(direct, "true")
	info, err := s.bilibili.ResolveLivePlay(c.Request.Context(), roomID, isDirect)
	if err != nil {
		if errors.Is(err, bilibili.ErrLiveOffline) {
			abortError(c, http.StatusBadRequest, "bilibili_live_offline", "主播未开播")
			return
		}
		s.writeBilibiliError(c, err, "获取直播流地址失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.BilibiliLivePlayResponse{Url: info.URL, Format: info.Format})
}

// handleBilibiliDanmaku fetches danmaku for a Bilibili video page.
func (s *Server) handleBilibiliDanmaku(c *gin.Context) {
	cid, err := strconv.ParseInt(strings.TrimSpace(c.Query("cid")), 10, 64)
	if err != nil || cid <= 0 {
		abortError(c, http.StatusBadRequest, "invalid_input", "分P标识不正确")
		return
	}
	items, err := s.bilibili.Danmaku(c.Request.Context(), cid)
	if err != nil {
		s.writeBilibiliError(c, err, "获取弹幕失败，请稍后重试")
		return
	}
	resp := api.BilibiliDanmakuListResponse{Items: make([]api.BilibiliDanmakuItem, 0, len(items))}
	for _, it := range items {
		resp.Items = append(resp.Items, api.BilibiliDanmakuItem{
			Time:     float32(it.Time),
			Mode:     it.Mode,
			Color:    it.Color,
			FontSize: it.FontSize,
			Text:     it.Text,
		})
	}
	c.JSON(http.StatusOK, resp)
}

func (s *Server) handleBilibiliPlay(c *gin.Context) {
	bvid := strings.TrimSpace(c.Query("bvid"))
	cid, err := strconv.ParseInt(strings.TrimSpace(c.Query("cid")), 10, 64)
	if !bilibili.ValidBvid(bvid) || err != nil || cid <= 0 {
		abortError(c, http.StatusBadRequest, "invalid_input", "BV 号或分P标识不正确")
		return
	}
	ctx := c.Request.Context()
	user, _ := currentUser(c)
	own := s.bindingCookie(ctx, user.ID, "bilibili")
	shared := s.roomSharedBinding(ctx, c.Query("room"), "bilibili", user.ID)
	var best *bilibili.PlayInfo
	var lastErr error
	for _, cookie := range playbackCredentialCandidates(own, shared) {
		// Anonymous fallback only when no bound credential worked.
		if cookie == "" && best != nil {
			continue
		}
		got, err := s.bilibili.PlayWithCookie(ctx, bvid, cid, cookie)
		if err != nil {
			lastErr = err
			continue
		}
		if best == nil || got.Quality > best.Quality {
			best = got
		}
	}
	if best == nil {
		s.writeBilibiliError(c, lastErr, "获取视频播放地址失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.BilibiliPlayResponse{
		Url:      best.URL,
		Quality:  best.Quality,
		Duration: float32(best.Duration),
	})
}
