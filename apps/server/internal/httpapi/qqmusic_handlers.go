package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/qqmusic"
)

func (s *Server) writeQQMusicError(c *gin.Context, err error, fallback string) {
	if errors.Is(err, qqmusic.ErrInvalidInput) || errors.Is(err, qqmusic.ErrUnplayable) {
		msg := err.Error()
		for _, prefix := range []string{qqmusic.ErrInvalidInput.Error() + ": ", qqmusic.ErrUnplayable.Error() + ": "} {
			if strings.HasPrefix(msg, prefix) {
				msg = strings.TrimPrefix(msg, prefix)
				break
			}
		}
		if msg == "" || msg == err.Error() {
			msg = fallback
		}
		code := "invalid_qqmusic"
		if errors.Is(err, qqmusic.ErrUnplayable) {
			code = "qqmusic_unplayable"
		}
		abortError(c, http.StatusBadRequest, code, msg)
		return
	}
	s.log.Warn("qq music upstream error", "error", err)
	abortError(c, http.StatusBadGateway, "qqmusic_upstream", fallback)
}

func (s *Server) handleQQMusicResolve(c *gin.Context) {
	input := strings.TrimSpace(c.Query("input"))
	if input == "" {
		abortError(c, http.StatusBadRequest, "invalid_input", "请输入 QQ 音乐歌曲/歌单链接或歌曲 mid")
		return
	}
	res, err := s.qqmusic.Resolve(c.Request.Context(), input)
	if err != nil {
		s.writeQQMusicError(c, err, "解析 QQ 音乐歌曲/歌单失败，请稍后重试")
		return
	}
	resp := api.QqResolveResponse{
		Kind:    res.Kind,
		Name:    res.Name,
		Creator: res.Creator,
		Cover:   res.Cover,
		Total:   res.Total,
	}
	for _, song := range res.Songs {
		resp.Songs = append(resp.Songs, api.QqSong{
			Mid:      song.Mid,
			Name:     song.Name,
			Artists:  song.Artists,
			Album:    song.Album,
			Cover:    song.Cover,
			Duration: float32(song.Duration),
			Vip:      song.Vip,
		})
	}
	c.JSON(http.StatusOK, resp)
}

func (s *Server) handleQQMusicPlay(c *gin.Context) {
	mid := strings.TrimSpace(c.Query("mid"))
	if !qqmusic.ValidMid(mid) {
		abortError(c, http.StatusBadRequest, "invalid_input", "歌曲 mid 不正确")
		return
	}
	ctx := c.Request.Context()
	user, _ := currentUser(c)
	own := s.bindingCookie(ctx, user.ID, "qq")
	shared := s.roomSharedBinding(ctx, c.Query("room"), "qq", user.ID)
	var info *qqmusic.PlayInfo
	var lastErr error
	for _, cookie := range playbackCredentialCandidates(own, shared) {
		got, err := s.qqmusic.PlayWithCookie(ctx, mid, cookie)
		if err == nil {
			info = got
			lastErr = nil
			break
		}
		lastErr = err
	}
	if info == nil {
		s.writeQQMusicError(c, lastErr, "获取歌曲播放地址失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.QqPlayResponse{Url: info.URL, Bitrate: info.Bitrate})
}

func (s *Server) handleQQMusicLyric(c *gin.Context) {
	mid := strings.TrimSpace(c.Query("mid"))
	if !qqmusic.ValidMid(mid) {
		abortError(c, http.StatusBadRequest, "invalid_input", "歌曲 mid 不正确")
		return
	}
	lyric, translation, err := s.qqmusic.LyricWithTranslation(c.Request.Context(), mid)
	if err != nil {
		s.writeQQMusicError(c, err, "获取歌词失败，请稍后重试")
		return
	}
	c.JSON(http.StatusOK, api.QqLyricResponse{Lyric: lyric, Translation: translation})
}
