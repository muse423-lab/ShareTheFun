package hongguo

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	bridgeStartTimeout   = 60 * time.Second
	bridgeRequestTimeout = 90 * time.Second
	bridgePrepareTimeout = 5 * time.Minute
	bridgeStopTimeout    = 5 * time.Second
	bridgeMaxBodyBytes   = 8 << 20
	bridgeMaxStderrBytes = 300
	bridgeRetryCooldown  = 20 * time.Second
)

var (
	bridgeReadyTokenRe = regexp.MustCompile(`^[0-9a-f]{64}$`)
	bridgeMediaTokenRe = regexp.MustCompile(`^[0-9a-f]{32,64}$`)
)

// AppBridgeTrack is one playback track returned by the mobile App bridge.
type AppBridgeTrack struct {
	MainURL    string   `json:"main_url"`
	BackupURLs []string `json:"backup_urls"`
	Encrypt    bool     `json:"encrypt"`
	SpadeA     string   `json:"spade_a"`
	CodecType  string   `json:"codec_type"`
	Definition string   `json:"definition"`
	Width      int      `json:"width"`
	Height     int      `json:"height"`
	Size       int64    `json:"size"`
}

// AppBridgePlayResult is the mobile playback resolution result.
type AppBridgePlayResult struct {
	SeriesID string           `json:"seriesId"`
	Vid      string           `json:"vid"`
	Tracks   []AppBridgeTrack `json:"tracks"`
}

// AppBridgePrepareRequest asks the bridge to download, decrypt and transcode
// one selected playback track into a browser-playable local MP4.
type AppBridgePrepareRequest struct {
	SeriesID   string
	Vid        string
	URLs       []string
	Encrypt    bool
	SpadeA     string
	CodecType  string
	Definition string
	Size       int64
}

// AppBridgePreparedMedia identifies an opaque bridge media token.
type AppBridgePreparedMedia struct {
	Token    string  `json:"token"`
	Size     int64   `json:"size"`
	Duration float64 `json:"duration"`
}

// AppBridgeMedia is implemented by bridges that can prepare and serve
// browser-playable media for encrypted mobile tracks.
type AppBridgeMedia interface {
	PrepareTrack(ctx context.Context, req AppBridgePrepareRequest) (*AppBridgePreparedMedia, error)
	OpenMedia(ctx context.Context, token, rangeHeader string) (*http.Response, error)
}

// AppBridge provides full episode lists and mobile playback tracks from the
// optional Hongguo App bridge.
type AppBridge interface {
	Episodes(ctx context.Context, seriesID string) (*EpisodesResult, error)
	Play(ctx context.Context, seriesID, vid, cookie, token string) (*AppBridgePlayResult, error)
}

// AppBridgeOptions configures the local bridge subprocess or an external
// loopback bridge service.
type AppBridgeOptions struct {
	RuntimeDir    string
	ScriptPath    string
	ServiceDir    string
	DataDir       string
	ExternalURL   string
	ExternalToken string
	Logger        *slog.Logger
}

type bridgeProcess struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	baseURL string
	token   string
	exited  chan struct{}
}

// BridgeClient manages the optional Hongguo App bridge. It either launches the
// configured bridge script with the packaged runtime Python or talks to an
// externally managed loopback bridge URL. Neither the bridge token nor any
// upstream credential is logged.
type BridgeClient struct {
	logger *slog.Logger

	externalURL   string
	externalToken string
	runtimeDir    string
	scriptPath    string
	serviceDir    string
	dataDir       string

	mu            sync.Mutex
	proc          *bridgeProcess
	httpClient    *http.Client
	prepareClient *http.Client
	mediaClient   *http.Client
	lastStderr    string
	stderrMu      sync.Mutex
	disabledUntil time.Time
}

