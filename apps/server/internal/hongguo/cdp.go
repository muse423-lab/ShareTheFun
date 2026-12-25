package hongguo

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	cdpMaxMessageBytes  = 64 << 20
	cdpCommandTimeout   = 15 * time.Second
	browserStartTimeout = 20 * time.Second
)

var devToolsLineRe = regexp.MustCompile(`DevTools listening on (ws://\S+)`)

// browserTransportError marks failures of the browser/CDP transport itself so
// callers can restart the browser and retry once.
type browserTransportError struct{ err error }

func (e *browserTransportError) Error() string { return e.err.Error() }
func (e *browserTransportError) Unwrap() error { return e.err }

func transportErr(err error) error {
	if err == nil {
		return nil
	}
	return &browserTransportError{err: err}
}

func isBrowserTransportError(err error) bool {
	var te *browserTransportError
	return errors.As(err, &te)
}

// pageError is an application/page-level failure (not a broken browser
// connection) and is never retried by restarting the browser.
type pageError struct{ msg string }

func (e *pageError) Error() string { return e.msg }

type cdpError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type cdpMessage struct {
	ID     int             `json:"id"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *cdpError       `json:"error,omitempty"`
}

type cdpResponse struct {
	result json.RawMessage
	err    error
}

type cdpBrowser struct {
	browserPath string
	profileDir  string
	cmd         *exec.Cmd
	conn        *websocket.Conn

	targetID  string
	sessionID string

	stateMu  sync.Mutex
	nextID   int
	pending  map[int]chan cdpResponse
	dead     bool
	deadErr  error
	done     chan struct{}
	closeOne sync.Once

	writeMu sync.Mutex

	// extraFetchHeaders carries optional x-tt-token / passport CSRF headers for
	// signed page-context fetches when a binding credential is injected.
	extraFetchHeaders map[string]string
}

// startCDPBrowser launches a headless Chromium/Edge with a remote debugging
// port and attaches to a fresh page target.
func startCDPBrowser(ctx context.Context, browserPath string) (*cdpBrowser, error) {
	if strings.TrimSpace(browserPath) == "" {
		return nil, fmt.Errorf("%w: 未找到可用的浏览器", ErrDisabled)
	}
	startCtx, cancel := context.WithTimeout(ctx, browserStartTimeout)
	defer cancel()

	profileDir, err := os.MkdirTemp("", "stf-hongguo-browser-")
	if err != nil {
		return nil, fmt.Errorf("%w: 创建浏览器临时目录失败: %v", ErrUpstream, err)
	}
	args := []string{
		"--headless=new",
		"--disable-gpu",
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-extensions",
		"--disable-background-networking",
		"--disable-sync",
		"--metrics-recording-only",
		"--mute-audio",
		"--hide-scrollbars",
		"--window-size=1280,900",
		"--remote-debugging-port=0",
		"--user-data-dir=" + profileDir,
		"about:blank",
	}
	cmd := exec.Command(browserPath, args...)
	cmd.Stdout = io.Discard
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = os.RemoveAll(profileDir)
		return nil, fmt.Errorf("%w: 启动浏览器失败: %v", ErrUpstream, err)
	}
	if err := cmd.Start(); err != nil {
		_ = os.RemoveAll(profileDir)
		return nil, fmt.Errorf("%w: 启动浏览器失败: %v", ErrUpstream, err)
	}

	wsCh := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(stderr)
		scanner.Buffer(make([]byte, 64*1024), 512*1024)
		for scanner.Scan() {
			line := scanner.Text()
			if m := devToolsLineRe.FindStringSubmatch(line); len(m) == 2 {
				select {
				case wsCh <- m[1]:
				default:
				}
			}
		}
		_, _ = io.Copy(io.Discard, stderr)
	}()
	waitCh := make(chan error, 1)
	go func() { waitCh <- cmd.Wait() }()

	var wsURL string
	select {
	case wsURL = <-wsCh:
	case err := <-waitCh:
		_ = os.RemoveAll(profileDir)
		if err != nil {
			return nil, fmt.Errorf("%w: 浏览器启动失败: %v", ErrUpstream, err)
		}
		return nil, fmt.Errorf("%w: 浏览器启动后立即退出", ErrUpstream)
	case <-startCtx.Done():
		_ = cmd.Process.Kill()
		<-waitCh
		_ = os.RemoveAll(profileDir)
		return nil, fmt.Errorf("%w: 启动浏览器超时", ErrUpstream)
	}

	conn, _, err := websocket.Dial(startCtx, wsURL, nil)
	if err != nil {
		_ = cmd.Process.Kill()
		<-waitCh
		_ = os.RemoveAll(profileDir)
		return nil, fmt.Errorf("%w: 连接浏览器调试端口失败: %v", ErrUpstream, err)
	}
	conn.SetReadLimit(cdpMaxMessageBytes)

	b := &cdpBrowser{
		browserPath: browserPath,
		profileDir:  profileDir,
		cmd:         cmd,
		conn:        conn,
		pending:     make(map[int]chan cdpResponse),
		done:        make(chan struct{}),
	}
	go b.readLoop()
	go func() {
		err := <-waitCh
		b.markDead(fmt.Errorf("browser exited: %v", err))
	}()

	rawTarget, err := b.call(startCtx, "", "Target.createTarget", map[string]any{"url": "about:blank"})
	if err != nil {
		_ = b.close()
		return nil, fmt.Errorf("%w: 创建浏览器页面失败: %v", ErrUpstream, err)
	}
	var targetRes struct {
		TargetID string `json:"targetId"`
	}
	if err := json.Unmarshal(rawTarget, &targetRes); err != nil || targetRes.TargetID == "" {
		_ = b.close()
		return nil, fmt.Errorf("%w: 创建浏览器页面失败", ErrUpstream)
	}
	b.targetID = targetRes.TargetID

	rawAttach, err := b.call(startCtx, "", "Target.attachToTarget", map[string]any{
		"targetId": b.targetID,
		"flatten":  true,
	})
	if err != nil {
		_ = b.close()
		return nil, fmt.Errorf("%w: 附加浏览器页面失败: %v", ErrUpstream, err)
	}
	var attachRes struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(rawAttach, &attachRes); err != nil || attachRes.SessionID == "" {
		_ = b.close()
		return nil, fmt.Errorf("%w: 附加浏览器页面失败", ErrUpstream)
	}
	b.sessionID = attachRes.SessionID

	for _, method := range []string{"Page.enable", "Runtime.enable", "Network.enable"} {
		if _, err := b.call(startCtx, b.sessionID, method, map[string]any{}); err != nil {
			_ = b.close()
			return nil, fmt.Errorf("%w: 初始化浏览器失败: %v", ErrUpstream, err)
		}
	}
	if _, err := b.call(startCtx, b.sessionID, "Network.setUserAgentOverride", map[string]any{
		"userAgent":      browserUA,
		"acceptLanguage": "zh-CN,zh;q=0.9",
	}); err != nil {
		_ = b.close()
		return nil, fmt.Errorf("%w: 初始化浏览器失败: %v", ErrUpstream, err)
	}
	return b, nil
}

func (b *cdpBrowser) readLoop() {
	for {
		_, data, err := b.conn.Read(context.Background())
		if err != nil {
			b.markDead(fmt.Errorf("browser connection closed: %w", err))
			return
		}
		var msg cdpMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		if msg.ID == 0 {
			continue // protocol event
		}
		b.stateMu.Lock()
		ch := b.pending[msg.ID]
		delete(b.pending, msg.ID)
		b.stateMu.Unlock()
		if ch == nil {
			continue
		}
		resp := cdpResponse{result: msg.Result}
		if msg.Error != nil {
			resp.err = fmt.Errorf("cdp error %d: %s", msg.Error.Code, msg.Error.Message)
		}
		ch <- resp
	}
}

func (b *cdpBrowser) markDead(err error) {
	b.closeOne.Do(func() {
		b.stateMu.Lock()
		b.dead = true
		b.deadErr = err
		pending := b.pending
		b.pending = make(map[int]chan cdpResponse)
		b.stateMu.Unlock()
		for _, ch := range pending {
			select {
			case ch <- cdpResponse{err: transportErr(err)}:
			default:
			}
		}
		close(b.done)
	})
}

func (b *cdpBrowser) isDead() bool {
	select {
	case <-b.done:
		return true
	default:
		return false
	}
}

func (b *cdpBrowser) call(ctx context.Context, sessionID, method string, params any) (json.RawMessage, error) {
	if params == nil {
		params = map[string]any{}
	}
	b.stateMu.Lock()
	if b.dead {
		err := b.deadErr
		b.stateMu.Unlock()
		if err == nil {
			err = errors.New("browser is closed")
		}
		return nil, transportErr(err)
	}
	b.nextID++
	id := b.nextID
	ch := make(chan cdpResponse, 1)
	b.pending[id] = ch
	b.stateMu.Unlock()

	payload := map[string]any{"id": id, "method": method, "params": params}
	if sessionID != "" {
		payload["sessionId"] = sessionID
	}
	frame, err := json.Marshal(payload)
	if err != nil {
		b.stateMu.Lock()
		delete(b.pending, id)
		b.stateMu.Unlock()
		return nil, err
	}
	callCtx, cancel := context.WithTimeout(ctx, cdpCommandTimeout)
	defer cancel()
	b.writeMu.Lock()
	err = b.conn.Write(callCtx, websocket.MessageText, frame)
	b.writeMu.Unlock()
	if err != nil {
		b.stateMu.Lock()
		delete(b.pending, id)
		b.stateMu.Unlock()
		b.markDead(err)
		return nil, transportErr(fmt.Errorf("cdp write %s: %w", method, err))
	}

	select {
	case resp := <-ch:
		if resp.err != nil {
			if isBrowserTransportError(resp.err) {
				return nil, resp.err
			}
			return nil, transportErr(resp.err)
		}
		return resp.result, nil
	case <-callCtx.Done():
		b.stateMu.Lock()
		delete(b.pending, id)
		b.stateMu.Unlock()
		return nil, transportErr(fmt.Errorf("cdp %s: %w", method, callCtx.Err()))
	case <-b.done:
		b.stateMu.Lock()
		err := b.deadErr
		b.stateMu.Unlock()
		if err == nil {
			err = errors.New("browser is closed")
		}
		return nil, transportErr(err)
	}
}

func (b *cdpBrowser) callPage(ctx context.Context, method string, params any) (json.RawMessage, error) {
	return b.call(ctx, b.sessionID, method, params)
}

func (b *cdpBrowser) close() error {
	var closeErr error
	b.stateMu.Lock()
	conn := b.conn
	dead := b.dead
	b.stateMu.Unlock()
	if conn != nil {
		closeErr = conn.Close(websocket.StatusNormalClosure, "bye")
		conn.CloseNow()
	}
	if b.cmd != nil && b.cmd.Process != nil {
		_ = b.cmd.Process.Kill()
	}
	b.markDead(errors.New("browser closed"))
	if !dead {
		select {
		case <-b.done:
		case <-time.After(2 * time.Second):
		}
	}
	if b.profileDir != "" {
		_ = os.RemoveAll(b.profileDir)
	}
	return closeErr
}

// evaluate runs an async JS expression in the page and returns its value as
// JSON. Exceptions are reported as page errors.
func (b *cdpBrowser) evaluate(ctx context.Context, expression string) (json.RawMessage, error) {
	raw, err := b.callPage(ctx, "Runtime.evaluate", map[string]any{
		"expression":    expression,
		"awaitPromise":  true,
		"returnByValue": true,
	})
	if err != nil {
		return nil, err
	}
	var resp struct {
		Result struct {
			Type        string          `json:"type"`
			Value       json.RawMessage `json:"value"`
			Description string          `json:"description"`
		} `json:"result"`
		ExceptionDetails *struct {
			Text      string `json:"text"`
			Exception *struct {
				Description string `json:"description"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, &pageError{msg: "解析页面脚本结果失败"}
	}
	if resp.ExceptionDetails != nil {
		msg := resp.ExceptionDetails.Text
		if resp.ExceptionDetails.Exception != nil && resp.ExceptionDetails.Exception.Description != "" {
			msg = resp.ExceptionDetails.Exception.Description
		}
		if msg == "" {
			msg = "页面脚本执行异常"
		}
		return nil, &pageError{msg: msg}
	}
	return resp.Result.Value, nil
}

