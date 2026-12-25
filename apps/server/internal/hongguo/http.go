package hongguo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	defaultHTTPTimeout = 10 * time.Second
	maxResponseBytes   = 4 << 20
)

// HTTPProvider adapts an external Hongguo-compatible HTTP API.
//
// Endpoints (all GET, optional `Authorization: Bearer <apiKey>`):
//   - {base}/search?q=&page=            -> { items: [Drama], hasMore: bool }
//   - {base}/dramas/{dramaId}/episodes  -> EpisodesResult
//   - {base}/play?dramaId=&episodeId=   -> { url, duration }
type HTTPProvider struct {
	baseURL string
	apiKey  string
	client  *http.Client
}

// NewHTTPProvider builds an HTTP provider for baseURL. The caller is expected
// to pass an absolute http(s) URL; otherwise requests fail with ErrUpstream.
func NewHTTPProvider(baseURL, apiKey string) *HTTPProvider {
	return &HTTPProvider{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:  strings.TrimSpace(apiKey),
		client:  &http.Client{Timeout: defaultHTTPTimeout},
	}
}

type searchWire struct {
	Items   []Drama `json:"items"`
	HasMore bool    `json:"hasMore"`
}

func (p *HTTPProvider) Search(ctx context.Context, q string, page int, _ string) ([]Drama, bool, error) {
	q, err := ValidateSearchQuery(q, page)
	if err != nil {
		return nil, false, err
	}
	query := url.Values{}
	query.Set("q", q)
	query.Set("page", fmt.Sprintf("%d", page))
	var out searchWire
	if err := p.getJSON(ctx, "/search", query, &out); err != nil {
		return nil, false, err
	}
	if out.Items == nil {
		out.Items = []Drama{}
	}
	for i := range out.Items {
		if out.Items[i].Tags == nil {
			out.Items[i].Tags = []string{}
		}
	}
	return out.Items, out.HasMore, nil
}

func (p *HTTPProvider) Episodes(ctx context.Context, dramaID, _ string) (*EpisodesResult, error) {
	dramaID = strings.TrimSpace(dramaID)
	if !ValidID(dramaID) {
		return nil, fmt.Errorf("%w: 短剧 ID 不正确", ErrInvalidInput)
	}
	var out EpisodesResult
	if err := p.getJSON(ctx, "/dramas/"+url.PathEscape(dramaID)+"/episodes", nil, &out); err != nil {
		return nil, err
	}
	if out.DramaID == "" {
		out.DramaID = dramaID
	}
	if out.Episodes == nil {
		out.Episodes = []Episode{}
	}
	return &out, nil
}

func (p *HTTPProvider) Play(ctx context.Context, dramaID, episodeID, _ string) (*PlayInfo, error) {
	dramaID = strings.TrimSpace(dramaID)
	episodeID = strings.TrimSpace(episodeID)
	if !ValidID(dramaID) || !ValidID(episodeID) {
		return nil, fmt.Errorf("%w: 短剧或剧集 ID 不正确", ErrInvalidInput)
	}
	query := url.Values{}
	query.Set("dramaId", dramaID)
	query.Set("episodeId", episodeID)
	var out PlayInfo
	if err := p.getJSON(ctx, "/play", query, &out); err != nil {
		return nil, err
	}
	out.URL = strings.TrimSpace(out.URL)
	u, err := url.ParseRequestURI(out.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("%w: 上游未返回有效的播放地址", ErrUpstream)
	}
	if out.Duration < 0 || out.Duration > 24*3600 {
		return nil, fmt.Errorf("%w: 上游返回的时长不正确", ErrUpstream)
	}
	return &out, nil
}

type upstreamErrorBody struct {
	Code    string `json:"code"`
	Error   string `json:"error"`
	Message string `json:"message"`
}

func (p *HTTPProvider) getJSON(ctx context.Context, path string, query url.Values, dst any) error {
	if p.baseURL == "" {
		return fmt.Errorf("%w: 未配置上游地址", ErrUpstream)
	}
	base, err := url.Parse(p.baseURL)
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Host == "" {
		return fmt.Errorf("%w: 上游地址配置不正确", ErrUpstream)
	}
	endpoint := p.baseURL + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("Accept", "application/json")
	if p.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.apiKey)
	}
	res, err := p.client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return mapUpstreamStatus(res.StatusCode, body)
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("%w: 上游返回数据格式不正确", ErrUpstream)
	}
	return nil
}

func mapUpstreamStatus(status int, body []byte) error {
	var eb upstreamErrorBody
	_ = json.Unmarshal(body, &eb)
	code := strings.ToLower(strings.TrimSpace(eb.Code))
	if code == "" {
		code = strings.ToLower(strings.TrimSpace(eb.Error))
	}
	detail := strings.TrimSpace(eb.Message)
	withDetail := func(sentinel error, fallback string) error {
		if detail == "" {
			detail = fallback
		}
		return fmt.Errorf("%w: %s", sentinel, detail)
	}
	switch code {
	case "locked":
		return withDetail(ErrLocked, "该剧集为受限剧集，暂不可播放")
	case "not_found":
		return withDetail(ErrNotFound, "短剧不存在")
	case "invalid_input":
		return withDetail(ErrInvalidInput, "请求参数不正确")
	}
	switch status {
	case http.StatusBadRequest:
		return withDetail(ErrInvalidInput, "请求参数不正确")
	case http.StatusNotFound:
		return withDetail(ErrNotFound, "短剧不存在")
	case http.StatusLocked, http.StatusForbidden:
		return withDetail(ErrLocked, "该剧集为受限剧集，暂不可播放")
	default:
		return fmt.Errorf("%w: http %d", ErrUpstream, status)
	}
}
