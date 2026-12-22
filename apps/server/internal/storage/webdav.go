package storage

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
)

const webdavPropfindBody = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:getcontenttype/>
  </d:prop>
</d:propfind>`

func webdavFullPath(cfg Config, rel string) (string, error) {
	root, err := NormalizePath(cfg.RootPath)
	if err != nil {
		return "", err
	}
	rel, err = NormalizePath(rel)
	if err != nil {
		return "", err
	}
	return JoinPath(root, rel), nil
}

func (s *Service) webdavRequest(ctx context.Context, cfg Config, method, rawURL string, body io.Reader, headers map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, rawURL, body)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	username := strings.TrimSpace(cfg.Credentials.Username)
	password := cfg.Credentials.Password
	if username != "" || password != "" {
		req.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(username+":"+password)))
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return s.do(ctx, req)
}

type davMultistatus struct {
	Responses []davResponse `xml:"response"`
}

type davResponse struct {
	Href     string `xml:"href"`
	Propstat []struct {
		Prop   davProp `xml:"prop"`
		Status string  `xml:"status"`
	} `xml:"propstat"`
}

type davProp struct {
	DisplayName  string `xml:"displayname"`
	ResourceType struct {
		Collection *struct{} `xml:"collection"`
	} `xml:"resourcetype"`
	ContentLength int64  `xml:"getcontentlength"`
	LastModified  string `xml:"getlastmodified"`
	ContentType   string `xml:"getcontenttype"`
}

func (s *Service) listWebDAV(ctx context.Context, cfg Config, dir string) ([]Entry, error) {
	full, err := webdavFullPath(cfg, dir)
	if err != nil {
		return nil, err
	}
	target, err := serveURLPath(cfg.Endpoint, full)
	if err != nil {
		return nil, err
	}
	if !strings.HasSuffix(target, "/") {
		target += "/"
	}
	res, err := s.webdavRequest(ctx, cfg, "PROPFIND", target, bytes.NewBufferString(webdavPropfindBody), map[string]string{
		"Depth":        "1",
		"Content-Type": "application/xml; charset=utf-8",
		"Accept":       "application/xml, text/xml",
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusMultiStatus && res.StatusCode != http.StatusOK {
		if statusErr := classifyHTTPStatus(res.StatusCode); statusErr != nil {
			return nil, statusErr
		}
		return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	var multi davMultistatus
	if err := xml.Unmarshal(body, &multi); err != nil {
		return nil, fmt.Errorf("%w: WebDAV 返回内容无法解析", ErrUpstream)
	}
	selfPath := ""
	if parsed, err := url.Parse(target); err == nil {
		selfPath = strings.TrimSuffix(parsed.Path, "/")
	}
	out := make([]Entry, 0, len(multi.Responses))
	for _, r := range multi.Responses {
		var prop davProp
		found := false
		for _, ps := range r.Propstat {
			if strings.Contains(ps.Status, " 200 ") || ps.Status == "" {
				prop = ps.Prop
				found = true
				break
			}
		}
		if !found && len(r.Propstat) > 0 {
			prop = r.Propstat[0].Prop
		}
		hrefRaw := strings.TrimSpace(r.Href)
		if hrefRaw == "" {
			continue
		}
		hrefParsed, err := url.Parse(hrefRaw)
		if err != nil {
			continue
		}
		hrefPath, err := url.PathUnescape(hrefParsed.Path)
		if err != nil {
			hrefPath = hrefParsed.Path
		}
		hrefPath = strings.TrimSuffix(hrefPath, "/")
		if hrefPath == "" || hrefPath == selfPath {
			continue
		}
		name := path.Base(hrefPath)
		// Resolve child name relative to the requested directory when href
		// contains a longer/shorter prefix than expected.
		if selfPath != "" {
			if trimmed := strings.TrimPrefix(hrefPath, selfPath); trimmed != hrefPath {
				trimmed = strings.Trim(davUnescapePath(trimmed), "/")
				if trimmed != "" && !strings.Contains(trimmed, "/") {
					name = trimmed
				}
			}
		}
		if disp := strings.TrimSpace(prop.DisplayName); disp != "" && !strings.Contains(disp, "/") {
			name = disp
		}
		if name == "" || name == "." || name == ".." {
			continue
		}
		isDir := prop.ResourceType.Collection != nil || strings.HasSuffix(r.Href, "/")
		entry := Entry{
			Name:  name,
			Path:  ChildPath(dir, name),
			IsDir: isDir,
		}
		if !isDir {
			entry.Size = prop.ContentLength
		}
		if t := parseHTTPTime(prop.LastModified); !t.IsZero() {
			entry.ModifiedAt = t
		}
		out = append(out, entry)
	}
	return out, nil
}

func davUnescapePath(p string) string {
	if v, err := url.PathUnescape(p); err == nil {
		return v
	}
	return p
}

func (s *Service) openWebDAV(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	full, err := webdavFullPath(cfg, rel)
	if err != nil {
		return nil, err
	}
	if full == "" {
		return nil, fmt.Errorf("%w: 缺少文件路径", ErrInvalidConfig)
	}
	target, err := serveURLPath(cfg.Endpoint, full)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{"Accept": "*/*"}
	if rangeHeader != "" {
		headers["Range"] = rangeHeader
	}
	res, err := s.webdavRequest(ctx, cfg, http.MethodGet, target, nil, headers)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := classifyHTTPStatus(res.StatusCode); err != nil || res.StatusCode >= 400 {
		if res.Body != nil {
			_ = res.Body.Close()
		}
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, res.StatusCode)
	}
	return streamFromResponse(res), nil
}
