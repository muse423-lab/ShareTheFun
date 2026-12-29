package hongguo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode"
)

const (
	hongguoMFAQRMaxImageDataURLBytes = 700 * 1024
	hongguoMFAQRMaxRawImageBytes     = 512 * 1024
	hongguoMFAQRMaxEncodedImageBytes = (hongguoMFAQRMaxRawImageBytes*4+2)/3 + 4
	hongguoMFAQRMaxMessageRunes      = 500
	hongguoMFAQRMaxErrorRunes        = 200
)

var (
	bridgeQRAttemptIDRe = regexp.MustCompile(`^[a-f0-9]{32}$`)
	bridgeQRMobileRe    = regexp.MustCompile(`1[3-9][0-9]{9}`)
)

// BridgeMFAQRError is the sanitized error object returned by the bridge for
// QR passwordless login attempts.
type BridgeMFAQRError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// BridgeMFAQRStartResult is the bounded result of starting a QR login attempt
// through the bridge. ImageDataURL is a data:image/(png|jpeg);base64 URL.
type BridgeMFAQRStartResult struct {
	OK           bool              `json:"ok"`
	Status       string            `json:"status"`
	AttemptID    string            `json:"attemptId"`
	ImageDataURL string            `json:"imageDataUrl"`
	ExpiresAt    float64           `json:"expiresAt"`
	PollAfter    float64           `json:"pollAfter"`
	Message      string            `json:"message"`
	Error        *BridgeMFAQRError `json:"error"`
}

// BridgeMFAQRStatusResult is the bounded result of polling a QR login
// attempt. Cookie and Token are only returned to the local Go server for
// encrypted binding storage and are never logged.
type BridgeMFAQRStatusResult struct {
	OK           bool              `json:"ok"`
	Status       string            `json:"status"`
	AttemptID    string            `json:"attemptId"`
	ImageDataURL string            `json:"imageDataUrl"`
	ExpiresAt    float64           `json:"expiresAt"`
	PollAfter    float64           `json:"pollAfter"`
	Message      string            `json:"message"`
	Error        *BridgeMFAQRError `json:"error"`
	Cookie       string            `json:"cookie"`
	Token        string            `json:"token"`
	UID          string            `json:"uid"`
	UserName     string            `json:"userName"`
	Avatar       string            `json:"avatar"`
}

// MFAQRBridge is an optional bridge capability for Hongguo App QR login.
type MFAQRBridge interface {
	StartMFAQR(ctx context.Context) (*BridgeMFAQRStartResult, error)
	PollMFAQR(ctx context.Context, attemptID string) (*BridgeMFAQRStatusResult, error)
}

// MFAQRProvider is an optional provider capability for Hongguo App QR login
// used when risk control asks for an additional security verification.
type MFAQRProvider interface {
	StartHongguoMFAQR(ctx context.Context) (*BridgeMFAQRStartResult, error)
	PollHongguoMFAQR(ctx context.Context, attemptID string) (*BridgeMFAQRStatusResult, error)
}

// ValidMFAQRAttemptID reports whether s is a lowercase 32-hex attempt ID.
func ValidMFAQRAttemptID(s string) bool {
	return bridgeQRAttemptIDRe.MatchString(s)
}

// ValidMFAQRImageDataURL validates that s is a bounded PNG/JPEG base64 data
// URL suitable for rendering as a QR image.
func ValidMFAQRImageDataURL(s string) bool {
	if s == "" || len(s) > hongguoMFAQRMaxImageDataURLBytes {
		return false
	}
	var raw string
	switch {
	case strings.HasPrefix(s, "data:image/png;base64,"):
		raw = s[len("data:image/png;base64,"):]
	case strings.HasPrefix(s, "data:image/jpeg;base64,"):
		raw = s[len("data:image/jpeg;base64,"):]
	default:
		return false
	}
	if raw == "" || len(raw) > hongguoMFAQRMaxEncodedImageBytes {
		return false
	}
	padding := 0
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == '=' {
			padding++
			if padding > 2 || i < len(raw)-2 {
				return false
			}
			continue
		}
		if padding > 0 {
			return false
		}
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/') {
			return false
		}
	}
	unpadded := len(raw)
	for unpadded > 0 && raw[unpadded-1] == '=' {
		unpadded--
	}
	rem := unpadded % 4
	if rem == 1 {
		return false
	}
	var decodedLen int
	switch rem {
	case 0:
		decodedLen = (unpadded / 4) * 3
	case 2:
		decodedLen = (unpadded/4)*3 + 1
	case 3:
		decodedLen = (unpadded/4)*3 + 2
	}
	return decodedLen > 0 && decodedLen <= hongguoMFAQRMaxRawImageBytes
}