// ResolveRuntimeDir validates an explicit runtime directory or auto-detects the
// repository's .runtime/hongguo directory.
func ResolveRuntimeDir(configured string) string {
	if configured = strings.TrimSpace(strings.Trim(configured, `"`)); configured != "" {
		if abs, err := filepath.Abs(configured); err == nil && validRuntimeDir(abs) {
			return abs
		}
		return ""
	}
	for _, root := range candidateSearchRoots() {
		candidate := filepath.Join(root, ".runtime", "hongguo")
		if abs, err := filepath.Abs(candidate); err == nil && validRuntimeDir(abs) {
			return abs
		}
	}
	return ""
}

// ResolveBridgeServiceDir resolves the external reference service module
// directory used by the bridge wrapper. An explicit path must be valid; the
// default is tools/hongguo-bridge/service next to the bridge script/repo.
func ResolveBridgeServiceDir(configured, runtimeDir, scriptPath string) string {
	if configured = strings.TrimSpace(strings.Trim(configured, `"`)); configured != "" {
		if abs, err := filepath.Abs(configured); err == nil && validBridgeServiceDir(abs) {
			return abs
		}
		return ""
	}
	var candidates []string
	if scriptPath != "" {
		candidates = append(candidates, filepath.Join(filepath.Dir(scriptPath), "service"))
	}
	if runtimeDir != "" {
		// <repo>/.runtime/hongguo -> <repo>/tools/hongguo-bridge/service
		repo := filepath.Dir(filepath.Dir(runtimeDir))
		candidates = append(candidates, filepath.Join(repo, "tools", "hongguo-bridge", "service"))
	}
	for _, root := range candidateSearchRoots() {
		candidates = append(candidates, filepath.Join(root, "tools", "hongguo-bridge", "service"))
	}
	seen := map[string]bool{}
	for _, c := range candidates {
		if seen[c] {
			continue
		}
		seen[c] = true
		if abs, err := filepath.Abs(c); err == nil && validBridgeServiceDir(abs) {
			return abs
		}
	}
	return ""
}

func validBridgeServiceDir(dir string) bool {
	for _, name := range []string{
		"device_identity.py",
		"device_registration.py",
		"network.py",
		"rank_metadata.py",
		"search_protocol.py",
		filepath.Join("vendor", "hongguo.py"),
		filepath.Join("vendor", "safeguards.py"),
		filepath.Join("vendor", "__init__.py"),
	} {
		if !isRegularFile(filepath.Join(dir, name)) {
			return false
		}
	}
	return true
}

// FindBridgeScript validates an explicit bridge script or locates
// tools/hongguo-bridge/bridge.py relative to the runtime/repo/cwd.
func FindBridgeScript(runtimeDir, configured string) string {
	if configured = strings.TrimSpace(strings.Trim(configured, `"`)); configured != "" {
		if abs, err := filepath.Abs(configured); err == nil && isRegularFile(abs) {
			return abs
		}
		return ""
	}
	var candidates []string
	if runtimeDir != "" {
		repo := filepath.Dir(filepath.Dir(runtimeDir))
		candidates = append(candidates, filepath.Join(repo, "tools", "hongguo-bridge", "bridge.py"))
	}
	for _, root := range candidateSearchRoots() {
		candidates = append(candidates, filepath.Join(root, "tools", "hongguo-bridge", "bridge.py"))
	}
	seen := map[string]bool{}
	for _, c := range candidates {
		if seen[c] {
			continue
		}
		seen[c] = true
		if abs, err := filepath.Abs(c); err == nil && isRegularFile(abs) {
			return abs
		}
	}
	return ""
}

func candidateSearchRoots() []string {
	var roots []string
	if cwd, err := os.Getwd(); err == nil {
		roots = append(roots, cwd, filepath.Dir(cwd), filepath.Dir(filepath.Dir(cwd)))
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		roots = append(roots, dir, filepath.Dir(dir), filepath.Dir(filepath.Dir(dir)))
	}
	var out []string
	seen := map[string]bool{}
	for _, r := range roots {
		if r == "" {
			continue
		}
		if abs, err := filepath.Abs(r); err == nil && !seen[abs] {
			seen[abs] = true
			out = append(out, abs)
		}
	}
	return out
}

func isRegularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func validRuntimeDir(dir string) bool {
	if dir == "" || !isRegularFile(runtimePythonPath(dir)) {
		return false
	}
	jre := filepath.Join(dir, "jre", "bin", "java.exe")
	if runtime.GOOS != "windows" {
		jre = filepath.Join(dir, "jre", "bin", "java")
	}
	if !isRegularFile(jre) && !isRegularFile(filepath.Join(dir, "jre", "bin", "java.exe")) {
		return false
	}
	for _, name := range []string{
		filepath.Join("sign", "domestic-sign.jar"),
		filepath.Join("sign", "unidbg-sign.jar"),
		filepath.Join("capture", "domestic", "libmetasec_ml.so"),
		filepath.Join("capture", "domestic", "libc++_shared.so"),
		filepath.Join("capture", "domestic", "sdk-metadata.bin"),
	} {
		if !isRegularFile(filepath.Join(dir, name)) {
			return false
		}
	}
	return true
}

func runtimePythonPath(dir string) string {
	candidates := []string{
		filepath.Join(dir, "python", "python.exe"),
		filepath.Join(dir, "python", "bin", "python3"),
		filepath.Join(dir, "python", "python3"),
		filepath.Join(dir, "python", "python"),
	}
	for _, c := range candidates {
		if isRegularFile(c) {
			return c
		}
	}
	return ""
}

// NewAppBridge builds a bridge client when an external bridge URL or a complete
// local runtime/script/service setup is available. It returns nil otherwise so
// the website provider keeps its previous behavior.
func NewAppBridge(opts AppBridgeOptions) *BridgeClient {
	lg := opts.Logger
	if lg == nil {
		lg = slog.Default()
	}
	external := strings.TrimSpace(opts.ExternalURL)
	if external != "" {
		if _, err := url.ParseRequestURI(external); err != nil {
			return nil
		}
		if !strings.HasPrefix(external, "http://") && !strings.HasPrefix(external, "https://") {
			return nil
		}
		return &BridgeClient{
			logger:        lg,
			externalURL:   strings.TrimRight(external, "/"),
			externalToken: strings.TrimSpace(opts.ExternalToken),
			httpClient:    newBridgeHTTPClient(),
			prepareClient: newBridgePrepareClient(),
			mediaClient:   newBridgeMediaClient(),
		}
	}
	runtimeDir := ResolveRuntimeDir(opts.RuntimeDir)
	if runtimeDir == "" {
		return nil
	}
	scriptPath := FindBridgeScript(runtimeDir, opts.ScriptPath)
	if scriptPath == "" {
		return nil
	}
	serviceDir := ResolveBridgeServiceDir(opts.ServiceDir, runtimeDir, scriptPath)
	if serviceDir == "" {
		return nil
	}
	dataDir := strings.TrimSpace(opts.DataDir)
	if dataDir == "" {
		dataDir = filepath.Join(filepath.Dir(runtimeDir), "hongguo-data")
	}
	if abs, err := filepath.Abs(dataDir); err == nil {
		dataDir = abs
	}
	return &BridgeClient{
		logger:        lg,
		runtimeDir:    runtimeDir,
		scriptPath:    scriptPath,
		serviceDir:    serviceDir,
		dataDir:       dataDir,
		httpClient:    newBridgeHTTPClient(),
		prepareClient: newBridgePrepareClient(),
		mediaClient:   newBridgeMediaClient(),
	}
}

func newBridgeHTTPClient() *http.Client {
	transport := &http.Transport{
		Proxy:                 nil,
		ResponseHeaderTimeout: bridgeRequestTimeout,
	}
	return &http.Client{Transport: transport}
}

func newBridgePrepareClient() *http.Client {
	transport := &http.Transport{
		Proxy:               nil,
		IdleConnTimeout:     60 * time.Second,
		MaxIdleConnsPerHost: 2,
	}
	return &http.Client{Transport: transport}
}

