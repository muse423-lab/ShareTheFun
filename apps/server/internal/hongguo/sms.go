package hongguo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	smsMFAMaxDirections       = 5
	smsMFAMaxDirectionText    = 256
	smsMFAMaxMessageRunes     = 500
	smsMFAMaxErrorRunes       = 200
	smsMFAMaxErrorCodeRunes   = 64
	smsMFAMaxChallengeIDRunes = 128
	smsMFAMaxMobileFieldRunes = 64
	smsMFAMaxDiagHeaderRunes  = 64
	smsMFAMaxDiagKeyRunes     = 160
	smsMFAMaxDiagHeaders      = 40
	smsMFAMaxUIDRunes         = 512
	smsMFAMaxUserNameRunes    = 200
	smsMFAMaxCookieBytes      = 16384
	smsMFAMaxTokenBytes       = 8192
	smsMFAMaxTokenPathRunes   = 200
)

var (
	bridgeMFAChallengeIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	bridgeMFARecipientRe   = regexp.MustCompile(`^\+?[0-9]{3,24}$`)
	bridgeMaskedMobileRe   = regexp.MustCompile(`^[0-9]{3}\*{4}[0-9]{4}$`)
)

// BridgeSMSCodeResult is the bounded result of requesting an SMS login code.
type BridgeSMSCodeResult struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error"`
	ErrorCode string `json:"errorCode"`
	RetryTime int    `json:"retryTime"`
	HasTicket bool   `json:"hasTicket"`
}

// BridgeSMSMFADirection is one manual upstream-SMS instruction returned by the
// bridge. It only ever describes how to complete the verification.
type BridgeSMSMFADirection struct {
	Recipient string `json:"recipient"`
	Text      string `json:"text"`
}

// BridgeSMSLoginResult is the bounded result of a mobile SMS login. Cookie and
// Token are only passed back to the server for encrypted binding storage and
// are never logged.
type BridgeSMSLoginResult struct {
	OK                bool                    `json:"ok"`
	Status            string                  `json:"status"`
	Error             string                  `json:"error"`
	ErrorCode         string                  `json:"errorCode"`
	MFARequired       bool                    `json:"mfaRequired"`
	Pending           bool                    `json:"pending"`
	ChallengeID       string                  `json:"challengeId"`
	Mobile            string                  `json:"mobile"`
	RequiresManualSMS bool                    `json:"requiresManualSms"`
	Directions        []BridgeSMSMFADirection `json:"directions"`
	Message           string                  `json:"message"`
	UID               string                  `json:"uid"`
	UserName          string                  `json:"userName"`
	Avatar            string                  `json:"avatar"`
	Cookie            string                  `json:"cookie"`
	Token             string                  `json:"token"`
	DiagHeaders       []string                `json:"diagHeaders"`
	DiagKeys          []string                `json:"diagKeys"`
	TokenPath         string                  `json:"tokenPath"`
}

// BridgeSMSMFAVerifyResult is the bounded result of verifying an MFA challenge
// through the bridge. Cookie and Token are only returned to the server for
// encrypted storage and are never logged.
type BridgeSMSMFAVerifyResult struct {
	OK                bool                    `json:"ok"`
	Status            string                  `json:"status"`
	Pending           bool                    `json:"pending"`
	Error             string                  `json:"error"`
	ErrorCode         string                  `json:"errorCode"`
	ChallengeID       string                  `json:"challengeId"`
	Mobile            string                  `json:"mobile"`
	RequiresManualSMS bool                    `json:"requiresManualSms"`
	Directions        []BridgeSMSMFADirection `json:"directions"`
	Message           string                  `json:"message"`
	Cookie            string                  `json:"cookie"`
	Token             string                  `json:"token"`
	UID               string                  `json:"uid"`
	UserName          string                  `json:"userName"`
	Avatar            string                  `json:"avatar"`
	DiagHeaders       []string                `json:"diagHeaders"`
	DiagKeys          []string                `json:"diagKeys"`
	TokenPath         string                  `json:"tokenPath"`
}

// SMSBridge is implemented by app bridges that support mobile SMS login.
type SMSBridge interface {
	SendSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error)
	SMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error)
}

// SMSMFABridge is an optional bridge capability for SMS login MFA verification.
type SMSMFABridge interface {
	SMSMFAVerify(ctx context.Context, mobile, code, challengeID string) (*BridgeSMSMFAVerifyResult, error)
}

