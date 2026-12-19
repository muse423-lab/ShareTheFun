package httpapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/mediaproxy"
	"sharethefun/server/internal/relay"
)

const maxPlaylistBytes = 4 << 20

// handleMediaProxy streams remote media through the server, rewriting HLS
// playlists so every nested request stays on the proxy. Nothing is cached.
func (s *Server) handleMediaProxy(c *gin.Context) {
	raw := strings.TrimSpace(c.Query("url"))
	if raw == "" {
		abortError(c, http.StatusBadRequest, "invalid_url", "缺少 url 参数")
		return
	}
	ctx := c.Request.Context()
	upReq, err := s.proxy.NewRequest(ctx, raw, c.GetHeader("Range"))
	if err != nil {
		if errors.Is(err, mediaproxy.ErrBadURL) {
			abortError(c, http.StatusBadRequest, "invalid_url", "媒体链接不合法")
		} else {
			abortError(c, http.StatusBadRequest, "blocked_url", "不支持内网或非公开地址")
		}
		return
	}

	resp, err := s.proxy.Do(upReq)
	if err != nil {
		s.log.Warn("media proxy upstream failed", "error", err)
		abortError(c, http.StatusBadGateway, "upstream_error", "媒体源无法访问")
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 && resp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
		abortError(c, http.StatusBadGateway, "upstream_error", fmt.Sprintf("媒体源返回 %d", resp.StatusCode))
		return
	}
	ct := resp.Header.Get("Content-Type")
	lowerCT := strings.ToLower(ct)
	if strings.Contains(lowerCT, "text/html") || strings.Contains(lowerCT, "application/xhtml") {
		abortError(c, http.StatusBadGateway, "unsupported_content", "不支持的内容类型")
		return
	}

	finalURL := resp.Request.URL
	if mediaproxy.IsPlaylist(ct, finalURL.Path) {
		if resp.StatusCode != http.StatusOK {
			abortError(c, http.StatusBadGateway, "upstream_error", "播放列表无法访问")
			return
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxPlaylistBytes+1))
		if readErr != nil || len(body) > maxPlaylistBytes {
			abortError(c, http.StatusBadGateway, "upstream_error", "播放列表读取失败或过大")
			return
		}
		rewritten := mediaproxy.RewritePlaylist(body, finalURL)
		if token := requestToken(c); token != "" {
			rewritten = []byte(strings.ReplaceAll(
				string(rewritten),
				mediaproxy.ProxyPath+"?url=",
				mediaproxy.ProxyPath+"?token="+url.QueryEscape(token)+"&url=",
			))
		}
		c.Header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
		c.Header("Cache-Control", "no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Status(http.StatusOK)
		_, _ = c.Writer.Write(rewritten)
		return
	}

	if ct == "" {
		ct = "application/octet-stream"
	}
	c.Header("Content-Type", ct)
	for _, h := range []string{"Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"} {
		if v := resp.Header.Get(h); v != "" {
			c.Header(h, v)
		}
	}
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Status(resp.StatusCode)

	flusher, _ := c.Writer.(http.Flusher)
	buf := make([]byte, 32*1024)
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

// handleRelayUpload accepts a local audio/video file for ephemeral synced playback.
func (s *Server) handleRelayUpload(c *gin.Context) {
	user, _ := currentUser(c)
	r, ok := s.roomByCode(c)
	if !ok {
		return
	}
	if _, ok := s.requireMember(c, r.ID, user.ID); !ok {
		return
	}

	limit := s.relay.MaxBytes()
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit+(2<<20))
	fileHeader, err := c.FormFile("file")
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			abortError(c, http.StatusRequestEntityTooLarge, "file_too_large", "文件超过大小上限")
			return
		}
		abortError(c, http.StatusBadRequest, "invalid_upload", "请选择要上传的音视频文件")
		return
	}
	if c.Request.MultipartForm != nil {
		defer func() { _ = c.Request.MultipartForm.RemoveAll() }()
	}
	if fileHeader.Size > limit {
		abortError(c, http.StatusRequestEntityTooLarge, "file_too_large", "文件超过大小上限")
		return
	}

	src, err := fileHeader.Open()
	if err != nil {
		abortError(c, http.StatusBadRequest, "invalid_upload", "无法读取上传的文件")
		return
	}
	defer src.Close()

	info, err := s.relay.Save(c.Request.Context(), r.ID, user.ID, fileHeader.Filename, fileHeader.Header.Get("Content-Type"), src)
	if err != nil {
		switch {
		case errors.Is(err, relay.ErrTooLarge):
			abortError(c, http.StatusRequestEntityTooLarge, "file_too_large", "文件超过大小上限")
		case errors.Is(err, relay.ErrUnsupportedType):
			abortError(c, http.StatusBadRequest, "unsupported_type", "只支持上传音频、视频或 .lrc 歌词文件")
		case errors.Is(err, relay.ErrEmpty):
			abortError(c, http.StatusBadRequest, "empty_file", "文件内容为空")
		default:
			s.log.Error("relay save", "error", err)
			abortError(c, http.StatusInternalServerError, "internal_error", "上传失败，请稍后再试")
		}
		return
	}

	c.JSON(http.StatusCreated, api.RelayFile{
		Id:   info.ID,
		Url:  info.URL,
		Name: info.Name,
		Size: info.Size,
		Mime: info.Mime,
	})
}

// handleRelayGet serves a room relayed file with Range support to room members.
func (s *Server) handleRelayGet(c *gin.Context) {
	user, _ := currentUser(c)
	fileParam := c.Param("file")
	id := fileParam
	if i := strings.Index(fileParam, "."); i >= 0 {
		id = fileParam[:i]
	}
	info, ok := s.relay.Get(id)
	if !ok || info.FileName != fileParam {
		abortError(c, http.StatusNotFound, "relay_not_found", "文件不存在或已过期")
		return
	}

	_, isMember, err := s.membership(c.Request.Context(), info.RoomID, user.ID)
	if err != nil {
		s.log.Error("relay membership check", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if !isMember {
		abortError(c, http.StatusForbidden, "not_member", "加入房间后才能访问此文件")
		return
	}

	f, err := os.Open(info.Path)
	if err != nil {
		abortError(c, http.StatusNotFound, "relay_not_found", "文件不存在或已过期")
		return
	}
	defer f.Close()

	c.Header("Content-Type", info.Mime)
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "private, max-age=3600")
	c.Header("Content-Disposition", "inline; filename*=UTF-8''"+url.PathEscape(info.Name))
	http.ServeContent(c.Writer, c.Request, info.Name, info.CreatedAt, f)
}