func newBridgeMediaClient() *http.Client {
	transport := &http.Transport{
		Proxy:                 nil,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       60 * time.Second,
		DisableCompression:    true,
	}
	return &http.Client{Transport: transport}
}

type bridgeReadyLine struct {
	Ready bool   `json:"ready"`
	Port  int    `json:"port"`
	Token string `json:"token"`
}

func (b *BridgeClient) Episodes(ctx context.Context, seriesID string) (*EpisodesResult, error) {
	seriesID = strings.TrimSpace(seriesID)
	if !ValidID(seriesID) {
		return nil, fmt.Errorf("%w: 短剧 ID 不正确", ErrInvalidInput)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.externalURL != "" {
		return b.fetchEpisodesLocked(ctx, seriesID, b.externalURL, b.externalToken)
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := b.ensureProcessLocked(ctx); err != nil {
			return nil, err
		}
		proc := b.proc
		res, err := b.fetchEpisodesLocked(ctx, seriesID, proc.baseURL, proc.token)
		if err == nil {
			return res, nil
		}
		lastErr = err
		select {
		case <-proc.exited:
			b.stopProcessLocked(proc)
			continue
		default:
		}
		if isLikelyConnectionError(err) {
			b.stopProcessLocked(proc)
			continue
		}
		return nil, err
	}
	return nil, lastErr
}

// Play resolves mobile playback tracks through the bridge using the supplied
// account cookie/x-tt-token. Neither value is logged or returned to clients.
func (b *BridgeClient) Play(ctx context.Context, seriesID, vid, cookie, token string) (*AppBridgePlayResult, error) {
	seriesID = strings.TrimSpace(seriesID)
	vid = strings.TrimSpace(vid)
	if !ValidID(seriesID) || !ValidID(vid) {
		return nil, fmt.Errorf("%w: 短剧或剧集 ID 不正确", ErrInvalidInput)
	}
	if len(cookie) > 16384 || len(token) > 8192 {
		return nil, errors.New("hongguo app bridge credential too large")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.externalURL != "" {
		return b.fetchPlayLocked(ctx, seriesID, vid, cookie, token, b.externalURL, b.externalToken)
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := b.ensureProcessLocked(ctx); err != nil {
			return nil, err
		}
		proc := b.proc
		res, err := b.fetchPlayLocked(ctx, seriesID, vid, cookie, token, proc.baseURL, proc.token)
		if err == nil {
			return res, nil
		}
		lastErr = err
		select {
		case <-proc.exited:
			b.stopProcessLocked(proc)
			continue
		default:
		}
		if isLikelyConnectionError(err) {
			b.stopProcessLocked(proc)
			continue
		}
		return nil, err
	}
	return nil, lastErr
}

func (b *BridgeClient) fetchPlayLocked(ctx context.Context, seriesID, vid, cookie, token, baseURL, bridgeAuthToken string) (*AppBridgePlayResult, error) {
	reqCtx, cancel := context.WithTimeout(ctx, bridgeRequestTimeout)
	defer cancel()
	payload := struct {
		SeriesID string `json:"seriesId"`
		Vid      string `json:"vid"`
		Cookie   string `json:"cookie"`
		Token    string `json:"token"`
	}{SeriesID: seriesID, Vid: vid, Cookie: cookie, Token: token}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("hongguo app bridge play request failed")
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/play"
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("hongguo app bridge play request failed")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if bridgeAuthToken != "" {
		req.Header.Set("Authorization", "Bearer "+bridgeAuthToken)
	}
	res, err := b.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("hongguo app bridge play request failed: %v", err)
	}
	defer res.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(res.Body, bridgeMaxBodyBytes+1))
	if err != nil || len(respBody) > bridgeMaxBodyBytes {
		return nil, errors.New("hongguo app bridge play response invalid")
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("hongguo app bridge play returned HTTP %d", res.StatusCode)
	}
	var out AppBridgePlayResult
	if err := json.Unmarshal(respBody, &out); err != nil {
		return nil, errors.New("hongguo app bridge play response malformed")
	}
	if out.Vid == "" {
		out.Vid = vid
	}
	if out.SeriesID == "" {
		out.SeriesID = seriesID
	}
	if len(out.Tracks) == 0 {
		return nil, errors.New("hongguo app bridge returned no playback tracks")
	}
	return &out, nil
}

