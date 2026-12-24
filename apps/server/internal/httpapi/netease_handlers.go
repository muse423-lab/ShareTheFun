package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/netease"
)

func (s *Server) writeNeteaseError(c *gin.Context, err error, fallback string) {
	if errors.Is(err, netease.ErrInvalidInput) || errors.Is(err, netease.ErrUnplayable) {
		msg := err.Error()
		for _, prefix := range []string{netease.ErrInvalidInput.Error() + ": ", netease.ErrUnplayable.Error() + ": "} {
			if strings.HasPrefix(msg, prefix) {
				msg = strings.TrimPrefix(msg, prefix)
				break
			}
		}
		if msg == "" || msg == err.Error() {
			msg = fallback
		}
		code := "invalid_netease"
		status := http.StatusBadRequest
		if errors.Is(err, netease.ErrUnplayable) {
			code = "netease_unplayable"
		}
		abortError(c, status, code, msg)
		return
	}
	s.log.Warn("netease upstream error", "error", err)
	abortError(c, http.StatusBadGateway, "netease_upstream", fallback)
}

func (s *Server) handleNeteaseResolve(c *gin.Context) {
	input := strings.TrimSpace(c.Query("input"))
	if input == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入网易云歌曲/歌单链接或 ID")
		return
	}
	ctx := c.Request.Context()
	res, err := s.netease.Resolve(ctx, input)
	if err != nil {
		s.writeNeteaseError(c, err, "解析网易云内容失败，请稍后重试")
		return
	}
	resp := api.NeteaseResolveResponse{
		Kind:    res.Kind,
		Name:    res.Name,
		Creator: res.Creator,
		Cover:   res.Cover,
		Total:   res.Total,
	}
	user, _ := currentUser(c)
	bound := s.bindingCookie(ctx, user.ID, "netease") != ""
	if !bound {
		bound = s.roomSharedBinding(ctx, c.Query("room"), "netease", user.ID) != ""
	}
	for _, song := range res.Songs {
		playable := song.Playable
		if bound && song.Fee != 4 {
			// A bound NetEase account (own or shared by the room owner) can
			// play VIP tracks too.
			playable = true
		}
		resp.Songs = append(resp.Songs, api.NeteaseSong{
			Id:       song.ID,
			Name:     song.Name,
			Artists:  song.Artists,
			Album:    song.Album,
			Cover:    song.Cover,
			Duration: float32(song.Duration),
			Fee:      song.Fee,
			Vip:      song.Vip,
			Playable: playable,
		})
	}
	c.JSON(http.StatusOK, resp)
}

// playbackCredentialCandidates returns the binding cookies to try for a play
// request, in priority order: the caller's own binding, the room owner's shared
// binding, then no cookie (for free tracks). Duplicates and empty non-final
// entries are dropped.
func playbackCredentialCandidates(own, shared string) []string {
	candidates := make([]string, 0, 3)
	add := func(cookie string) {
		if cookie == "" {
			return
		}
		for _, existing := range candidates {
			if existing == cookie {
				return
			}
		}
		candidates = append(candidates, cookie)
	}
	add(own)
	add(shared)
	candidates = append(candidates, "")
	return candidates
}

func (s *Server) handleNeteasePlay(c *gin.Context) {
	id, err := strconv.ParseInt(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id <= 0 {
		abortError(c, http.StatusBadRequest, "invalid_input", "歌曲 ID 不正确")
		return
	}
	ctx := c.Request.Context()
	user, _ := currentUser(c)
	own := s.bindingCookie(ctx, user.ID, "netease")
	shared := s.roomSharedBinding(ctx, c.Query("room"), "netease", user.ID)
	var info *netease.PlayInfo
	var lastErr error
	for _, cookie := range playbackCredentialCandidates(own, shared) {
		got, err := s.netease.PlayWithCookie(ctx, id, cookie)
		if err == nil {
			info = got
			lastErr = nil
			break
		}
		lastErr = err
	}
	if info == nil {
		s.writeNeteaseError(c, lastErr, "获取歌曲播放地址失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.NeteasePlayResponse{Url: info.URL, Bitrate: info.Bitrate})
}

func (s *Server) handleNeteaseLyric(c *gin.Context) {
	id, err := strconv.ParseInt(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id <= 0 {
		abortError(c, http.StatusBadRequest, "invalid_input", "歌曲 ID 不正确")
		return
	}
	lyric, translation, err := s.netease.LyricWithTranslation(c.Request.Context(), id)
	if err != nil {
		s.writeNeteaseError(c, err, "获取歌词失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.NeteaseLyricResponse{Lyric: lyric, Translation: translation})
}