func hasBridgeQRControlChars(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

func validBridgeQRErrorCode(code string) bool {
	switch code {
	case "QR_NETWORK", "QR_INVALID_RESPONSE", "QR_VERIFICATION_REQUIRED",
		"QR_UPSTREAM_REJECTED", "QR_EXPIRED", "QR_INVALID_REDIRECT",
		"QR_AUTHORIZATION_FAILED", "QR_INCOMPLETE_SESSION",
		"QR_MOBILE_SESSION_UNAVAILABLE", "QR_LOGIN_FAILED", "QR_FAILED",
		"QR_CANCELLED", "ACCOUNT_CHANGED", "SERVICE_STOPPING",
		"INPUT_INVALID", "QR_NOT_FOUND":
		return true
	default:
		return false
	}
}

func containsBridgeQRCJK(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func sanitizeBridgeQRMessage(raw, fallback string) string {
	s := cleanBoundedText(raw, hongguoMFAQRMaxErrorRunes)
	if s == "" || !containsBridgeQRCJK(s) {
		return fallback
	}
	lower := strings.ToLower(s)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") ||
		strings.Contains(lower, "token") || strings.Contains(lower, "cookie") ||
		strings.Contains(lower, "sessionid") || strings.Contains(lower, "authorization") ||
		strings.Contains(lower, "bearer") || strings.Contains(lower, "password") {
		return fallback
	}
	return bridgeQRMobileRe.ReplaceAllStringFunc(s, func(mobile string) string {
		if len(mobile) == 11 {
			return mobile[:3] + "****" + mobile[7:]
		}
		return "***"
	})
}

func bridgeQRMessageForCode(code string) string {
	switch code {
	case "QR_NETWORK":
		return "暂时无法连接红果扫码登录服务，请稍后重试"
	case "QR_INVALID_RESPONSE":
		return "扫码登录服务返回异常，请刷新二维码"
	case "QR_VERIFICATION_REQUIRED":
		return "官网要求额外安全验证，请稍后刷新或使用验证码登录"
	case "QR_UPSTREAM_REJECTED":
		return "官网暂时无法完成扫码登录，请刷新或使用验证码登录"
	case "QR_EXPIRED":
		return "二维码已失效，请刷新二维码"
	case "QR_INVALID_REDIRECT":
		return "扫码登录的授权地址无效"
	case "QR_AUTHORIZATION_FAILED":
		return "手机已确认，但官网登录授权暂时无法完成，请重试"
	case "QR_INCOMPLETE_SESSION":
		return "手机已确认，但官网没有返回可用登录态，请重新扫码"
	case "QR_MOBILE_SESSION_UNAVAILABLE":
		return "扫码账号暂时无法连接手机账号数据，请使用验证码登录"
	case "QR_LOGIN_FAILED":
		return "扫码登录暂时无法完成，请刷新二维码重试"
	case "QR_CANCELLED":
		return "已取消扫码登录，请刷新二维码重试"
	case "ACCOUNT_CHANGED":
		return "账号已切换，已取消之前的扫码登录"
	case "SERVICE_STOPPING":
		return "播放服务正在退出"
	case "INPUT_INVALID":
		return "扫码登录标识不正确"
	case "QR_NOT_FOUND":
		return "二维码已失效，请刷新二维码"
	default:
		return "扫码登录暂时不可用，请稍后重试"
	}
}

func sanitizeBridgeQRError(err *BridgeMFAQRError, fallbackCode, fallbackMessage string) (string, string) {
	code := ""
	if err != nil {
		code = strings.TrimSpace(stripControlRunes(err.Code))
	}
	if !validBridgeQRErrorCode(code) {
		return fallbackCode, fallbackMessage
	}
	return code, bridgeQRMessageForCode(code)
}

func defaultBridgeMFAQRStatusMessage(status string) string {
	switch status {
	case "waiting":
		return "使用红果短剧 App 扫码登录"
	case "scanned":
		return "已扫码，请在红果短剧 App 中确认登录"
	case "verifying":
		return "手机已确认，正在连接账号"
	case "confirmed":
		return "扫码登录成功，已连接手机历史与收藏"
	case "expired":
		return "二维码已失效，请刷新二维码"
	case "cancelled":
		return "已取消扫码登录，请刷新二维码重试"
	default:
		return "扫码登录暂时无法完成，请刷新二维码重试"
	}
}

func normalizeBridgeMFAQRStartResult(res *BridgeMFAQRStartResult) error {
	if res == nil {
		return fmt.Errorf("%w: 扫码登录响应为空", ErrUpstream)
	}
	res.Status = strings.TrimSpace(stripControlRunes(res.Status))
	res.AttemptID = strings.TrimSpace(stripControlRunes(res.AttemptID))
	res.Message = cleanBoundedText(res.Message, hongguoMFAQRMaxMessageRunes)
	if res.OK {
		if res.Status != "waiting" {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if res.Error != nil && (res.Error.Code != "" || res.Error.Message != "") {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if !ValidMFAQRAttemptID(res.AttemptID) {
			return fmt.Errorf("%w: 扫码登录响应标识无效", ErrUpstream)
		}
		if !ValidMFAQRImageDataURL(res.ImageDataURL) {
			return fmt.Errorf("%w: 扫码登录二维码无效", ErrUpstream)
		}
		if res.ExpiresAt < 0 {
			return fmt.Errorf("%w: 扫码登录有效期异常", ErrUpstream)
		}
		res.Message = sanitizeBridgeQRMessage(res.Message, defaultBridgeMFAQRStatusMessage("waiting"))
		res.Error = nil
		return nil
	}
	if res.Status != "failed" {
		return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
	}
	code, msg := sanitizeBridgeQRError(res.Error, "QR_FAILED", "暂时无法生成二维码，请稍后重试")
	res.Error = &BridgeMFAQRError{Code: code, Message: msg}
	res.Message = sanitizeBridgeQRMessage(res.Message, msg)
	res.AttemptID = ""
	res.ImageDataURL = ""
	res.ExpiresAt = 0
	res.PollAfter = 0
	return nil
}

func normalizeBridgeMFAQRStatusResult(res *BridgeMFAQRStatusResult, attemptID string) error {
	if res == nil {
		return fmt.Errorf("%w: 扫码登录响应为空", ErrUpstream)
	}
	if len(res.Cookie) > smsMFAMaxCookieBytes || len(res.Token) > smsMFAMaxTokenBytes {
		return fmt.Errorf("%w: 登录会话数据过大", ErrUpstream)
	}
	if hasBridgeQRControlChars(res.Cookie) || hasBridgeQRControlChars(res.Token) {
		return fmt.Errorf("%w: 登录会话数据异常", ErrUpstream)
	}
	res.AttemptID = strings.TrimSpace(stripControlRunes(res.AttemptID))
	if res.AttemptID != "" && res.AttemptID != attemptID {
		return fmt.Errorf("%w: 扫码登录响应标识不一致", ErrUpstream)
	}
	res.Status = strings.TrimSpace(stripControlRunes(res.Status))
	res.Message = cleanBoundedText(res.Message, hongguoMFAQRMaxMessageRunes)
	res.Avatar = NormalizeAvatarURL(res.Avatar)
	if res.ImageDataURL != "" && !ValidMFAQRImageDataURL(res.ImageDataURL) {
		return fmt.Errorf("%w: 扫码登录二维码无效", ErrUpstream)
	}
	switch res.Status {
	case "waiting", "scanned", "verifying":
		if !res.OK {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if res.Cookie != "" || res.Token != "" || res.UID != "" || res.UserName != "" {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if res.Error != nil && (res.Error.Code != "" || res.Error.Message != "") {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		res.Error = nil
		res.Avatar = ""
		res.Message = sanitizeBridgeQRMessage(res.Message, defaultBridgeMFAQRStatusMessage(res.Status))
		return nil
	case "confirmed":
		if !res.OK {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if res.Error != nil && (res.Error.Code != "" || res.Error.Message != "") {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		res.Error = nil
		res.Cookie = strings.TrimSpace(res.Cookie)
		res.Token = strings.TrimSpace(res.Token)
		res.UID = cleanBoundedText(res.UID, smsMFAMaxUIDRunes)
		res.UserName = cleanBoundedText(res.UserName, smsMFAMaxUserNameRunes)
		res.ImageDataURL = ""
		res.Message = sanitizeBridgeQRMessage(res.Message, defaultBridgeMFAQRStatusMessage("confirmed"))
		return nil
	case "expired", "cancelled", "failed":
		if res.OK {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		if res.Cookie != "" || res.Token != "" || res.UID != "" || res.UserName != "" {
			return fmt.Errorf("%w: 扫码登录响应字段异常", ErrUpstream)
		}
		fallbackCode := "QR_LOGIN_FAILED"
		fallbackMessage := defaultBridgeMFAQRStatusMessage("failed")
		switch res.Status {
		case "expired":
			fallbackCode, fallbackMessage = "QR_EXPIRED", defaultBridgeMFAQRStatusMessage("expired")
		case "cancelled":
			fallbackCode, fallbackMessage = "QR_CANCELLED", defaultBridgeMFAQRStatusMessage("cancelled")
		}
		code, msg := sanitizeBridgeQRError(res.Error, fallbackCode, fallbackMessage)
		if res.Status == "expired" {
			code, msg = "QR_EXPIRED", defaultBridgeMFAQRStatusMessage("expired")
		} else if res.Status == "cancelled" && code != "ACCOUNT_CHANGED" {
			code, msg = "QR_CANCELLED", defaultBridgeMFAQRStatusMessage("cancelled")
		}
		res.Error = &BridgeMFAQRError{Code: code, Message: msg}
		res.Message = sanitizeBridgeQRMessage(res.Message, msg)
		res.ImageDataURL = ""
		res.Cookie, res.Token, res.UID, res.UserName = "", "", "", ""
		res.Avatar = ""
		return nil
	default:
		return fmt.Errorf("%w: 扫码登录状态异常", ErrUpstream)
	}
}

// StartMFAQR creates a new official Hongguo App QR login attempt through the
// bridge. A business failure (ok=false) is returned as a result, not an error.
func (b *BridgeClient) StartMFAQR(ctx context.Context) (*BridgeMFAQRStartResult, error) {
	var out BridgeMFAQRStartResult
	if err := b.postBridgeJSON(ctx, "/account/qr/start", map[string]struct{}{}, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 扫码登录请求不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 获取红果扫码登录二维码失败，请稍后重试", ErrUpstream)
	}
	if err := normalizeBridgeMFAQRStartResult(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PollMFAQR polls an official Hongguo App QR login attempt through the bridge.
// Terminal states (expired/cancelled/failed) are returned as business results.
func (b *BridgeClient) PollMFAQR(ctx context.Context, attemptID string) (*BridgeMFAQRStatusResult, error) {
	attemptID = strings.TrimSpace(attemptID)
	if !ValidMFAQRAttemptID(attemptID) {
		return nil, fmt.Errorf("%w: 扫码登录标识不正确", ErrInvalidInput)
	}
	var out BridgeMFAQRStatusResult
	payload := map[string]string{"attemptId": attemptID}
	if err := b.postBridgeJSON(ctx, "/account/qr/status", payload, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 扫码登录标识不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 红果扫码登录服务暂时不可用，请稍后重试", ErrUpstream)
	}
	if err := normalizeBridgeMFAQRStatusResult(&out, attemptID); err != nil {
		return nil, err
	}
	return &out, nil
}

func (p *WebProvider) mfaQRBridge() (MFAQRBridge, error) {
	if p == nil || p.bridge == nil {
		return nil, fmt.Errorf("%w: 红果 App bridge 未启用", ErrDisabled)
	}
	qb, ok := p.bridge.(MFAQRBridge)
	if !ok {
		return nil, fmt.Errorf("%w: 红果 App bridge 不支持扫码登录", ErrDisabled)
	}
	return qb, nil
}

// StartHongguoMFAQR implements MFAQRProvider for the real website/App
// provider.
func (p *WebProvider) StartHongguoMFAQR(ctx context.Context) (*BridgeMFAQRStartResult, error) {
	qb, err := p.mfaQRBridge()
	if err != nil {
		return nil, err
	}
	return qb.StartMFAQR(ctx)
}

// PollHongguoMFAQR implements MFAQRProvider for the real website/App provider.
func (p *WebProvider) PollHongguoMFAQR(ctx context.Context, attemptID string) (*BridgeMFAQRStatusResult, error) {
	qb, err := p.mfaQRBridge()
	if err != nil {
		return nil, err
	}
	return qb.PollMFAQR(ctx, attemptID)
}