// bridgeEndpoint returns the active loopback bridge base URL and bearer token.
func (b *BridgeClient) bridgeEndpoint(ctx context.Context) (string, string, error) {
	if b == nil {
		return "", "", errors.New("hongguo app bridge unavailable")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.externalURL != "" {
		return b.externalURL, b.externalToken, nil
	}
	for attempt := 0; attempt < 2; attempt++ {
		if err := b.ensureProcessLocked(ctx); err != nil {
			return "", "", err
		}
		proc := b.proc
		if proc == nil {
			return "", "", errors.New("hongguo app bridge unavailable")
		}
		select {
		case <-proc.exited:
			b.stopProcessLocked(proc)
			continue
		default:
			return proc.baseURL, proc.token, nil
		}
	}
	return "", "", errors.New("hongguo app bridge unavailable")
}

// PrepareTrack downloads, decrypts and transcodes the selected mobile track
// through the bridge so encrypted streams become browser-playable MP4.
func (b *BridgeClient) PrepareTrack(ctx context.Context, req AppBridgePrepareRequest) (*AppBridgePreparedMedia, error) {
	if b == nil {
		return nil, errors.New("hongguo app bridge unavailable")
	}
	seriesID := strings.TrimSpace(req.SeriesID)
	vid := strings.TrimSpace(req.Vid)
	if !ValidID(seriesID) || !ValidID(vid) {
		return nil, fmt.Errorf("%w: 短剧或剧集 ID 不正确", ErrInvalidInput)
	}
	if len(req.SpadeA) > 512 {
		return nil, fmt.Errorf("%w: 播放源参数不正确", ErrInvalidInput)
	}
	urls := make([]string, 0, 5)
	for _, raw := range req.URLs {
		candidate := strings.TrimSpace(raw)
		if candidate == "" || len(candidate) > 4096 || !strings.HasPrefix(candidate, "https://") {
			continue
		}
		duplicate := false
		for _, existing := range urls {
			if existing == candidate {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		urls = append(urls, candidate)
		if len(urls) == 5 {
			break
		}
	}
	if len(urls) == 0 {
		return nil, fmt.Errorf("%w: 缺少可播放的轨道地址", ErrInvalidInput)
	}
	payload := struct {
		SeriesID   string   `json:"seriesId"`
		Vid        string   `json:"vid"`
		URLs       []string `json:"urls"`
		Encrypt    bool     `json:"encrypt"`
		SpadeA     string   `json:"spade_a"`
		CodecType  string   `json:"codec_type"`
		Definition string   `json:"definition"`
		Size       int64    `json:"size"`
	}{
		SeriesID:   seriesID,
		Vid:        vid,
		URLs:       urls,
		Encrypt:    req.Encrypt,
		SpadeA:     strings.TrimSpace(req.SpadeA),
		CodecType:  strings.TrimSpace(req.CodecType),
		Definition: strings.TrimSpace(req.Definition),
		Size:       req.Size,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("hongguo app bridge prepare request failed")
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		baseURL, authToken, err := b.bridgeEndpoint(ctx)
		if err != nil {
			return nil, err
		}
		out, err := b.postPrepare(ctx, baseURL, authToken, body)
		if err == nil {
			return out, nil
		}
		lastErr = err
		if b.externalURL != "" || !isLikelyConnectionError(err) {
			return nil, err
		}
		b.dropProcess(baseURL)
	}
	return nil, lastErr
}

func (b *BridgeClient) dropProcess(baseURL string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.proc != nil && b.proc.baseURL == baseURL {
		b.stopProcessLocked(b.proc)
	}
}

func (b *BridgeClient) postPrepare(ctx context.Context, baseURL, authToken string, body []byte) (*AppBridgePreparedMedia, error) {
	reqCtx, cancel := context.WithTimeout(ctx, bridgePrepareTimeout)
	defer cancel()
	endpoint := strings.TrimRight(baseURL, "/") + "/prepare"
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("hongguo app bridge prepare request failed")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if authToken != "" {
		req.Header.Set("Authorization", "Bearer "+authToken)
	}
	res, err := b.prepareClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("hongguo app bridge prepare request failed: %v", err)
	}
	defer res.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(res.Body, bridgeMaxBodyBytes+1))
	if err != nil || len(respBody) > bridgeMaxBodyBytes {
		return nil, errors.New("hongguo app bridge prepare response invalid")
	}
	if res.StatusCode == http.StatusBadRequest {
		return nil, fmt.Errorf("%w: 播放源参数不正确", ErrInvalidInput)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("hongguo app bridge prepare returned HTTP %d", res.StatusCode)
	}
	var out AppBridgePreparedMedia
	if err := json.Unmarshal(respBody, &out); err != nil {
		return nil, errors.New("hongguo app bridge prepare response malformed")
	}
	out.Token = strings.TrimSpace(out.Token)
	if !bridgeMediaTokenRe.MatchString(out.Token) {
		return nil, errors.New("hongguo app bridge prepare returned invalid token")
	}
	if out.Size < 0 {
		out.Size = 0
	}
	return &out, nil
}

// OpenMedia streams a prepared bridge media file, forwarding the client Range
// header. The caller must close the response body.
func (b *BridgeClient) OpenMedia(ctx context.Context, token, rangeHeader string) (*http.Response, error) {
	if b == nil {
		return nil, errors.New("hongguo app bridge unavailable")
	}
	token = strings.TrimSpace(token)
	if !bridgeMediaTokenRe.MatchString(token) {
		return nil, errors.New("invalid hongguo media token")
	}
	baseURL, authToken, err := b.bridgeEndpoint(ctx)
	if err != nil {
		return nil, err
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/media/" + token
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, errors.New("hongguo app bridge media request failed")
	}
	req.Header.Set("Accept", "*/*")
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	if authToken != "" {
		req.Header.Set("Authorization", "Bearer "+authToken)
	}
	res, err := b.mediaClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("hongguo app bridge media request failed: %v", err)
	}
	return res, nil
}