// SMSProvider is an optional provider capability for Hongguo SMS login.
type SMSProvider interface {
	SendHongguoSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error)
	HongguoSMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error)
}

// SMSMFAProvider is an optional provider capability for Hongguo SMS MFA
// verification. It is kept separate from SMSProvider so existing implementations
// remain compatible.
type SMSMFAProvider interface {
	HongguoSMSMFAVerify(ctx context.Context, mobile, code, challengeID string) (*BridgeSMSMFAVerifyResult, error)
}

type bridgeHTTPError struct {
	endpointPath string
	status       int
	message      string
}

func (e *bridgeHTTPError) Error() string {
	if e.message != "" {
		return fmt.Sprintf("hongguo app bridge %s returned HTTP %d: %s", e.endpointPath, e.status, e.message)
	}
	return fmt.Sprintf("hongguo app bridge %s returned HTTP %d", e.endpointPath, e.status)
}

func (b *BridgeClient) postBridgeJSON(ctx context.Context, endpointPath string, payload, out any) error {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.externalURL != "" {
		return b.postBridgeURL(ctx, b.externalURL, b.externalToken, endpointPath, payload, out)
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := b.ensureProcessLocked(ctx); err != nil {
			return err
		}
		proc := b.proc
		err := b.postBridgeURL(ctx, proc.baseURL, proc.token, endpointPath, payload, out)
		if err == nil {
			return nil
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
		return err
	}
	return lastErr
}

func (b *BridgeClient) postBridgeURL(ctx context.Context, baseURL, bridgeAuthToken, endpointPath string, payload, out any) error {
	reqCtx, cancel := context.WithTimeout(ctx, bridgeRequestTimeout)
	defer cancel()
	body, err := json.Marshal(payload)
	if err != nil {
		return errors.New("hongguo app bridge request failed")
	}
	endpoint := strings.TrimRight(baseURL, "/") + endpointPath
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return errors.New("hongguo app bridge request failed")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if bridgeAuthToken != "" {
		req.Header.Set("Authorization", "Bearer "+bridgeAuthToken)
	}
	res, err := b.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("hongguo app bridge request failed: %v", err)
	}
	defer res.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(res.Body, bridgeMaxBodyBytes+1))
	if err != nil || len(respBody) > bridgeMaxBodyBytes {
		return errors.New("hongguo app bridge response invalid")
	}
	if res.StatusCode != http.StatusOK {
		var envelope struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(respBody, &envelope)
		return &bridgeHTTPError{
			endpointPath: endpointPath,
			status:       res.StatusCode,
			message:      cleanBoundedText(envelope.Error.Message, smsMFAMaxMessageRunes),
		}
	}
	if err := json.Unmarshal(respBody, out); err != nil {
		return errors.New("hongguo app bridge response malformed")
	}
	return nil
}

// SendSMSCode requests a Hongguo mobile login verification code through the
// bridge (official App passport protocol).
func (b *BridgeClient) SendSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error) {
	mobile = strings.TrimSpace(mobile)
	if !validMainlandMobile(mobile) {
		return nil, fmt.Errorf("%w: 手机号格式不正确", ErrInvalidInput)
	}
	var out BridgeSMSCodeResult
	if err := b.postBridgeJSON(ctx, "/account/send-code", map[string]string{"mobile": mobile}, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 手机号格式不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 发送验证码失败，请稍后重试", ErrUpstream)
	}
	return &out, nil
}

