package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

type openListTime struct {
	time.Time
}

func (t *openListTime) UnmarshalJSON(b []byte) error {
	raw := strings.TrimSpace(string(b))
	if raw == "" || raw == "null" || raw == `""` {
		t.Time = time.Time{}
		return nil
	}
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		if s == "" {
			t.Time = time.Time{}
			return nil
		}
		if parsed, err := time.Parse(time.RFC3339Nano, s); err == nil {
			t.Time = parsed
			return nil
		}
		// Some drivers return "2006-01-02 15:04:05" without timezone.
		for _, layout := range []string{"2006-01-02 15:04:05", "2006-01-02T15:04:05"} {
			if parsed, err := time.ParseInLocation(layout, s, time.Local); err == nil {
				t.Time = parsed
				return nil
			}
		}
		t.Time = time.Time{}
		return nil
	}
	return nil
}

type openListEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

func openListBase(cfg Config) (string, error) {
	raw := strings.TrimSpace(cfg.Endpoint)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%w: OpenList 服务地址需为 http/https 地址", ErrInvalidConfig)
	}
	u.RawQuery = ""
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/"), nil
}

func openListFullPath(cfg Config, rel string) (string, error) {
	root, err := NormalizePath(cfg.RootPath)
	if err != nil {
		return "", err
	}
	rel, err = NormalizePath(rel)
	if err != nil {
		return "", err
	}
	full := JoinPath(root, rel)
	if full == "" {
		return "/", nil
	}
	return path.Clean("/" + full), nil
}

func mapOpenListFailure(status int, code int, message string) error {
	lower := strings.ToLower(strings.TrimSpace(message))
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden || code == 401 || code == 403:
		return ErrPermission
	case status == http.StatusNotFound || code == 404:
		return ErrNotFound
	case strings.Contains(lower, "not found") || strings.Contains(lower, "no such") ||
		strings.Contains(lower, "does not exist") || strings.Contains(lower, "not exist") ||
		strings.Contains(lower, "不存在"):
		return ErrNotFound
	case strings.Contains(lower, "permission") || strings.Contains(lower, "forbidden") ||
		strings.Contains(lower, "password is incorrect") || strings.Contains(lower, "无权"):
		return ErrPermission
	default:
		if status >= 400 || (code != 0 && code != 200) {
			if status >= 400 {
				return fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
			}
			return fmt.Errorf("%w: OpenList 返回 %d", ErrUpstream, code)
		}
		return fmt.Errorf("%w: OpenList 返回 %d", ErrUpstream, code)
	}
}

func (s *Service) openListLogin(ctx context.Context, cfg Config) (string, error) {
	base, err := openListBase(cfg)
	if err != nil {
		return "", err
	}
	username := strings.TrimSpace(cfg.Credentials.Username)
	password := cfg.Credentials.Password
	if username == "" || password == "" {
		return "", fmt.Errorf("%w: OpenList 缺少 Token 或用户名密码", ErrInvalidConfig)
	}
	payload, _ := json.Marshal(map[string]string{"username": username, "password": password})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/auth/login", bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	res, err := s.do(ctx, req)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	var env openListEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return "", fmt.Errorf("%w: OpenList 登录返回无法解析", ErrUpstream)
	}
	if res.StatusCode >= 400 || env.Code != 200 {
		return "", mapOpenListFailure(res.StatusCode, env.Code, env.Message)
	}
	var data struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil || strings.TrimSpace(data.Token) == "" {
		return "", fmt.Errorf("%w: OpenList 登录未返回 token", ErrUpstream)
	}
	s.storeOpenListToken(cfg.Endpoint, username, data.Token)
	return data.Token, nil
}

func (s *Service) openListToken(ctx context.Context, cfg Config) (string, error) {
	if token := strings.TrimSpace(cfg.Credentials.Token); token != "" {
		return token, nil
	}
	username := strings.TrimSpace(cfg.Credentials.Username)
	if cached := s.cachedOpenListToken(cfg.Endpoint, username); cached != "" {
		return cached, nil
	}
	return s.openListLogin(ctx, cfg)
}

