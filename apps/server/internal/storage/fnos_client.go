package storage

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Protocol constants for the fnOS upstream endpoints. These are client
// identifiers shared by all fnOS clients; they are never logged or exposed.
const (
	fnosSignSalt      = "NDzZTVxnRKP8Z0jXg1VAMonaG8akvh"
	fnosVideoAPIKey   = "16CCEB3D-AB42-077D-36A1-F355324E4237"
	fnosMusicAPIKey   = "6D5602D4-A342-4799-A0F0-BB795E7167D0"
	fnosVideoClient   = "web"
	fnosVideoVersion  = "640"
	fnosLoginAppName  = "trimemedia-web"
	fnosDeviceID      = "sharethefun-server"
	fnosSessionTTL    = 12 * time.Hour
	fnosSideVideo     = "video"
	fnosSideMusic     = "music"
	fnosMusicPageSize = 100
	fnosVideoPageSize = 50
	fnosMaxPages      = 50
)

type fnosSession struct {
	token   string
	expires time.Time
}

func fnosConfigFingerprint(cfg Config) string {
	h := sha256.New()
	for _, part := range []string{
		KindFnos,
		strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"),
		strings.TrimSpace(cfg.Credentials.Username),
		cfg.Credentials.Password,
	} {
		_, _ = h.Write([]byte(part))
		_, _ = h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func fnosSessionKey(cfg Config, side string) string {
	return fnosConfigFingerprint(cfg) + ":" + side
}

func fnosBaseURL(cfg Config) (*url.URL, error) {
	raw := strings.TrimSpace(cfg.Endpoint)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("%w: 飞牛服务地址需为 http/https 地址", ErrInvalidConfig)
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	u.RawQuery = ""
	u.Fragment = ""
	return u, nil
}

func fnosValidateConfig(cfg Config) error {
	if _, err := fnosBaseURL(cfg); err != nil {
		return err
	}
	if strings.TrimSpace(cfg.Credentials.Username) == "" || cfg.Credentials.Password == "" {
		return fmt.Errorf("%w: 缺少飞牛 fnOS 用户名或密码", ErrInvalidConfig)
	}
	return nil
}

func fnosBuildURL(cfg Config, apiPath string, query url.Values) (*url.URL, error) {
	base, err := fnosBaseURL(cfg)
	if err != nil {
		return nil, err
	}
	raw := strings.TrimRight(base.String(), "/") + "/" + strings.TrimLeft(apiPath, "/")
	if len(query) > 0 {
		raw += "?" + query.Encode()
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("%w: 飞牛请求地址不正确", ErrInvalidConfig)
	}
	return u, nil
}

func fnosMD5Hex(data []byte) string {
	sum := md5.Sum(data)
	return hex.EncodeToString(sum[:])
}

// fnosQueryHash implements the upstream GET query digest: parameters are
// sorted by key (via url.Values.Encode), spaces become %20, then the string is
// QueryUnescape'd and hashed with MD5.
func fnosQueryHash(q url.Values) string {
	if len(q) == 0 {
		return fnosMD5Hex(nil)
	}
	enc := q.Encode()
	enc = strings.ReplaceAll(enc, "+", "%20")
	if decoded, err := url.QueryUnescape(enc); err == nil {
		enc = decoded
	}
	return fnosMD5Hex([]byte(enc))
}

func fnosBodyHash(body []byte) string {
	return fnosMD5Hex(body)
}

func fnosRequestHash(method string, query url.Values, body []byte) string {
	switch strings.ToUpper(method) {
	case http.MethodPost, http.MethodPut, http.MethodPatch:
		return fnosBodyHash(body)
	default:
		return fnosQueryHash(query)
	}
}

func fnosSignPayload(apiKey, path, nonce, timestamp, hash string) string {
	raw := fnosSignSalt + "_" + path + "_" + nonce + "_" + timestamp + "_" + hash + "_" + apiKey
	return fnosMD5Hex([]byte(raw))
}

func fnosNonce() string {
	const alphabet = "0123456789"
	out := make([]byte, 6)
	if _, err := rand.Read(out); err != nil {
		n := time.Now().UnixNano()
		for i := range out {
			out[i] = byte(n >> (uint(i) * 5))
		}
	}
	for i := range out {
		out[i] = alphabet[int(out[i])%len(alphabet)]
	}
	return string(out)
}

func fnosAuthxHeader(method string, u *url.URL, query url.Values, body []byte, apiKey string) string {
	nonce := fnosNonce()
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	path := "/"
	if u != nil && u.Path != "" {
		path = u.Path
	}
	hash := fnosRequestHash(method, query, body)
	sign := fnosSignPayload(apiKey, path, nonce, ts, hash)
	return "nonce=" + nonce + "&timestamp=" + ts + "&sign=" + sign
}

func fnosNetworkError(err error) error {
	return fmt.Errorf("%w: %w", ErrUpstream, fmt.Errorf("%w: %w", ErrNetwork, err))
}

// errFnosLoginRejected marks errors from the login endpoints themselves (as
// opposed to business API auth failures), so connection-test probing can report
// credential failures even when they happen during a cached-session relogin.
var errFnosLoginRejected = errors.New("fnos login rejected")

type fnosLoginRejectedError struct {
	err error
}

func (e *fnosLoginRejectedError) Error() string { return e.err.Error() }

func (e *fnosLoginRejectedError) Unwrap() error { return e.err }

func (e *fnosLoginRejectedError) Is(target error) bool {
	return target == errFnosLoginRejected
}

func fnosMarkLoginRejected(err error) error {
	if err == nil {
		return nil
	}
	return &fnosLoginRejectedError{err: err}
}

func (s *Service) fnosCachedSession(key string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.fnosSessions[key]
	if !ok || time.Now().After(sess.expires) || sess.token == "" {
		return "", false
	}
	return sess.token, true
}

func (s *Service) storeFnosSession(key, token string) {
	if token == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fnosSessions == nil {
		s.fnosSessions = make(map[string]fnosSession)
	}
	now := time.Now()
	s.fnosSessions[key] = fnosSession{token: token, expires: now.Add(fnosSessionTTL)}
	if len(s.fnosSessions) > 1024 {
		for k, sess := range s.fnosSessions {
			if now.After(sess.expires) {
				delete(s.fnosSessions, k)
			}
		}
	}
}

func (s *Service) forgetFnosSession(cfg Config, side, staleToken string) {
	key := fnosSessionKey(cfg, side)
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.fnosSessions[key]
	if !ok {
		return
	}
	if staleToken == "" || sess.token == staleToken {
		delete(s.fnosSessions, key)
	}
}

func (s *Service) fnosLoginLock(key string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fnosLocks == nil {
		s.fnosLocks = make(map[string]*sync.Mutex)
	}
	lock, ok := s.fnosLocks[key]
	if !ok {
		lock = &sync.Mutex{}
		s.fnosLocks[key] = lock
	}
	return lock
}

// fnosAuth returns a cached upstream session token for the given subsystem,
// logging in on demand with per-key single-flight protection.
func (s *Service) fnosAuth(ctx context.Context, cfg Config, side string) (string, error) {
	if err := fnosValidateConfig(cfg); err != nil {
		return "", err
	}
	key := fnosSessionKey(cfg, side)
	if tok, ok := s.fnosCachedSession(key); ok {
		return tok, nil
	}
	lock := s.fnosLoginLock(key)
	lock.Lock()
	defer lock.Unlock()
	if tok, ok := s.fnosCachedSession(key); ok {
		return tok, nil
	}
	tok, err := s.fnosLogin(ctx, cfg, side)
	if err != nil {
		return "", err
	}
	s.storeFnosSession(key, tok)
	return tok, nil
}

func (s *Service) fnosSend(ctx context.Context, cfg Config, side, token, method, apiPath string, query url.Values, body []byte, headers map[string]string) (*http.Response, error) {
	u, err := fnosBuildURL(cfg, apiPath, query)
	if err != nil {
		return nil, err
	}
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), reader)
	if err != nil {
		return nil, fmt.Errorf("%w: 飞牛请求构造失败", ErrInvalidConfig)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "*/*")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	apiKey := fnosVideoAPIKey
	if side == fnosSideMusic {
		apiKey = fnosMusicAPIKey
	}
	req.Header.Set("authx", fnosAuthxHeader(method, u, query, body, apiKey))
	if side == fnosSideVideo {
		req.Header.Set("X-Trim-Client", fnosVideoClient)
		req.Header.Set("X-Trim-Client-Version", fnosVideoVersion)
	}
	if token != "" {
		req.Header.Set("Authorization", token)
		if side == fnosSideMusic {
			req.Header.Set("Cookie", "music-token="+token)
		}
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := s.do(ctx, req)
	if err != nil {
		return nil, fnosNetworkError(err)
	}
	return res, nil
}

func fnosLoginToken(data json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return "", fmt.Errorf("%w: 登录未返回有效令牌", ErrUpstream)
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err == nil {
			if s = strings.TrimSpace(s); s != "" {
				return s, nil
			}
		}
		return "", fmt.Errorf("%w: 登录未返回有效令牌", ErrUpstream)
	}
	m, err := fnosDecodeMap(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: 登录响应无法解析", ErrUpstream)
	}
	token := fnosStr(m, "token", "userToken", "user_token", "accessToken", "access_token")
	if token == "" {
		for _, key := range []string{"auth", "session"} {
			if inner, ok := fnosGetMap(m, key); ok {
				token = fnosStr(inner, "token", "userToken", "user_token", "accessToken", "access_token")
				if token != "" {
					break
				}
			}
		}
	}
	if token == "" {
		return "", fmt.Errorf("%w: 登录未返回有效令牌", ErrUpstream)
	}
	return token, nil
}