// SMSLogin completes a Hongguo mobile SMS login through the bridge.
func (b *BridgeClient) SMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error) {
	mobile = strings.TrimSpace(mobile)
	code = strings.TrimSpace(code)
	if !validMainlandMobile(mobile) || !validSMSCode(code) {
		return nil, fmt.Errorf("%w: 手机号或验证码格式不正确", ErrInvalidInput)
	}
	var out BridgeSMSLoginResult
	if err := b.postBridgeJSON(ctx, "/account/login", map[string]string{"mobile": mobile, "code": code}, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 手机号或验证码格式不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 登录失败，请稍后重试", ErrUpstream)
	}
	if err := normalizeBridgeSMSLoginResult(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

// SMSMFAVerify verifies a pending SMS login MFA challenge through the bridge.
func (b *BridgeClient) SMSMFAVerify(ctx context.Context, mobile, code, challengeID string) (*BridgeSMSMFAVerifyResult, error) {
	mobile = strings.TrimSpace(mobile)
	code = strings.TrimSpace(code)
	challengeID = strings.TrimSpace(challengeID)
	if !validMainlandMobile(mobile) || !validSMSCode(code) || !ValidMFAChallengeID(challengeID) {
		return nil, fmt.Errorf("%w: 手机号、验证码或挑战 ID 不正确", ErrInvalidInput)
	}
	var out BridgeSMSMFAVerifyResult
	payload := map[string]string{"mobile": mobile, "code": code, "challengeId": challengeID}
	if err := b.postBridgeJSON(ctx, "/account/mfa/verify", payload, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 手机号、验证码或挑战 ID 不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 红果安全验证服务暂时不可用", ErrUpstream)
	}
	if err := normalizeBridgeSMSMFAVerifyResult(&out, challengeID); err != nil {
		return nil, err
	}
	return &out, nil
}

func normalizeBridgeSMSLoginResult(res *BridgeSMSLoginResult) error {
	if len(res.Cookie) > smsMFAMaxCookieBytes || len(res.Token) > smsMFAMaxTokenBytes {
		return fmt.Errorf("%w: 登录会话数据过大", ErrUpstream)
	}
	res.Status = strings.TrimSpace(stripControlRunes(res.Status))
	res.Error = cleanBoundedText(res.Error, smsMFAMaxErrorRunes)
	res.ErrorCode = cleanBoundedText(res.ErrorCode, smsMFAMaxErrorCodeRunes)
	res.Message = cleanBoundedText(res.Message, smsMFAMaxMessageRunes)
	res.ChallengeID = strings.TrimSpace(stripControlRunes(res.ChallengeID))
	res.Mobile = strings.TrimSpace(stripControlRunes(res.Mobile))
	res.UID = cleanBoundedText(res.UID, smsMFAMaxUIDRunes)
	res.UserName = cleanBoundedText(res.UserName, smsMFAMaxUserNameRunes)
	res.Avatar = NormalizeAvatarURL(res.Avatar)
	res.DiagHeaders = boundedStringSlice(res.DiagHeaders, smsMFAMaxDiagHeaders, smsMFAMaxDiagHeaderRunes)
	res.DiagKeys = boundedStringSlice(res.DiagKeys, smsMFAMaxDiagHeaders, smsMFAMaxDiagKeyRunes)
	res.TokenPath = cleanBoundedText(res.TokenPath, smsMFAMaxTokenPathRunes)

	isMFA := res.MFARequired || res.Status == "mfaRequired"
	if res.Status != "" && res.Status != "mfaRequired" && res.Status != "error" {
		return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
	}
	if isMFA {
		if res.OK || res.Status == "error" {
			return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
		}
		if res.Pending {
			return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
		}
		if !ValidMFAChallengeID(res.ChallengeID) {
			return fmt.Errorf("%w: 登录响应挑战无效", ErrUpstream)
		}
		if res.Mobile == "" || utf8.RuneCountInString(res.Mobile) > smsMFAMaxMobileFieldRunes {
			return fmt.Errorf("%w: 登录响应手机号无效", ErrUpstream)
		}
		directions, err := validateBridgeMFADirections(res.Directions)
		if err != nil {
			return err
		}
		if res.RequiresManualSMS && len(directions) == 0 {
			return fmt.Errorf("%w: 登录响应缺少安全验证指引", ErrUpstream)
		}
		if res.Message == "" {
			return fmt.Errorf("%w: 登录响应缺少安全验证说明", ErrUpstream)
		}
		res.Directions = directions
		res.MFARequired = true
		res.Status = "mfaRequired"
		res.Avatar = ""
		return nil
	}
	if res.Status == "error" {
		if res.OK {
			return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
		}
		res.Avatar = ""
		return nil
	}
	if res.OK {
		if res.Pending {
			return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
		}
		return nil
	}
	res.Avatar = ""
	if res.Pending || len(res.Directions) > 0 || res.ChallengeID != "" {
		return fmt.Errorf("%w: 登录响应字段异常", ErrUpstream)
	}
	return nil
}

func normalizeBridgeSMSMFAVerifyResult(res *BridgeSMSMFAVerifyResult, challengeID string) error {
	if len(res.Cookie) > smsMFAMaxCookieBytes || len(res.Token) > smsMFAMaxTokenBytes {
		return fmt.Errorf("%w: 登录会话数据过大", ErrUpstream)
	}
	res.Status = strings.TrimSpace(stripControlRunes(res.Status))
	res.Error = cleanBoundedText(res.Error, smsMFAMaxErrorRunes)
	res.ErrorCode = cleanBoundedText(res.ErrorCode, smsMFAMaxErrorCodeRunes)
	res.Message = cleanBoundedText(res.Message, smsMFAMaxMessageRunes)
	res.ChallengeID = strings.TrimSpace(stripControlRunes(res.ChallengeID))
	res.Mobile = strings.TrimSpace(stripControlRunes(res.Mobile))
	res.UID = cleanBoundedText(res.UID, smsMFAMaxUIDRunes)
	res.UserName = cleanBoundedText(res.UserName, smsMFAMaxUserNameRunes)
	res.Avatar = NormalizeAvatarURL(res.Avatar)
	res.DiagHeaders = boundedStringSlice(res.DiagHeaders, smsMFAMaxDiagHeaders, smsMFAMaxDiagHeaderRunes)
	res.DiagKeys = boundedStringSlice(res.DiagKeys, smsMFAMaxDiagHeaders, smsMFAMaxDiagKeyRunes)
	res.TokenPath = cleanBoundedText(res.TokenPath, smsMFAMaxTokenPathRunes)

	if res.OK {
		if res.Pending || res.Status == "mfaPending" || res.Status == "error" || res.ErrorCode != "" {
			return fmt.Errorf("%w: 安全验证响应字段异常", ErrUpstream)
		}
		if res.Status != "" && res.Status != "confirmed" {
			return fmt.Errorf("%w: 安全验证响应字段异常", ErrUpstream)
		}
		if res.ChallengeID != "" && res.ChallengeID != challengeID {
			return fmt.Errorf("%w: 安全验证响应挑战不一致", ErrUpstream)
		}
		return nil
	}
	pending := res.Pending || res.Status == "mfaPending" || res.ErrorCode == "busy"
	if pending {
		if res.Status != "" && res.Status != "mfaPending" {
			return fmt.Errorf("%w: 安全验证响应字段异常", ErrUpstream)
		}
		if res.ChallengeID != "" && (!ValidMFAChallengeID(res.ChallengeID) || res.ChallengeID != challengeID) {
			return fmt.Errorf("%w: 安全验证响应挑战不一致", ErrUpstream)
		}
		if res.Mobile != "" && utf8.RuneCountInString(res.Mobile) > smsMFAMaxMobileFieldRunes {
			return fmt.Errorf("%w: 安全验证响应手机号无效", ErrUpstream)
		}
		if len(res.Directions) > smsMFAMaxDirections {
			return fmt.Errorf("%w: 安全验证指引过多", ErrUpstream)
		}
		directions, err := validateBridgeMFADirections(res.Directions)
		if err != nil {
			return err
		}
		res.Directions = directions
		res.Pending = true
		res.Status = "mfaPending"
		res.Avatar = ""
		return nil
	}
	if res.Status != "" && res.Status != "error" {
		return fmt.Errorf("%w: 安全验证响应字段异常", ErrUpstream)
	}
	if res.Status == "" && res.Error == "" && res.ErrorCode == "" {
		return fmt.Errorf("%w: 安全验证响应缺少结果", ErrUpstream)
	}
	res.Status = "error"
	res.Pending = false
	res.Avatar = ""
	return nil
}

func validateBridgeMFADirections(in []BridgeSMSMFADirection) ([]BridgeSMSMFADirection, error) {
	if len(in) > smsMFAMaxDirections {
		return nil, fmt.Errorf("%w: 安全验证指引过多", ErrUpstream)
	}
	out := make([]BridgeSMSMFADirection, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, item := range in {
		recipient := strings.TrimSpace(stripControlRunes(item.Recipient))
		if !bridgeMFARecipientRe.MatchString(recipient) {
			return nil, fmt.Errorf("%w: 安全验证指引收件号码无效", ErrUpstream)
		}
		text := strings.TrimSpace(stripControlRunes(item.Text))
		if text == "" || utf8.RuneCountInString(text) > smsMFAMaxDirectionText {
			return nil, fmt.Errorf("%w: 安全验证指引内容无效", ErrUpstream)
		}
		key := recipient + "\x00" + text
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, BridgeSMSMFADirection{Recipient: recipient, Text: text})
	}
	return out, nil
}

// SanitizeMFADirections applies lenient bounds/clipping for display: at most
// five entries, trimmed text without control characters, and length caps.
func SanitizeMFADirections(in []BridgeSMSMFADirection) []BridgeSMSMFADirection {
	out := make([]BridgeSMSMFADirection, 0, smsMFAMaxDirections)
	seen := make(map[string]bool, smsMFAMaxDirections)
	for _, item := range in {
		if len(out) >= smsMFAMaxDirections {
			break
		}
		recipient := strings.TrimSpace(stripControlRunes(item.Recipient))
		if !bridgeMFARecipientRe.MatchString(recipient) {
			continue
		}
		text := cleanBoundedText(item.Text, smsMFAMaxDirectionText)
		if text == "" {
			continue
		}
		key := recipient + "\x00" + text
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, BridgeSMSMFADirection{Recipient: recipient, Text: text})
	}
	return out
}

// ValidMFAChallengeID reports whether s is an opaque MFA challenge identifier.
func ValidMFAChallengeID(s string) bool {
	return bridgeMFAChallengeIDRe.MatchString(s)
}

// MaskMobile normalizes an already-masked or full mainland mobile number into
// the display form 138****0000. It returns "" when no valid mobile is present.
func MaskMobile(raw string) string {
	s := strings.TrimSpace(raw)
	if bridgeMaskedMobileRe.MatchString(s) {
		return s
	}
	if len(s) == 11 && validMainlandMobile(s) {
		return s[:3] + "****" + s[7:]
	}
	return ""
}

func stripControlRunes(s string) string {
	if s == "" {
		return ""
	}
	needsClean := false
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			needsClean = true
			break
		}
	}
	if !needsClean {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func cleanBoundedText(s string, maxRunes int) string {
	s = strings.TrimSpace(stripControlRunes(s))
	if maxRunes <= 0 || s == "" {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return strings.TrimSpace(string(runes[:maxRunes]))
}

func boundedStringSlice(items []string, maxItems, maxRunes int) []string {
	if len(items) == 0 {
		return nil
	}
	if len(items) > maxItems {
		items = items[:maxItems]
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		if cleaned := cleanBoundedText(item, maxRunes); cleaned != "" {
			out = append(out, cleaned)
		}
	}
	return out
}

func validMainlandMobile(s string) bool {
	if len(s) != 11 || s[0] != '1' || s[1] < '3' || s[1] > '9' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func validSMSCode(s string) bool {
	if len(s) < 4 || len(s) > 8 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func (p *WebProvider) smsBridge() (SMSBridge, error) {
	if p == nil || p.bridge == nil {
		return nil, fmt.Errorf("%w: 红果 App bridge 未启用", ErrDisabled)
	}
	sb, ok := p.bridge.(SMSBridge)
	if !ok {
		return nil, fmt.Errorf("%w: 红果 App bridge 不支持短信登录", ErrDisabled)
	}
	return sb, nil
}

// SendHongguoSMSCode implements SMSProvider for the real website/App provider.
func (p *WebProvider) SendHongguoSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error) {
	sb, err := p.smsBridge()
	if err != nil {
		return nil, err
	}
	return sb.SendSMSCode(ctx, mobile)
}

// HongguoSMSLogin implements SMSProvider for the real website/App provider.
func (p *WebProvider) HongguoSMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error) {
	sb, err := p.smsBridge()
	if err != nil {
		return nil, err
	}
	return sb.SMSLogin(ctx, mobile, code)
}

// HongguoSMSMFAVerify implements SMSMFAProvider for the real website/App
// provider.
func (p *WebProvider) HongguoSMSMFAVerify(ctx context.Context, mobile, code, challengeID string) (*BridgeSMSMFAVerifyResult, error) {
	sb, err := p.smsBridge()
	if err != nil {
		return nil, err
	}
	mb, ok := sb.(SMSMFABridge)
	if !ok {
		return nil, fmt.Errorf("%w: 红果 App bridge 不支持安全验证", ErrDisabled)
	}
	return mb.SMSMFAVerify(ctx, mobile, code, challengeID)
}
