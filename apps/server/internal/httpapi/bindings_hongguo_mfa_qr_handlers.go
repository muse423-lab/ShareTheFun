package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/hongguo"
)

const (
	hongguoMFAQRTTL                 = 15 * time.Minute
	hongguoMFAQRMaxPerUser          = 1
	hongguoMFAQRMaxTotal            = 512
	hongguoMFAQRDefaultExpiresIn    = 60
	hongguoMFAQRMaxExpiresIn        = 600
	hongguoMFAQRExpiredMessage      = "二维码已失效，请刷新二维码"
	hongguoMFAQREmptySessionMessage = "扫码登录未返回有效会话，请重试"
	hongguoMFAQRCancelledMessage    = "已取消扫码登录，请刷新二维码重试"
	hongguoMFAQRFailedMessage       = "扫码登录暂时无法完成，请刷新二维码重试"
	hongguoMFAQRStartFailedMessage  = "获取红果扫码登录二维码失败，请稍后重试"
	hongguoMFAQRUpstreamMessage     = "红果扫码登录服务暂时不可用，请稍后重试"
	hongguoMFAQRInvalidRequestMsg   = "扫码登录请求不正确"
	hongguoMFAQRDisabledMessage     = "本服务未启用红果短剧扫码登录"
	hongguoMFAQRWaitingMessage      = "使用红果短剧 App 扫码登录"
	hongguoMFAQRScannedMessage      = "已扫码，请在红果短剧 App 中确认登录"
	hongguoMFAQRVerifyingMessage    = "手机已确认，正在连接账号"
)

var (
	hongguoMFAQRSessionRe = regexp.MustCompile(`^[a-f0-9]{32}$`)
)

type hongguoMFAQRAttempt struct {
	attemptID   string
	userID      uuid.UUID
	sessionHash string
	expiresAt   time.Time
}

func (s *Server) hongguoMFAQRProvider() (hongguo.MFAQRProvider, bool) {
	if s == nil || s.hongguo == nil {
		return nil, false
	}
	provider, ok := s.hongguo.(hongguo.MFAQRProvider)
	return provider, ok
}

func (s *Server) hongguoMFAQRNowTime() time.Time {
	if s != nil && s.hongguoMFAQRNow != nil {
		return s.hongguoMFAQRNow()
	}
	return time.Now()
}

