package httpapi

import (
	"context"
	"net/http"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

var hongguoMediaTokenRe = regexp.MustCompile(`^[0-9a-f]{32,64}$`)

// hongguoMediaOpener streams a prepared Hongguo media token from the bridge.
type hongguoMediaOpener interface {
	OpenHongguoMedia(ctx context.Context, token, rangeHeader string) (*http.Response, error)
}

// handleHongguoMedia relays a decrypted/transcoded episode from the local App
// bridge to the authenticated browser, preserving Range semantics.
func (s *Server) handleHongguoMedia(c *gin.Context) {
	token := strings.TrimSpace(c.Param("token"))
	if !hongguoMediaTokenRe.MatchString(token) {
		abortError(c, http.StatusNotFound, "hongguo_media_not_found", "播放缓存不存在或已失效")
		return
	}
	opener, ok := s.hongguo.(hongguoMediaOpener)
	if !ok || s.hongguo == nil {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
		return
	}
	resp, err := opener.OpenHongguoMedia(c.Request.Context(), token, c.GetHeader("Range"))
	if err != nil {
		s.log.Warn("hongguo media open failed", "error", err)
		abortError(c, http.StatusBadGateway, "hongguo_upstream", "播放源暂时无法访问，请重新播放")
		return
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK, http.StatusPartialContent:
	case http.StatusRequestedRangeNotSatisfiable:
		if v := resp.Header.Get("Content-Range"); v != "" {
			c.Header("Content-Range", v)
		}
		c.Header("Accept-Ranges", "bytes")
		c.Status(http.StatusRequestedRangeNotSatisfiable)
		return
	case http.StatusNotFound, http.StatusGone:
		abortError(c, http.StatusNotFound, "hongguo_media_not_found", "播放缓存已失效，请重新播放")
		return
	default:
		s.log.Warn("hongguo media upstream status", "status", resp.StatusCode)
		abortError(c, http.StatusBadGateway, "hongguo_upstream", "播放源暂时无法访问，请重新播放")
		return
	}
	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "video/mp4"
	}
	c.Header("Content-Type", contentType)
	for _, header := range []string{"Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"} {
		if value := resp.Header.Get(header); value != "" {
			c.Header(header, value)
		}
	}
	c.Header("Cache-Control", "private, max-age=600")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Status(resp.StatusCode)
	if c.Request.Method == http.MethodHead {
		return
	}
	flusher, _ := c.Writer.(http.Flusher)
	buf := make([]byte, 64*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, writeErr := c.Writer.Write(buf[:n]); writeErr != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if readErr != nil {
			return
		}
	}
}