func (s *Service) fnosLogin(ctx context.Context, cfg Config, side string) (string, error) {
	username := strings.TrimSpace(cfg.Credentials.Username)
	password := cfg.Credentials.Password
	if username == "" || password == "" {
		return "", fmt.Errorf("%w: 缺少飞牛 fnOS 用户名或密码", ErrInvalidConfig)
	}
	sum := sha256.Sum256([]byte(password))
	passwordHash := hex.EncodeToString(sum[:])
	var apiPath string
	var payload map[string]string
	if side == fnosSideVideo {
		apiPath = "/v/api/v2/user/loginByPassword"
		payload = map[string]string{
			"username": username,
			"password": passwordHash,
			"app_name": fnosLoginAppName,
		}
	} else {
		apiPath = "/music/api/v1/user/password-login"
		payload = map[string]string{
			"username": username,
			"password": passwordHash,
			"deviceId": fnosDeviceID,
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("%w: 登录请求构造失败", ErrInvalidConfig)
	}
	res, err := s.fnosSend(ctx, cfg, side, "", http.MethodPost, apiPath, nil, body, map[string]string{"Accept": "application/json"})
	if err != nil {
		return "", err
	}
	raw, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
	_ = res.Body.Close()
	if readErr != nil {
		return "", fmt.Errorf("%w: 登录响应读取失败", ErrUpstream)
	}
	status := res.StatusCode
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return "", fnosMarkLoginRejected(fmt.Errorf("%w: fnOS 登录被拒绝", ErrPermission))
	}
	if status >= 500 {
		return "", fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
	}
	data, envErr := fnosParseEnvelope(raw)
	if envErr != nil {
		if errors.Is(envErr, ErrPermission) {
			return "", fnosMarkLoginRejected(envErr)
		}
		if status >= 400 {
			return "", fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		return "", envErr
	}
	if status >= 400 {
		return "", fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
	}
	return fnosLoginToken(data)
}

// fnosJSONData performs an authenticated JSON request with a single automatic
// re-login retry when the upstream rejects the cached session.
func (s *Service) fnosJSONData(ctx context.Context, cfg Config, side, method, apiPath string, query url.Values, body []byte) (json.RawMessage, error) {
	for attempt := 0; attempt < 2; attempt++ {
		token, err := s.fnosAuth(ctx, cfg, side)
		if err != nil {
			return nil, err
		}
		res, err := s.fnosSend(ctx, cfg, side, token, method, apiPath, query, body, map[string]string{"Accept": "application/json"})
		if err != nil {
			return nil, err
		}
		raw, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
		_ = res.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("%w: fnOS 响应读取失败", ErrUpstream)
		}
		status := res.StatusCode
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			if attempt == 0 {
				s.forgetFnosSession(cfg, side, token)
				continue
			}
			return nil, fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
		}
		if status == http.StatusNotFound || status == http.StatusGone {
			return nil, fmt.Errorf("%w: fnOS 资源不存在", ErrNotFound)
		}
		if status >= 500 {
			return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		data, envErr := fnosParseEnvelope(raw)
		if envErr != nil {
			if errors.Is(envErr, ErrPermission) {
				if attempt == 0 {
					s.forgetFnosSession(cfg, side, token)
					continue
				}
				return nil, envErr
			}
			if status >= 400 && !errors.Is(envErr, ErrNotFound) {
				return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
			}
			return nil, envErr
		}
		if status >= 400 {
			return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		return data, nil
	}
	return nil, fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
}

func fnosContentTypeBase(ct string) string {
	ct = strings.ToLower(strings.TrimSpace(ct))
	if i := strings.Index(ct, ";"); i >= 0 {
		ct = strings.TrimSpace(ct[:i])
	}
	return ct
}

// fnosOpenStream opens a binary upstream stream with Range support and retries
// once after re-login on authentication failures.
func (s *Service) fnosOpenStream(ctx context.Context, cfg Config, side, method, apiPath string, query url.Values, rangeHeader, accept, nameHint, containerHint string) (*Stream, error) {
	if accept == "" {
		accept = "*/*"
	}
	for attempt := 0; attempt < 2; attempt++ {
		token, err := s.fnosAuth(ctx, cfg, side)
		if err != nil {
			return nil, err
		}
		headers := map[string]string{"Accept": accept}
		if rangeHeader != "" {
			headers["Range"] = rangeHeader
		}
		res, err := s.fnosSend(ctx, cfg, side, token, method, apiPath, query, nil, headers)
		if err != nil {
			return nil, err
		}
		status := res.StatusCode
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
			_ = res.Body.Close()
			if attempt == 0 {
				s.forgetFnosSession(cfg, side, token)
				continue
			}
			return nil, fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
		}
		if status == http.StatusNotFound || status == http.StatusGone {
			_ = res.Body.Close()
			return nil, fmt.Errorf("%w: fnOS 资源不存在", ErrNotFound)
		}
		if status == http.StatusRequestedRangeNotSatisfiable {
			st := streamFromResponse(res)
			st.ContentType = fnosFinalContentType(st.ContentType, nameHint, containerHint)
			st.Name = nameHint
			return st, nil
		}
		if status >= 400 {
			_ = res.Body.Close()
			return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		ct := strings.TrimSpace(res.Header.Get("Content-Type"))
		baseCT := fnosContentTypeBase(ct)
		if baseCT == "application/json" || baseCT == "text/json" || strings.HasSuffix(baseCT, "+json") {
			raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
			_ = res.Body.Close()
			_, envErr := fnosParseEnvelope(raw)
			if envErr != nil && errors.Is(envErr, ErrPermission) && attempt == 0 {
				s.forgetFnosSession(cfg, side, token)
				continue
			}
			if envErr != nil {
				return nil, envErr
			}
			return nil, fmt.Errorf("%w: fnOS 上游返回了非媒体内容", ErrUpstream)
		}
		if strings.HasPrefix(baseCT, "text/") || strings.Contains(baseCT, "html") || strings.Contains(baseCT, "xml") {
			_ = res.Body.Close()
			return nil, fmt.Errorf("%w: fnOS 上游返回了非媒体内容", ErrUpstream)
		}
		dispositionName := fnosDispositionFilename(res.Header.Get("Content-Disposition"))
		headerName := strings.TrimSpace(res.Header.Get("X-File-Name"))
		name := nameHint
		if name == "" {
			name = dispositionName
		}
		if name == "" {
			name = headerName
		}
		mimeName := name
		if fnosExtFromName(mimeName) == "" {
			if fnosExtFromName(dispositionName) != "" {
				mimeName = dispositionName
			} else if fnosExtFromName(headerName) != "" {
				mimeName = headerName
			}
		}
		finalCT := fnosFinalContentType(ct, mimeName, containerHint)
		st := streamFromResponse(res)
		st.ContentType = finalCT
		st.Name = name
		return st, nil
	}
	return nil, fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
}

// fnosFetchImageBytes downloads a small image response with authentication and
// bounded retry. Only image/* responses are accepted.
func (s *Service) fnosFetchImageBytes(ctx context.Context, cfg Config, side, apiPath string, query url.Values) ([]byte, string, error) {
	for attempt := 0; attempt < 2; attempt++ {
		token, err := s.fnosAuth(ctx, cfg, side)
		if err != nil {
			return nil, "", err
		}
		res, err := s.fnosSend(ctx, cfg, side, token, http.MethodGet, apiPath, query, nil, map[string]string{"Accept": "image/*"})
		if err != nil {
			return nil, "", err
		}
		status := res.StatusCode
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
			_ = res.Body.Close()
			if attempt == 0 {
				s.forgetFnosSession(cfg, side, token)
				continue
			}
			return nil, "", fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
		}
		if status == http.StatusNotFound || status == http.StatusGone {
			_ = res.Body.Close()
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		if status >= 400 {
			_ = res.Body.Close()
			return nil, "", fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		ct := strings.TrimSpace(res.Header.Get("Content-Type"))
		baseCT := fnosContentTypeBase(ct)
		if !strings.HasPrefix(baseCT, "image/") {
			raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
			_ = res.Body.Close()
			if baseCT == "application/json" || baseCT == "text/json" || strings.HasSuffix(baseCT, "+json") {
				_, envErr := fnosParseEnvelope(raw)
				if envErr != nil && errors.Is(envErr, ErrPermission) {
					if attempt == 0 {
						s.forgetFnosSession(cfg, side, token)
						continue
					}
					return nil, "", envErr
				}
			}
			return nil, "", fmt.Errorf("%w: fnOS 封面不存在", ErrNotFound)
		}
		body, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxImageBytes+1))
		_ = res.Body.Close()
		if readErr != nil {
			return nil, "", fmt.Errorf("%w: fnOS 图片读取失败", ErrUpstream)
		}
		if len(body) > mediaMaxImageBytes {
			return nil, "", fmt.Errorf("%w: fnOS 图片过大", ErrUpstream)
		}
		return body, ct, nil
	}
	return nil, "", fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
}