func containsHongguoMFAQRCJK(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func hongguoMFAQRSafeMessage(raw, fallback string) string {
	msg := redactHongguoSMSText(raw, 200)
	if msg == "" || !containsHongguoMFAQRCJK(msg) {
		return fallback
	}
	lower := strings.ToLower(msg)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") ||
		strings.Contains(lower, "token") || strings.Contains(lower, "cookie") ||
		strings.Contains(lower, "sessionid") || strings.Contains(lower, "authorization") ||
		strings.Contains(lower, "bearer") || strings.Contains(lower, "password") {
		return fallback
	}
	return msg
}

func hongguoMFAQRResultMessage(primary string, err *hongguo.BridgeMFAQRError, fallback string) string {
	if msg := hongguoMFAQRSafeMessage(primary, ""); msg != "" {
		return msg
	}
	if err != nil {
		if msg := hongguoMFAQRSafeMessage(err.Message, ""); msg != "" {
			return msg
		}
	}
	return fallback
}

func hongguoMFAQRSafeErrorCode(err *hongguo.BridgeMFAQRError, fallback string) string {
	if err == nil {
		return fallback
	}
	switch strings.TrimSpace(err.Code) {
	case "QR_NETWORK", "QR_INVALID_RESPONSE", "QR_VERIFICATION_REQUIRED",
		"QR_UPSTREAM_REJECTED", "QR_EXPIRED", "QR_INVALID_REDIRECT",
		"QR_AUTHORIZATION_FAILED", "QR_INCOMPLETE_SESSION",
		"QR_MOBILE_SESSION_UNAVAILABLE", "QR_LOGIN_FAILED", "QR_FAILED",
		"QR_CANCELLED", "ACCOUNT_CHANGED", "SERVICE_STOPPING",
		"INPUT_INVALID", "QR_NOT_FOUND":
		return strings.TrimSpace(err.Code)
	default:
		return fallback
	}
}

func (s *Server) cleanupHongguoMFAQRLocked(now time.Time) {
	for id, entry := range s.hongguoMFAQRAttempts {
		if entry == nil || !now.Before(entry.expiresAt) {
			delete(s.hongguoMFAQRAttempts, id)
		}
	}
}

func (s *Server) clearHongguoMFAQRForUser(userID uuid.UUID) {
	if s == nil {
		return
	}
	s.hongguoMFAQRMu.Lock()
	defer s.hongguoMFAQRMu.Unlock()
	for id, entry := range s.hongguoMFAQRAttempts {
		if entry != nil && entry.userID == userID {
			delete(s.hongguoMFAQRAttempts, id)
		}
	}
}

func (s *Server) storeHongguoMFAQRAttempt(user authedUser, attemptID string, now time.Time) {
	s.hongguoMFAQRMu.Lock()
	defer s.hongguoMFAQRMu.Unlock()
	if s.hongguoMFAQRAttempts == nil {
		s.hongguoMFAQRAttempts = make(map[string]*hongguoMFAQRAttempt)
	}
	s.cleanupHongguoMFAQRLocked(now)
	// A new start always replaces that user's previous attempt ownership.
	for id, entry := range s.hongguoMFAQRAttempts {
		if entry != nil && entry.userID == user.ID {
			delete(s.hongguoMFAQRAttempts, id)
		}
	}
	for len(s.hongguoMFAQRAttempts) >= hongguoMFAQRMaxTotal {
		var oldestID string
		var oldestExpiry time.Time
		found := false
		for id, entry := range s.hongguoMFAQRAttempts {
			if entry == nil {
				delete(s.hongguoMFAQRAttempts, id)
				continue
			}
			if !found || entry.expiresAt.Before(oldestExpiry) {
				oldestID, oldestExpiry, found = id, entry.expiresAt, true
			}
		}
		if !found {
			break
		}
		delete(s.hongguoMFAQRAttempts, oldestID)
	}
	s.hongguoMFAQRAttempts[attemptID] = &hongguoMFAQRAttempt{
		attemptID:   attemptID,
		userID:      user.ID,
		sessionHash: hongguoSMSMfaSessionFingerprint(user.Token),
		expiresAt:   now.Add(hongguoMFAQRTTL),
	}
}

func (s *Server) lookupHongguoMFAQRAttempt(user authedUser, attemptID string, now time.Time) bool {
	s.hongguoMFAQRMu.Lock()
	defer s.hongguoMFAQRMu.Unlock()
	s.cleanupHongguoMFAQRLocked(now)
	entry := s.hongguoMFAQRAttempts[attemptID]
	if entry == nil {
		return false
	}
	if entry.userID != user.ID {
		return false
	}
	if entry.sessionHash != hongguoSMSMfaSessionFingerprint(user.Token) {
		return false
	}
	if !now.Before(entry.expiresAt) {
		delete(s.hongguoMFAQRAttempts, attemptID)
		return false
	}
	return true
}

func (s *Server) removeHongguoMFAQRAttempt(userID uuid.UUID, attemptID string) {
	if s == nil {
		return
	}
	s.hongguoMFAQRMu.Lock()
	defer s.hongguoMFAQRMu.Unlock()
	if entry := s.hongguoMFAQRAttempts[attemptID]; entry != nil && entry.userID == userID {
		delete(s.hongguoMFAQRAttempts, attemptID)
	}
}

func hongguoMFAQRStatusMessage(status, providerMessage string) string {
	fallback := hongguoMFAQRFailedMessage
	switch status {
	case "waiting":
		fallback = hongguoMFAQRWaitingMessage
	case "scanned":
		fallback = hongguoMFAQRScannedMessage
	case "verifying":
		fallback = hongguoMFAQRVerifyingMessage
	}
	return hongguoMFAQRResultMessage(providerMessage, nil, fallback)
}

// parseHongguoMFAQRStartBody accepts only an empty body or an empty JSON
// object. Any browser-supplied fields or malformed payloads are rejected
// before the bridge can be reached.
func parseHongguoMFAQRStartBody(c *gin.Context) bool {
	if c == nil || c.Request == nil || c.Request.Body == nil {
		return true
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, 4097))
	if err != nil || len(body) > 4096 {
		return false
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return true
	}
	var payload map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	if err := dec.Decode(&payload); err != nil || payload == nil || len(payload) != 0 {
		return false
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return false
	}
	return true
}