func (s *Service) openListPost(ctx context.Context, cfg Config, apiPath string, payload any, out any) error {
	base, err := openListBase(cfg)
	if err != nil {
		return err
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	username := strings.TrimSpace(cfg.Credentials.Username)
	hasStaticToken := strings.TrimSpace(cfg.Credentials.Token) != ""
	for attempt := 0; attempt < 2; attempt++ {
		token, err := s.openListToken(ctx, cfg)
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+apiPath, bytes.NewReader(bodyBytes))
		if err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidConfig, err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "ShareTheFun/0.1")
		req.Header.Set("Authorization", token)
		res, err := s.do(ctx, req)
		if err != nil {
			return fmt.Errorf("%w: %v", ErrUpstream, err)
		}
		body, readErr := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		_ = res.Body.Close()
		if readErr != nil {
			return fmt.Errorf("%w: %v", ErrUpstream, readErr)
		}
		var env openListEnvelope
		if err := json.Unmarshal(body, &env); err != nil {
			if res.StatusCode >= 400 {
				return mapOpenListFailure(res.StatusCode, 0, "")
			}
			return fmt.Errorf("%w: OpenList 返回内容无法解析", ErrUpstream)
		}
		if (res.StatusCode == http.StatusUnauthorized || env.Code == 401) && !hasStaticToken && attempt == 0 {
			s.forgetOpenListToken(cfg.Endpoint, username)
			continue
		}
		if res.StatusCode >= 400 || env.Code != 200 {
			return mapOpenListFailure(res.StatusCode, env.Code, env.Message)
		}
		if out != nil {
			if err := json.Unmarshal(env.Data, out); err != nil {
				return fmt.Errorf("%w: OpenList 数据格式不正确", ErrUpstream)
			}
		}
		return nil
	}
	return ErrPermission
}

func (s *Service) listOpenList(ctx context.Context, cfg Config, dir string) ([]Entry, error) {
	full, err := openListFullPath(cfg, dir)
	if err != nil {
		return nil, err
	}
	var data struct {
		Content []struct {
			Name     string       `json:"name"`
			Size     int64        `json:"size"`
			IsDir    bool         `json:"is_dir"`
			Modified openListTime `json:"modified"`
		} `json:"content"`
	}
	if err := s.openListPost(ctx, cfg, "/api/fs/list", map[string]any{
		"path":     full,
		"password": "",
		"page":     1,
		"per_page": 0,
		"refresh":  false,
	}, &data); err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(data.Content))
	for _, item := range data.Content {
		name := strings.TrimSpace(item.Name)
		if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
			continue
		}
		out = append(out, Entry{
			Name:       name,
			Path:       ChildPath(dir, name),
			IsDir:      item.IsDir,
			Size:       item.Size,
			ModifiedAt: item.Modified.Time,
		})
	}
	return out, nil
}

func (s *Service) openOpenList(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	full, err := openListFullPath(cfg, rel)
	if err != nil {
		return nil, err
	}
	if full == "/" {
		return nil, fmt.Errorf("%w: 缺少文件路径", ErrInvalidConfig)
	}
	var data struct {
		Name   string `json:"name"`
		IsDir  bool   `json:"is_dir"`
		RawURL string `json:"raw_url"`
	}
	if err := s.openListPost(ctx, cfg, "/api/fs/get", map[string]any{
		"path":     full,
		"password": "",
	}, &data); err != nil {
		return nil, err
	}
	if data.IsDir {
		return nil, ErrNotFound
	}
	rawURL := strings.TrimSpace(data.RawURL)
	if rawURL == "" {
		return nil, fmt.Errorf("%w: OpenList 未返回下载地址", ErrUpstream)
	}
	base, err := url.Parse(cfg.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	ref, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	target := base.ResolveReference(ref)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "*/*")
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	if strings.EqualFold(target.Host, base.Host) {
		if token, err := s.openListToken(ctx, cfg); err == nil && token != "" {
			req.Header.Set("Authorization", token)
		}
	}
	res, err := s.do(ctx, req)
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