func isLikelyConnectionError(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "connection refused") ||
		strings.Contains(lower, "actively refused") ||
		strings.Contains(lower, "connectex") ||
		strings.Contains(lower, "no connection could be made") ||
		strings.Contains(lower, "eof") ||
		strings.Contains(lower, "forcibly closed")
}

func (b *BridgeClient) ensureProcessLocked(ctx context.Context) error {
	if b.proc != nil {
		select {
		case <-b.proc.exited:
			b.stopProcessLocked(b.proc)
		default:
			return nil
		}
	}
	if time.Now().Before(b.disabledUntil) {
		return errors.New("hongguo app bridge temporarily unavailable")
	}
	python := runtimePythonPath(b.runtimeDir)
	if python == "" {
		return errors.New("hongguo app bridge python runtime missing")
	}
	if err := os.MkdirAll(b.dataDir, 0o700); err != nil {
		return fmt.Errorf("hongguo app bridge data dir: %w", err)
	}
	cmd := exec.Command(python,
		b.scriptPath,
		"--runtime-dir", b.runtimeDir,
		"--data-dir", b.dataDir,
		"--service-dir", b.serviceDir,
	)
	cmd.Env = append(os.Environ(), "PYTHONIOENCODING=utf-8", "PYTHONUNBUFFERED=1")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("hongguo app bridge stdin: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return fmt.Errorf("hongguo app bridge stdout: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		return fmt.Errorf("hongguo app bridge stderr: %w", err)
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return errors.New("hongguo app bridge start failed")
	}
	proc := &bridgeProcess{cmd: cmd, stdin: stdin, exited: make(chan struct{})}
	b.setStderrTail("")
	readyCh := make(chan bridgeReadyLine, 1)
	go b.readBridgeStdout(stdout, readyCh)
	go b.readBridgeStderr(stderr)
	waitCh := make(chan error, 1)
	go func() { waitCh <- cmd.Wait() }()

	startCtx, cancel := context.WithTimeout(ctx, bridgeStartTimeout)
	defer cancel()
	var ready bridgeReadyLine
	select {
	case r, ok := <-readyCh:
		if !ok {
			b.killProcess(cmd, waitCh)
			b.markDisabled()
			return fmt.Errorf("hongguo app bridge exited before ready%s", b.stderrSuffix())
		}
		ready = r
	case <-waitCh:
		b.markDisabled()
		_ = stdin.Close()
		return fmt.Errorf("hongguo app bridge exited before ready%s", b.stderrSuffix())
	case <-startCtx.Done():
		b.killProcess(cmd, waitCh)
		b.markDisabled()
		return errors.New("hongguo app bridge startup timed out")
	}
	if !ready.Ready || ready.Port <= 0 || ready.Port > 65535 || !bridgeReadyTokenRe.MatchString(ready.Token) {
		b.killProcess(cmd, waitCh)
		b.markDisabled()
		return errors.New("hongguo app bridge returned an invalid ready handshake")
	}
	proc.baseURL = fmt.Sprintf("http://127.0.0.1:%d", ready.Port)
	proc.token = ready.Token
	b.proc = proc
	go b.monitorProcess(proc, waitCh)
	return nil
}