// handleHongguoSmsMFAQRStart creates a QR login attempt that can be scanned in
// the Hongguo App to clear additional security verification.
func (s *Server) handleHongguoSmsMFAQRStart(c *gin.Context) {
	user, ok := currentUser(c)
	if !ok {
		abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return
	}
	if !parseHongguoMFAQRStartBody(c) {
		s.log.Info("hongguo sms mfa qr start", "status", "error", "errorCode", "invalid_input")
		abortError(c, http.StatusBadRequest, "invalid_input", "请求格式不正确")
		return
	}
	if !s.checkHongguoNotBound(c) {
		return
	}
	provider, ok := s.hongguoMFAQRProvider()
	if !ok {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", hongguoMFAQRDisabledMessage)
		return
	}
	s.clearHongguoMFAQRForUser(user.ID)
	res, err := provider.StartHongguoMFAQR(c.Request.Context())
	if err != nil {
		switch {
		case errors.Is(err, hongguo.ErrDisabled):
			s.log.Info("hongguo sms mfa qr start", "status", "error", "errorCode", "disabled")
			abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", hongguoMFAQRDisabledMessage)
		case errors.Is(err, hongguo.ErrInvalidInput):
			s.log.Info("hongguo sms mfa qr start", "status", "error", "errorCode", "invalid_input")
			abortError(c, http.StatusBadRequest, "invalid_input", hongguoMFAQRInvalidRequestMsg)
		default:
			s.log.Warn("hongguo sms mfa qr start upstream error", "errorClass", hongguoSMSUpstreamErrorClass(err))
			abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRStartFailedMessage)
		}
		return
	}
	if res == nil || !res.OK || res.Status != "waiting" {
		message := hongguoMFAQRStartFailedMessage
		code := "QR_FAILED"
		if res != nil {
			message = hongguoMFAQRResultMessage(res.Message, res.Error, message)
			code = hongguoMFAQRSafeErrorCode(res.Error, code)
		}
		s.log.Info("hongguo sms mfa qr start", "status", "failed", "errorCode", code)
		abortError(c, http.StatusBadGateway, "binding_upstream", message)
		return
	}
	if !hongguo.ValidMFAQRAttemptID(res.AttemptID) {
		s.log.Warn("hongguo sms mfa qr start invalid response", "errorClass", "invalid_attempt")
		abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRStartFailedMessage)
		return
	}
	if !hongguo.ValidMFAQRImageDataURL(res.ImageDataURL) {
		s.log.Warn("hongguo sms mfa qr start invalid response", "errorClass", "invalid_qr")
		abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRStartFailedMessage)
		return
	}
	now := s.hongguoMFAQRNowTime()
	expiresIn := hongguoMFAQRDefaultExpiresIn
	if res.ExpiresAt > 0 && !math.IsNaN(res.ExpiresAt) && !math.IsInf(res.ExpiresAt, 0) {
		diff := math.Ceil(res.ExpiresAt - float64(now.UnixNano())/float64(time.Second))
		switch {
		case diff < 1:
			expiresIn = 1
		case diff > hongguoMFAQRMaxExpiresIn:
			expiresIn = hongguoMFAQRMaxExpiresIn
		default:
			expiresIn = int(diff)
		}
	}
	s.storeHongguoMFAQRAttempt(user, res.AttemptID, now)
	s.log.Info("hongguo sms mfa qr start", "status", "waiting", "expiresIn", expiresIn)
	c.JSON(http.StatusOK, api.BindingQrStartResponse{
		SessionId: res.AttemptID,
		QrUrl:     res.ImageDataURL,
		ExpiresIn: expiresIn,
	})
}

