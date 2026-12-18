package httpapi

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
)

// registerStaticSPA serves the built frontend from cfg.WebDir. Existing files
// are returned directly; unknown non-API GET/HEAD paths fall back to
// index.html so client-side routing works. API paths never fall back.
func (s *Server) registerStaticSPA(r *gin.Engine) {
	root, err := filepath.Abs(strings.TrimSpace(s.cfg.WebDir))
	if err != nil {
		s.log.Warn("static web dir invalid", "dir", s.cfg.WebDir, "error", err)
		return
	}
	indexPath := filepath.Join(root, "index.html")
	if _, err := os.Stat(indexPath); err != nil {
		s.log.Warn("static web dir has no index.html", "dir", root, "error", err)
		return
	}
	s.log.Info("serving frontend static files", "dir", root, "index", indexPath)
	r.NoRoute(func(c *gin.Context) {
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Status(http.StatusNotFound)
			return
		}
		reqPath := c.Request.URL.Path
		if reqPath == "/api" || strings.HasPrefix(reqPath, "/api/") {
			c.JSON(http.StatusNotFound, gin.H{
				"error": gin.H{"code": "not_found", "message": "接口不存在"},
			})
			return
		}
		clean := path.Clean("/" + reqPath)
		rel := strings.TrimPrefix(clean, "/")
		if rel == "" || rel == "." {
			c.File(indexPath)
			return
		}
		candidate := filepath.Join(root, filepath.FromSlash(rel))
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			c.File(candidate)
			return
		}
		c.File(indexPath)
	})
}