func (b *BridgeClient) killProcess(cmd *exec.Cmd, waitCh <-chan error) {
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	select {
	case <-waitCh:
	case <-time.After(bridgeStopTimeout):
	}
}

func (b *BridgeClient) markDisabled() {
	b.disabledUntil = time.Now().Add(bridgeRetryCooldown)
}

func (b *BridgeClient) monitorProcess(proc *bridgeProcess, waitCh <-chan error) {
	err := <-waitCh
	close(proc.exited)
	if b.logger != nil {
		reason := "exited"
		if err != nil {
			if ee, ok := err.(*exec.ExitError); ok {
				reason = fmt.Sprintf("exit status %d", ee.ExitCode())
			}
		}
		b.logger.Warn("hongguo app bridge process stopped", "reason", reason)
	}
}

func (b *BridgeClient) readBridgeStdout(r io.Reader, readyCh chan<- bridgeReadyLine) {
	defer close(readyCh)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 32*1024), 256*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || line[0] != '{' {
			continue
		}
		var ready bridgeReadyLine
		if json.Unmarshal([]byte(line), &ready) == nil && ready.Ready {
			select {
			case readyCh <- ready:
			default:
			}
		}
	}
	_, _ = io.Copy(io.Discard, r)
}

func (b *BridgeClient) readBridgeStderr(r io.Reader) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 8*1024), 64*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		b.setStderrTail(line)
	}
}

func (b *BridgeClient) setStderrTail(line string) {
	if len(line) > bridgeMaxStderrBytes {
		line = line[:bridgeMaxStderrBytes]
	}
	b.stderrMu.Lock()
	b.lastStderr = line
	b.stderrMu.Unlock()
}

func (b *BridgeClient) stderrSuffix() string {
	b.stderrMu.Lock()
	line := b.lastStderr
	b.stderrMu.Unlock()
	if line == "" {
		return ""
	}
	return ": " + line
}

func (b *BridgeClient) stopProcessLocked(proc *bridgeProcess) {
	if proc == nil {
		return
	}
	if proc.stdin != nil {
		_ = proc.stdin.Close()
	}
	select {
	case <-proc.exited:
	case <-time.After(bridgeStopTimeout):
		if proc.cmd != nil && proc.cmd.Process != nil {
			_ = proc.cmd.Process.Kill()
		}
		select {
		case <-proc.exited:
		case <-time.After(2 * time.Second):
		}
	}
	if b.proc == proc {
		b.proc = nil
	}
}