// handleHongguoSmsMFAQRPoll polls a QR login attempt owned by the current
// authenticated user/session and saves the binding once confirmed.
func (s *Server) handleHongguoSmsMFAQRPoll(c *gin.Context) {
	user, ok := currentUser(c)
	if !ok {
		abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return
	}
	sessionID := c.Param("sessionId")
	if !hongguoMFAQRSessionRe.MatchString(sessionID) {
		abortError(c, http.StatusBadRequest, "invalid_input", "参数不正确")
		return
	}
	provider, ok := s.hongguoMFAQRProvider()
	if !ok {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", hongguoMFAQRDisabledMessage)
		return
	}
	now := s.hongguoMFAQRNowTime()
	if !s.lookupHongguoMFAQRAttempt(user, sessionID, now) {
		message := hongguoMFAQRExpiredMessage
		s.log.Info("hongguo sms mfa qr poll", "status", "expired", "errorCode", "attempt_unavailable")
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusExpired, Message: &message})
		return
	}
	// A live attempt belongs to an unbound user. If another flow bound the
	// account in the meantime, reject without polling the bridge; consumed or
	// expired attempts already returned expired above.
	if !s.checkHongguoNotBound(c) {
		return
	}
	res, err := provider.PollHongguoMFAQR(c.Request.Context(), sessionID)
	if err != nil {
		switch {
		case errors.Is(err, hongguo.ErrDisabled):
			s.log.Info("hongguo sms mfa qr poll", "status", "error", "errorCode", "disabled")
			abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", hongguoMFAQRDisabledMessage)
		case errors.Is(err, hongguo.ErrInvalidInput):
			s.log.Info("hongguo sms mfa qr poll", "status", "error", "errorCode", "invalid_input")
			abortError(c, http.StatusBadRequest, "invalid_input", hongguoMFAQRInvalidRequestMsg)
		default:
			s.log.Warn("hongguo sms mfa qr poll upstream error", "errorClass", hongguoSMSUpstreamErrorClass(err))
			abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRUpstreamMessage)
		}
		return
	}
	if res == nil {
		s.log.Warn("hongguo sms mfa qr poll malformed", "errorClass", "empty_result")
		abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRUpstreamMessage)
		return
	}
	if res.AttemptID != "" && res.AttemptID != sessionID {
		s.log.Warn("hongguo sms mfa qr poll malformed", "errorClass", "attempt_mismatch")
		abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRUpstreamMessage)
		return
	}
	status := strings.ToLower(strings.TrimSpace(res.Status))
	switch status {
	case "waiting", "scanned", "verifying":
		message := hongguoMFAQRStatusMessage(status, res.Message)
		apiStatus := bindingStatusWaiting
		switch status {
		case "scanned":
			apiStatus = bindingStatusScanned
		case "verifying":
			apiStatus = bindingStatusVerify
		}
		s.log.Info("hongguo sms mfa qr poll", "status", status)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: apiStatus, Message: &message})
	case "confirmed":
		s.removeHongguoMFAQRAttempt(user.ID, sessionID)
		s.clearHongguoSMSMfaForUser(user.ID)
		cookie := strings.TrimSpace(res.Cookie)
		token := strings.TrimSpace(res.Token)
		if cookie == "" && token == "" {
			message := hongguoMFAQREmptySessionMessage
			s.log.Info("hongguo sms mfa qr poll", "status", "error", "errorCode", "empty_session")
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
			return
		}
		binding, saved := s.saveHongguoSMSBinding(c, user, cookie, token, res.UID, res.UserName, res.Avatar)
		if !saved {
			s.log.Info("hongguo sms mfa qr poll", "status", "error", "errorCode", "binding_failed")
			return
		}
		s.log.Info("hongguo sms mfa qr poll", "status", "confirmed", "bindingSaved", true)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:  bindingStatusConfirmed,
			Binding: &binding,
		})
	case "expired":
		s.removeHongguoMFAQRAttempt(user.ID, sessionID)
		message := hongguoMFAQRResultMessage(res.Message, res.Error, hongguoMFAQRExpiredMessage)
		s.log.Info("hongguo sms mfa qr poll", "status", "expired",
			"errorCode", hongguoMFAQRSafeErrorCode(res.Error, "QR_EXPIRED"))
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusExpired, Message: &message})
	case "cancelled", "failed":
		s.removeHongguoMFAQRAttempt(user.ID, sessionID)
		fallback := hongguoMFAQRFailedMessage
		defaultCode := "QR_LOGIN_FAILED"
		if status == "cancelled" {
			fallback = hongguoMFAQRCancelledMessage
			defaultCode = "QR_CANCELLED"
		}
		message := hongguoMFAQRResultMessage(res.Message, res.Error, fallback)
		s.log.Info("hongguo sms mfa qr poll", "status", "error",
			"errorCode", hongguoMFAQRSafeErrorCode(res.Error, defaultCode))
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
	default:
		s.log.Warn("hongguo sms mfa qr poll malformed", "errorClass", "unknown_status")
		abortError(c, http.StatusBadGateway, "binding_upstream", hongguoMFAQRUpstreamMessage)
	}
}