type fnosFailKind int

const (
	fnosFailNone fnosFailKind = iota
	fnosFailCredentials
	fnosFailNetwork
	fnosFailTimeout
	fnosFailOther
)

// FnosTestError describes a failed fnOS connection probe. Its message is safe
// for users and logs and never contains credentials or raw upstream bodies.
type FnosTestError struct {
	failConfig  bool
	videoFailed bool
	musicFailed bool
	videoKind   fnosFailKind
	musicKind   fnosFailKind
	videoErr    error
	musicErr    error
}

func (e *FnosTestError) Error() string {
	return e.Message()
}

func (e *FnosTestError) Unwrap() []error {
	out := make([]error, 0, 2)
	if e.videoErr != nil {
		out = append(out, e.videoErr)
	}
	if e.musicErr != nil {
		out = append(out, e.musicErr)
	}
	return out
}

func fnosFailureText(kind fnosFailKind) string {
	switch kind {
	case fnosFailTimeout:
		return "连接飞牛服务超时"
	case fnosFailNetwork:
		return "无法连接飞牛服务"
	case fnosFailCredentials:
		return "登录失败或无法访问媒体库（账号或密码不正确）"
	default:
		return "登录失败或无法访问媒体库"
	}
}

// Message returns a user-readable Chinese failure message indicating which
// side(s) failed and the failure category.
func (e *FnosTestError) Message() string {
	if e == nil {
		return "连接存储服务失败，请检查地址和网络"
	}
	if e.failConfig {
		return "飞牛连接配置不正确，请检查服务地址、用户名和密码"
	}
	if !e.videoFailed && !e.musicFailed {
		return "连接成功"
	}
	if e.videoFailed && e.musicFailed {
		if e.videoKind == fnosFailCredentials && e.musicKind == fnosFailCredentials {
			return "飞牛影视与飞牛音乐登录失败：账号或密码不正确"
		}
		if e.videoKind == fnosFailTimeout && e.musicKind == fnosFailTimeout {
			return "连接飞牛服务超时（飞牛影视、飞牛音乐）"
		}
		if e.videoKind == fnosFailNetwork && e.musicKind == fnosFailNetwork {
			return "无法连接飞牛服务（飞牛影视、飞牛音乐）"
		}
		return "飞牛影视" + fnosFailureText(e.videoKind) + "；飞牛音乐" + fnosFailureText(e.musicKind)
	}
	side := "飞牛影视"
	kind := e.videoKind
	if e.musicFailed {
		side = "飞牛音乐"
		kind = e.musicKind
	}
	switch kind {
	case fnosFailTimeout:
		return "连接飞牛服务超时（" + side + "）"
	case fnosFailNetwork:
		return "无法连接飞牛服务（" + side + "）"
	case fnosFailCredentials:
		return side + "登录失败或无法访问媒体库：账号或密码不正确"
	default:
		return side + "登录失败或无法访问媒体库"
	}
}