// Close stops the local bridge process (if any) and its signer child.
func (b *BridgeClient) Close() error {
	if b == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.proc != nil {
		b.stopProcessLocked(b.proc)
	}
	return nil
}

type bridgeEpisodeJSON struct {
	ID       string  `json:"id"`
	Number   int     `json:"number"`
	Title    string  `json:"title"`
	Duration float64 `json:"duration"`
	Cover    string  `json:"cover"`
	Locked   bool    `json:"locked"`
}

type bridgeEpisodesJSON struct {
	DramaID     string              `json:"dramaId"`
	Title       string              `json:"title"`
	Cover       string              `json:"cover"`
	Description string              `json:"description"`
	Episodes    []bridgeEpisodeJSON `json:"episodes"`
}

func (b *BridgeClient) fetchEpisodesLocked(ctx context.Context, seriesID, baseURL, token string) (*EpisodesResult, error) {
	reqCtx, cancel := context.WithTimeout(ctx, bridgeRequestTimeout)
	defer cancel()
	endpoint := strings.TrimRight(baseURL, "/") + "/episodes?seriesId=" + url.QueryEscape(seriesID)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, errors.New("hongguo app bridge request failed")
	}
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := b.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("hongguo app bridge request failed: %v", err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, bridgeMaxBodyBytes+1))
	if err != nil || len(body) > bridgeMaxBodyBytes {
		return nil, errors.New("hongguo app bridge response invalid")
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("hongguo app bridge returned HTTP %d", res.StatusCode)
	}
	var payload bridgeEpisodesJSON
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, errors.New("hongguo app bridge response malformed")
	}
	return convertBridgeEpisodes(seriesID, &payload)
}

func convertBridgeEpisodes(seriesID string, payload *bridgeEpisodesJSON) (*EpisodesResult, error) {
	if payload == nil || len(payload.Episodes) == 0 {
		return nil, errors.New("hongguo app bridge returned no episodes")
	}
	dramaID := strings.TrimSpace(payload.DramaID)
	if dramaID == "" {
		dramaID = seriesID
	}
	title := strings.TrimSpace(payload.Title)
	if title == "" {
		title = dramaID
	}
	cover := strings.TrimSpace(payload.Cover)
	episodes := make([]Episode, 0, len(payload.Episodes))
	for i, ep := range payload.Episodes {
		id := strings.TrimSpace(ep.ID)
		if id == "" || !ValidID(id) {
			continue
		}
		number := ep.Number
		if number <= 0 {
			number = i + 1
		}
		epTitle := strings.TrimSpace(ep.Title)
		if epTitle == "" {
			epTitle = fmt.Sprintf("第%d集", number)
		}
		epCover := strings.TrimSpace(ep.Cover)
		if epCover == "" {
			epCover = cover
		}
		duration := ep.Duration
		if duration < 0 || duration != duration { // negative or NaN
			duration = 0
		}
		episodes = append(episodes, Episode{
			ID:       id,
			Number:   number,
			Title:    epTitle,
			Duration: duration,
			Cover:    epCover,
			Locked:   false,
		})
	}
	if len(episodes) == 0 {
		return nil, errors.New("hongguo app bridge returned no valid episodes")
	}
	sortEpisodesByNumber(episodes)
	return &EpisodesResult{
		DramaID:     dramaID,
		Title:       title,
		Cover:       cover,
		Description: strings.TrimSpace(payload.Description),
		Episodes:    episodes,
	}, nil
}

func sortEpisodesByNumber(episodes []Episode) {
	for i := 1; i < len(episodes); i++ {
		for j := i; j > 0 && episodes[j].Number < episodes[j-1].Number; j-- {
			episodes[j], episodes[j-1] = episodes[j-1], episodes[j]
		}
	}
}