func (b *cdpBrowser) navigate(ctx context.Context, targetURL string) error {
	raw, err := b.callPage(ctx, "Page.navigate", map[string]any{"url": targetURL})
	if err != nil {
		return err
	}
	var res struct {
		ErrorText string `json:"errorText"`
	}
	if err := json.Unmarshal(raw, &res); err == nil && res.ErrorText != "" &&
		!strings.Contains(res.ErrorText, "ERR_ABORTED") {
		return &pageError{msg: "打开页面失败: " + res.ErrorText}
	}
	return nil
}

func (b *cdpBrowser) reload(ctx context.Context) error {
	_, err := b.callPage(ctx, "Page.reload", map[string]any{})
	return err
}

func (b *cdpBrowser) waitPageReady(ctx context.Context) error {
	for {
		raw, err := b.evaluate(ctx, `document.readyState`)
		if err != nil {
			return err
		}
		if state, _ := rawString(raw); state == "complete" || state == "interactive" {
			return nil
		}
		if err := sleepCtx(ctx, 150*time.Millisecond); err != nil {
			return transportErr(err)
		}
	}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// prepareCredentialInjection parses a stored Hongguo credential (legacy plain
// cookie header or JSON cookie+token) into browser cookies and playback-only
// auth headers. Header values are validated to avoid control characters.
func prepareCredentialInjection(credential string) (map[string]string, map[string]string) {
	cookieHeader, token := ParseCredential(credential)
	cookies := parseCookieHeader(cookieHeader)
	headers := map[string]string{}
	if safe := normalizeXTTToken(token); safe != "" {
		headers["x-tt-token"] = safe
	}
	if csrf := normalizeXTTToken(cookies["passport_csrf_token"]); csrf != "" {
		headers["x-tt-passport-csrf-token"] = csrf
	}
	return cookies, headers
}

// headersForPageFetch builds the custom headers for a page-context fetch.
// Binding token headers are only attached to official /api/video/ playback
// requests; search and other website APIs rely on the injected cookies.
func headersForPageFetch(targetURL string, extra map[string]string) map[string]string {
	headers := map[string]string{"x-xs-from-web": "1"}
	if strings.Contains(targetURL, "/api/video/") {
		for k, v := range extra {
			if k == "" || v == "" || k == "x-xs-from-web" {
				continue
			}
			headers[k] = v
		}
	}
	return headers
}

// clearAndSetCookies wipes browser cookies/storage and injects the optional
// Hongguo binding cookie header for the official domain.
func (b *cdpBrowser) clearAndSetCookies(ctx context.Context, credential string) error {
	if _, err := b.callPage(ctx, "Network.clearBrowserCookies", map[string]any{}); err != nil {
		return err
	}
	// Best effort: drop localStorage/sessionStorage so one user's bound state
	// never leaks into another request.
	_, _ = b.callPage(ctx, "Storage.clearDataForOrigin", map[string]any{
		"origin":       defaultSiteBase,
		"storageTypes": "local_storage,indexeddb,cache_storage",
	})
	cookies, headers := prepareCredentialInjection(credential)
	b.extraFetchHeaders = headers
	if len(cookies) == 0 {
		return nil
	}
	list := make([]map[string]any, 0, len(cookies))
	for name, value := range cookies {
		list = append(list, map[string]any{
			"name":     name,
			"value":    value,
			"domain":   ".hongguoduanju.com",
			"path":     "/",
			"secure":   true,
			"httpOnly": true,
		})
	}
	if _, err := b.callPage(ctx, "Network.setCookies", map[string]any{"cookies": list}); err != nil {
		return err
	}
	return nil
}

type pageFetchResult struct {
	OK          bool            `json:"ok"`
	Status      int             `json:"status"`
	ContentType string          `json:"contentType"`
	Data        json.RawMessage `json:"data"`
	Text        string          `json:"text"`
	Error       string          `json:"error"`
}

func (b *cdpBrowser) fetchJSON(ctx context.Context, method, targetURL string, body any) (*pageFetchResult, error) {
	headers := headersForPageFetch(targetURL, b.extraFetchHeaders)
	opts := map[string]any{
		"method":      method,
		"credentials": "include",
		"headers":     headers,
	}
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		headers["content-type"] = "application/json"
		opts["body"] = string(payload)
	}
	urlJS, _ := json.Marshal(targetURL)
	optsJS, _ := json.Marshal(opts)
	expr := fmt.Sprintf(`(async () => {
  try {
    const r = await fetch(%s, %s);
    const ct = r.headers.get('content-type') || '';
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) {}
    return { ok: true, status: r.status, contentType: ct, data: data, text: data === null ? text.slice(0, 500) : '' };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
})()`, urlJS, optsJS)
	raw, err := b.evaluate(ctx, expr)
	if err != nil {
		return nil, err
	}
	var res pageFetchResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, &pageError{msg: "解析页面请求结果失败"}
	}
	return &res, nil
}