func fnosClassifyError(err error, login bool) fnosFailKind {
	if err == nil {
		return fnosFailNone
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fnosFailTimeout
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return fnosFailTimeout
	}
	if errors.Is(err, ErrNetwork) {
		return fnosFailNetwork
	}
	if errors.Is(err, errFnosLoginRejected) {
		return fnosFailCredentials
	}
	if login && errors.Is(err, ErrPermission) {
		return fnosFailCredentials
	}
	return fnosFailOther
}

func (s *Service) fnosProbeSide(ctx context.Context, cfg Config, side string) (fnosFailKind, error) {
	if _, err := s.fnosAuth(ctx, cfg, side); err != nil {
		return fnosClassifyError(err, true), err
	}
	var err error
	if side == fnosSideVideo {
		_, err = s.fnosJSONData(ctx, cfg, side, http.MethodGet, "/v/api/v1/mediadb/list", nil, nil)
	} else {
		q := url.Values{}
		q.Set("page", "1")
		q.Set("size", "1")
		_, err = s.fnosJSONData(ctx, cfg, side, http.MethodGet, "/music/api/v1/track/list", q, nil)
	}
	if err != nil {
		return fnosClassifyError(err, false), err
	}
	return fnosFailNone, nil
}

func (s *Service) testFnos(ctx context.Context, cfg Config) error {
	if err := fnosValidateConfig(cfg); err != nil {
		return &FnosTestError{failConfig: true, videoErr: err, musicErr: err}
	}
	videoKind, videoErr := s.fnosProbeSide(ctx, cfg, fnosSideVideo)
	musicKind, musicErr := s.fnosProbeSide(ctx, cfg, fnosSideMusic)
	if videoErr == nil && musicErr == nil {
		return nil
	}
	return &FnosTestError{
		videoFailed: videoErr != nil,
		musicFailed: musicErr != nil,
		videoKind:   videoKind,
		musicKind:   musicKind,
		videoErr:    videoErr,
		musicErr:    musicErr,
	}
}
