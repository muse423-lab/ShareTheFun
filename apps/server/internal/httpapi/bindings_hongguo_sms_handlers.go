package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

var (
	hongguoSMSMobileRe     = regexp.MustCompile(`^1[3-9][0-9]{9}$`)
	hongguoSMSCodeRe       = regexp.MustCompile(`^[0-9]{4,8}$`)
	hongguoSMSChallengeRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	hongguoSMSMobileInText = regexp.MustCompile(`1[3-9][0-9]{9}`)
)

const (
	hongguoSMSMFATTL               = 15 * time.Minute
	hongguoSMSMFAMaxPerUser        = 3
	hongguoSMSMFAMaxTotal          = 1024
	hongguoSMSMFATopMessage        = "该账号需要完成安全验证：请保留原登录短信验证码，并按指引发送短信后继续绑定"
	hongguoSMSMFADefaultChallenge  = "使用登录手机号的系统短信应用发送以下文字，然后在当前页面完成验证。无需安装红果手机应用。"
	hongguoSMSMFAPendingDefault    = "尚未确认收到验证短信，请确认已向指定号码发送短信后稍后再试"
	hongguoSMSMFAExpiredMessage    = "安全验证已过期，请重新发送验证码后重试"
	hongguoSMSMFAAccountChangedMsg = "验证手机号或登录会话已变更，请重新发送验证码"
	hongguoSMSMFAUnsupportedMsg    = "该账号要求的安全验证方式暂不支持，无法通过短信验证完成绑定"
	hongguoSMSMFAMissingContextMsg = "安全验证上下文缺失，请重新发送验证码后重试"
	hongguoSMSMFAInvalidCodeMsg    = "验证码不正确或安全验证未通过，请核对原短信验证码后重试"
	hongguoSMSMFAFailedMsg         = "安全验证未通过，请稍后重试"
	hongguoSMSMFAGenericErrorMsg   = "登录失败，请稍后重试"
	hongguoSMSMFAEmptySessionMsg   = "登录未返回有效会话，请重试"
)

type hongguoSMSMFAChallenge struct {
	userID      uuid.UUID
	sessionHash string
	mobile      string
	expiresAt   time.Time
	challenge   api.HongguoSmsMfaChallenge
}

type hongguoSMSMFALookupResult int

const (
	hongguoSMSMFALookupOK hongguoSMSMFALookupResult = iota
	hongguoSMSMFALookupMissing
	hongguoSMSMFALookupForeign
	hongguoSMSMFALookupAccountChanged
)

// hongguoSMSMFAProvider returns the optional MFA verification capability.
func (s *Server) hongguoSMSMFAProvider() (hongguo.SMSMFAProvider, bool) {
	if s == nil || s.hongguo == nil {
		return nil, false
	}
	provider, ok := s.hongguo.(hongguo.SMSMFAProvider)
	return provider, ok
}

func (s *Server) hongguoSMSProvider() (hongguo.SMSProvider, bool) {
	if s == nil || s.hongguo == nil {
		return nil, false
	}
	provider, ok := s.hongguo.(hongguo.SMSProvider)
	return provider, ok
}

func hongguoSMSUpstreamErrorClass(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, hongguo.ErrDisabled):
		return "disabled"
	case errors.Is(err, hongguo.ErrInvalidInput):
		return "invalid_input"
	default:
		return "upstream"
	}
}

func (s *Server) writeHongguoSMSUpstreamError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, hongguo.ErrDisabled):
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
	case errors.Is(err, hongguo.ErrInvalidInput):
		abortError(c, http.StatusBadRequest, "invalid_input", "手机号或验证码格式不正确")
	default:
		s.log.Warn("hongguo sms upstream error", "errorClass", hongguoSMSUpstreamErrorClass(err))
		abortError(c, http.StatusBadGateway, "binding_upstream", "红果短剧登录服务暂时不可用，请稍后重试")
	}
}

func (s *Server) checkHongguoNotBound(c *gin.Context) bool {
	user, _ := currentUser(c)
	_, err := s.queries.GetUserBinding(c.Request.Context(), db.GetUserBindingParams{
		UserID:   user.ID,
		Platform: "hongguo",
	})
	if err == nil {
		abortError(c, http.StatusConflict, "already_bound", "该平台已绑定，请先解除绑定")
		return false
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		s.log.Error("check hongguo binding", "errorClass", "database")
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return false
	}
	return true
}

func (s *Server) hongguoSMSMfaNowTime() time.Time {
	if s != nil && s.hongguoSMSMfaNow != nil {
		return s.hongguoSMSMfaNow()
	}
	return time.Now()
}

func hongguoSMSMfaSessionFingerprint(token string) string {
	if strings.TrimSpace(token) == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func cloneHongguoSMSMfaChallenge(ch api.HongguoSmsMfaChallenge) api.HongguoSmsMfaChallenge {
	out := ch
	out.Directions = append(make([]api.HongguoSmsMfaDirection, 0, len(ch.Directions)), ch.Directions...)
	return out
}

func (s *Server) cleanupHongguoSMSMfaLocked(now time.Time) {
	for id, entry := range s.hongguoSMSMfaChallenges {
		if entry == nil || !now.Before(entry.expiresAt) {
			delete(s.hongguoSMSMfaChallenges, id)
		}
	}
}

func (s *Server) evictOldestHongguoSMSMfaLocked(match func(*hongguoSMSMFAChallenge) bool) {
	var oldestID string
	var oldestExpiry time.Time
	found := false
	for id, entry := range s.hongguoSMSMfaChallenges {
		if entry == nil || (match != nil && !match(entry)) {
			continue
		}
		if !found || entry.expiresAt.Before(oldestExpiry) {
			oldestID = id
			oldestExpiry = entry.expiresAt
			found = true
		}
	}
	if found {
		delete(s.hongguoSMSMfaChallenges, oldestID)
	}
}

func (s *Server) clearHongguoSMSMfaForUser(userID uuid.UUID) {
	if s == nil {
		return
	}
	now := s.hongguoSMSMfaNowTime()
	s.hongguoSMSMfaMu.Lock()
	defer s.hongguoSMSMfaMu.Unlock()
	if s.hongguoSMSMfaChallenges == nil {
		return
	}
	s.cleanupHongguoSMSMfaLocked(now)
	for id, entry := range s.hongguoSMSMfaChallenges {
		if entry != nil && entry.userID == userID {
			delete(s.hongguoSMSMfaChallenges, id)
		}
	}
}

func (s *Server) removeHongguoSMSMfaChallengeForUser(userID uuid.UUID, challengeID string) {
	if s == nil {
		return
	}
	s.hongguoSMSMfaMu.Lock()
	defer s.hongguoSMSMfaMu.Unlock()
	if entry := s.hongguoSMSMfaChallenges[challengeID]; entry != nil && entry.userID == userID {
		delete(s.hongguoSMSMfaChallenges, challengeID)
	}
}

func (s *Server) storeHongguoSMSMfaChallenge(user authedUser, mobile string, challenge api.HongguoSmsMfaChallenge) {
	now := s.hongguoSMSMfaNowTime()
	s.hongguoSMSMfaMu.Lock()
	defer s.hongguoSMSMfaMu.Unlock()
	if s.hongguoSMSMfaChallenges == nil {
		s.hongguoSMSMfaChallenges = make(map[string]*hongguoSMSMFAChallenge)
	}
	s.cleanupHongguoSMSMfaLocked(now)
	// A new login attempt invalidates any previous unfinished challenge.
	for id, entry := range s.hongguoSMSMfaChallenges {
		if entry != nil && entry.userID == user.ID {
			delete(s.hongguoSMSMfaChallenges, id)
		}
	}
	for {
		count := 0
		for _, entry := range s.hongguoSMSMfaChallenges {
			if entry != nil && entry.userID == user.ID {
				count++
			}
		}
		if count < hongguoSMSMFAMaxPerUser {
			break
		}
		s.evictOldestHongguoSMSMfaLocked(func(entry *hongguoSMSMFAChallenge) bool {
			return entry.userID == user.ID
		})
	}
	for len(s.hongguoSMSMfaChallenges) >= hongguoSMSMFAMaxTotal {
		s.evictOldestHongguoSMSMfaLocked(nil)
	}
	s.hongguoSMSMfaChallenges[challenge.ChallengeId] = &hongguoSMSMFAChallenge{
		userID:      user.ID,
		sessionHash: hongguoSMSMfaSessionFingerprint(user.Token),
		mobile:      mobile,
		expiresAt:   now.Add(hongguoSMSMFATTL),
		challenge:   cloneHongguoSMSMfaChallenge(challenge),
	}
}

func (s *Server) lookupHongguoSMSMfaChallenge(user authedUser, challengeID, mobile string) (hongguoSMSMFAChallenge, hongguoSMSMFALookupResult) {
	now := s.hongguoSMSMfaNowTime()
	s.hongguoSMSMfaMu.Lock()
	defer s.hongguoSMSMfaMu.Unlock()
	s.cleanupHongguoSMSMfaLocked(now)
	entry, ok := s.hongguoSMSMfaChallenges[challengeID]
	if !ok || entry == nil {
		return hongguoSMSMFAChallenge{}, hongguoSMSMFALookupMissing
	}
	if entry.userID != user.ID {
		return hongguoSMSMFAChallenge{}, hongguoSMSMFALookupForeign
	}
	if entry.sessionHash != hongguoSMSMfaSessionFingerprint(user.Token) || entry.mobile != mobile {
		delete(s.hongguoSMSMfaChallenges, challengeID)
		return hongguoSMSMFAChallenge{}, hongguoSMSMFALookupAccountChanged
	}
	return hongguoSMSMFAChallenge{
		userID:      entry.userID,
		sessionHash: entry.sessionHash,
		mobile:      entry.mobile,
		expiresAt:   entry.expiresAt,
		challenge:   cloneHongguoSMSMfaChallenge(entry.challenge),
	}, hongguoSMSMFALookupOK
}

func (s *Server) updateHongguoSMSMfaPending(user authedUser, challengeID, message string, directions []hongguo.BridgeSMSMFADirection) (api.HongguoSmsMfaChallenge, bool) {
	now := s.hongguoSMSMfaNowTime()
	s.hongguoSMSMfaMu.Lock()
	defer s.hongguoSMSMfaMu.Unlock()
	s.cleanupHongguoSMSMfaLocked(now)
	entry := s.hongguoSMSMfaChallenges[challengeID]
	if entry == nil || entry.userID != user.ID || entry.sessionHash != hongguoSMSMfaSessionFingerprint(user.Token) {
		return api.HongguoSmsMfaChallenge{}, false
	}
	if message != "" {
		entry.challenge.Message = message
	}
	if apiDirs := toAPIMFADirections(directions); len(apiDirs) > 0 {
		entry.challenge.Directions = apiDirs
	}
	return cloneHongguoSMSMfaChallenge(entry.challenge), true
}

func stripHongguoSMSControl(s string) string {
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

func cleanHongguoSMSText(raw string, maxRunes int) string {
	s := strings.TrimSpace(stripHongguoSMSControl(raw))
	if s == "" || maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return strings.TrimSpace(string(runes[:maxRunes]))
}

func redactHongguoSMSText(raw string, maxRunes int) string {
	s := strings.TrimSpace(stripHongguoSMSControl(raw))
	if s == "" || maxRunes <= 0 {
		return ""
	}
	s = hongguoSMSMobileInText.ReplaceAllStringFunc(s, func(mobile string) string {
		if masked := hongguo.MaskMobile(mobile); masked != "" {
			return masked
		}
		return "***"
	})
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return strings.TrimSpace(string(runes[:maxRunes]))
}

func toAPIMFADirections(in []hongguo.BridgeSMSMFADirection) []api.HongguoSmsMfaDirection {
	sanitized := hongguo.SanitizeMFADirections(in)
	out := make([]api.HongguoSmsMfaDirection, 0, len(sanitized))
	for _, item := range sanitized {
		out = append(out, api.HongguoSmsMfaDirection{Recipient: item.Recipient, Text: item.Text})
	}
	return out
}

func maskHongguoSMSMobile(providerMobile, fallbackMobile string) string {
	if masked := hongguo.MaskMobile(providerMobile); masked != "" {
		return masked
	}
	if masked := hongguo.MaskMobile(fallbackMobile); masked != "" {
		return masked
	}
	return "***"
}

func buildHongguoSMSMfaChallenge(challengeID, providerMobile, fallbackMobile, providerMessage string, requiresManualSMS bool, directions []hongguo.BridgeSMSMFADirection) (api.HongguoSmsMfaChallenge, bool) {
	challengeID = strings.TrimSpace(challengeID)
	if !hongguoSMSChallengeRe.MatchString(challengeID) {
		return api.HongguoSmsMfaChallenge{}, false
	}
	apiDirs := toAPIMFADirections(directions)
	if requiresManualSMS && len(apiDirs) == 0 {
		return api.HongguoSmsMfaChallenge{}, false
	}
	message := redactHongguoSMSText(providerMessage, 500)
	if message == "" {
		message = hongguoSMSMFADefaultChallenge
	}
	return api.HongguoSmsMfaChallenge{
		ChallengeId:       challengeID,
		Mobile:            maskHongguoSMSMobile(providerMobile, fallbackMobile),
		RequiresManualSms: requiresManualSMS,
		Directions:        apiDirs,
		Message:           message,
	}, true
}

func hongguoSMSMFAErrorMessageForCode(code string) string {
	switch strings.TrimSpace(code) {
	case "mfa_expired":
		return hongguoSMSMFAExpiredMessage
	case "mfa_account_changed":
		return hongguoSMSMFAAccountChangedMsg
	case "mfa_unsupported":
		return hongguoSMSMFAUnsupportedMsg
	case "mfa_context_missing":
		return hongguoSMSMFAMissingContextMsg
	case "mfa_invalid_code":
		return hongguoSMSMFAInvalidCodeMsg
	case "mfa_failed":
		return hongguoSMSMFAFailedMsg
	default:
		return ""
	}
}

func hongguoSMSMFATerminalCode(code string) bool {
	switch strings.TrimSpace(code) {
	case "mfa_expired", "mfa_account_changed", "mfa_unsupported", "mfa_context_missing":
		return true
	default:
		return false
	}
}

func hongguoSMSMFAVerifyErrorMessage(res *hongguo.BridgeSMSMFAVerifyResult) string {
	if res == nil {
		return hongguoSMSMFAFailedMsg
	}
	code := strings.TrimSpace(res.ErrorCode)
	if msg := hongguoSMSMFAErrorMessageForCode(code); msg != "" {
		if code == "mfa_failed" &&
			(strings.TrimSpace(res.Error) == hongguoSMSMFAEmptySessionMsg || strings.TrimSpace(res.Message) == hongguoSMSMFAEmptySessionMsg) {
			return hongguoSMSMFAEmptySessionMsg
		}
		return msg
	}
	return hongguoSMSMFAFailedMsg
}

func (s *Server) saveHongguoSMSBinding(c *gin.Context, user authedUser, cookie, token, uid, userName, avatar string) (api.PlatformBinding, bool) {
	cookieHeader := strings.TrimSpace(cookie)
	authToken := strings.TrimSpace(token)
	storedCredential := hongguo.EncodeCredential(cookieHeader, authToken)
	sealed, err := s.bindingBox.Seal([]byte(storedCredential))
	if err != nil {
		s.log.Error("seal hongguo sms credential", "errorClass", "binding_seal")
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return api.PlatformBinding{}, false
	}
	uid = strings.TrimSpace(uid)
	if uid == "" {
		uid = "hongguo-" + user.ID.String()
	}
	displayName := strings.TrimSpace(userName)
	if displayName == "" {
		displayName = "红果账号"
	}
	var avatarPtr *string
	if normalized := hongguo.NormalizeAvatarURL(avatar); normalized != "" {
		avatarPtr = &normalized
	}
	updated, err := s.queries.UpsertUserBinding(c.Request.Context(), db.UpsertUserBindingParams{
		UserID:      user.ID,
		Platform:    "hongguo",
		PlatformUid: uid,
		DisplayName: displayName,
		AvatarUrl:   avatarPtr,
		Credential:  sealed,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			abortError(c, http.StatusConflict, "binding_taken", "该第三方账号已绑定其他用户")
			return api.PlatformBinding{}, false
		}
		s.log.Error("upsert hongguo sms binding", "errorClass", "binding_upsert")
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return api.PlatformBinding{}, false
	}
	return toAPIPlatformBinding(updated, api.PlatformBindingStatusValid), true
}

// handleHongguoSmsSendCode requests a Hongguo mobile login verification code
// through the optional App bridge.
func (s *Server) handleHongguoSmsSendCode(c *gin.Context) {
	user, _ := currentUser(c)
	if !s.checkHongguoNotBound(c) {
		return
	}
	provider, ok := s.hongguoSMSProvider()
	if !ok {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧短信登录")
		return
	}
	var req struct {
		Mobile string `json:"mobile"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_input", "请求格式不正确")
		return
	}
	mobile := strings.TrimSpace(req.Mobile)
	if !hongguoSMSMobileRe.MatchString(mobile) {
		abortError(c, http.StatusBadRequest, "invalid_input", "手机号格式不正确")
		return
	}
	s.clearHongguoSMSMfaForUser(user.ID)
	res, err := provider.SendHongguoSMSCode(c.Request.Context(), mobile)
	if err != nil {
		s.writeHongguoSMSUpstreamError(c, err)
		return
	}
	message := ""
	errorCode := ""
	retryTime := 0
	hasTicket := false
	okResult := false
	if res != nil {
		message = strings.TrimSpace(res.Error)
		errorCode = res.ErrorCode
		retryTime = res.RetryTime
		hasTicket = res.HasTicket
		okResult = res.OK
	}
	s.log.Info("hongguo sms send", "ok", okResult, "errorCode", errorCode, "hasTicket", hasTicket, "retryTime", retryTime)
	c.JSON(http.StatusOK, gin.H{
		"ok":        okResult,
		"error":     message,
		"errorCode": errorCode,
		"retryTime": retryTime,
		"hasTicket": hasTicket,
	})
}

// handleHongguoSmsLogin completes a Hongguo mobile SMS login and stores the
// resulting session cookie/x-tt-token as the user's encrypted binding.
func (s *Server) handleHongguoSmsLogin(c *gin.Context) {
	user, _ := currentUser(c)
	if !s.checkHongguoNotBound(c) {
		return
	}
	provider, ok := s.hongguoSMSProvider()
	if !ok {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧短信登录")
		return
	}
	var req struct {
		Mobile string `json:"mobile"`
		Code   string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_input", "请求格式不正确")
		return
	}
	mobile := strings.TrimSpace(req.Mobile)
	code := strings.TrimSpace(req.Code)
	if !hongguoSMSMobileRe.MatchString(mobile) || !hongguoSMSCodeRe.MatchString(code) {
		abortError(c, http.StatusBadRequest, "invalid_input", "手机号或验证码格式不正确")
		return
	}
	s.clearHongguoSMSMfaForUser(user.ID)
	res, err := provider.HongguoSMSLogin(c.Request.Context(), mobile, code)
	if err != nil {
		s.log.Info("hongguo sms login", "ok", false, "status", "upstream_error", "errorCode", hongguoSMSUpstreamErrorClass(err), "mfaRequired", false)
		s.writeHongguoSMSUpstreamError(c, err)
		return
	}
	if res != nil && (res.MFARequired || res.Status == "mfaRequired") {
		challenge, ok := buildHongguoSMSMfaChallenge(
			res.ChallengeID,
			res.Mobile,
			mobile,
			res.Message,
			res.RequiresManualSMS,
			res.Directions,
		)
		if !ok {
			message := hongguoSMSMFAUnsupportedMsg
			s.log.Info("hongguo sms login", "ok", false, "status", "error", "errorCode", "mfa_unsupported", "mfaRequired", true)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
			return
		}
		s.storeHongguoSMSMfaChallenge(user, mobile, challenge)
		message := hongguoSMSMFATopMessage
		mfaRequired := true
		s.log.Info("hongguo sms login", "ok", false, "status", "mfa_required", "errorCode", "mfa_required", "mfaRequired", true)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:      bindingStatusMFARequired,
			MfaRequired: &mfaRequired,
			Message:     &message,
			Mfa:         &challenge,
		})
		return
	}
	if res != nil && res.Status == "error" {
		message := hongguoSMSMFAErrorMessageForCode(res.ErrorCode)
		if message == "" {
			message = hongguoSMSMFAGenericErrorMsg
		}
		s.log.Info("hongguo sms login", "ok", false, "status", "error", "errorCode", res.ErrorCode, "mfaRequired", false)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	s.log.Info("hongguo sms login", "ok", res != nil && res.OK, "errorCode", errorCodeOfSMSLogin(res), "mfaRequired", res != nil && res.MFARequired)
	if res != nil && res.OK {
		s.log.Info("hongguo sms login diagnostics", "tokenPresent", strings.TrimSpace(res.Token) != "", "tokenPath", res.TokenPath, "diagHeaders", res.DiagHeaders, "diagKeys", res.DiagKeys)
	}
	if res == nil {
		message := hongguoSMSMFAGenericErrorMsg
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	if !res.OK {
		message := redactHongguoSMSText(res.Error, 200)
		if message == "" {
			message = "登录失败，请检查验证码或稍后重试"
		}
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	cookieHeader := strings.TrimSpace(res.Cookie)
	authToken := strings.TrimSpace(res.Token)
	if cookieHeader == "" && authToken == "" {
		message := hongguoSMSMFAEmptySessionMsg
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	s.clearHongguoSMSMfaForUser(user.ID)
	binding, ok := s.saveHongguoSMSBinding(c, user, cookieHeader, authToken, res.UID, res.UserName, res.Avatar)
	if !ok {
		return
	}
	c.JSON(http.StatusOK, api.BindingQrStatusResponse{
		Status:  bindingStatusConfirmed,
		Binding: &binding,
	})
}

// handleHongguoSmsMFAVerify completes an MFA challenge using the original login
// SMS code and binds the account on success.
func (s *Server) handleHongguoSmsMFAVerify(c *gin.Context) {
	start := time.Now()
	logResult := func(status, errorCode string, pending bool) {
		s.log.Info("hongguo sms mfa verify",
			"status", status,
			"errorCode", errorCode,
			"mfaRequired", status == "confirmed" || status == "mfa_pending" || status == "mfa_required",
			"pending", pending,
			"durationMs", time.Since(start).Milliseconds(),
		)
	}
	user, ok := currentUser(c)
	if !ok {
		abortError(c, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return
	}
	if !s.checkHongguoNotBound(c) {
		return
	}
	provider, ok := s.hongguoSMSMFAProvider()
	if !ok {
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧短信登录")
		return
	}
	var req api.HongguoSmsMfaVerifyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		abortError(c, http.StatusBadRequest, "invalid_input", "手机号、验证码或挑战 ID 不正确")
		return
	}
	mobile := strings.TrimSpace(req.Mobile)
	code := strings.TrimSpace(req.Code)
	challengeID := req.ChallengeId
	if !hongguoSMSMobileRe.MatchString(mobile) || !hongguoSMSCodeRe.MatchString(code) || !hongguoSMSChallengeRe.MatchString(challengeID) {
		abortError(c, http.StatusBadRequest, "invalid_input", "手机号、验证码或挑战 ID 不正确")
		return
	}
	entry, lookup := s.lookupHongguoSMSMfaChallenge(user, challengeID, mobile)
	switch lookup {
	case hongguoSMSMFALookupMissing, hongguoSMSMFALookupForeign:
		message := hongguoSMSMFAExpiredMessage
		logResult("error", "mfa_expired", false)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	case hongguoSMSMFALookupAccountChanged:
		message := hongguoSMSMFAAccountChangedMsg
		logResult("error", "mfa_account_changed", false)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	_ = entry
	res, err := provider.HongguoSMSMFAVerify(c.Request.Context(), mobile, code, challengeID)
	if err != nil {
		logResult("error", hongguoSMSUpstreamErrorClass(err), false)
		s.writeHongguoSMSUpstreamError(c, err)
		return
	}
	if res == nil {
		s.removeHongguoSMSMfaChallengeForUser(user.ID, challengeID)
		message := hongguoSMSMFAGenericErrorMsg
		logResult("error", "", false)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	if res.ChallengeID != "" && res.ChallengeID != challengeID {
		logResult("error", "mfa_response_invalid", false)
		abortError(c, http.StatusBadGateway, "binding_upstream", "红果短剧登录服务暂时不可用，请稍后重试")
		return
	}
	if res.OK {
		if res.Pending || res.Status == "mfaPending" || res.Status == "error" {
			logResult("error", "mfa_response_invalid", false)
			abortError(c, http.StatusBadGateway, "binding_upstream", "红果短剧登录服务暂时不可用，请稍后重试")
			return
		}
		s.clearHongguoSMSMfaForUser(user.ID)
		cookie := strings.TrimSpace(res.Cookie)
		token := strings.TrimSpace(res.Token)
		if cookie == "" && token == "" {
			message := hongguoSMSMFAEmptySessionMsg
			logResult("error", "empty_session", false)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
			return
		}
		binding, ok := s.saveHongguoSMSBinding(c, user, cookie, token, res.UID, res.UserName, res.Avatar)
		if !ok {
			logResult("error", "binding_failed", false)
			return
		}
		logResult("confirmed", "", false)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:  bindingStatusConfirmed,
			Binding: &binding,
		})
		return
	}
	pending := res.Pending || res.Status == "mfaPending" || res.ErrorCode == "busy"
	if pending {
		providerMessage := redactHongguoSMSText(res.Message, 500)
		outerMessage := providerMessage
		if outerMessage == "" {
			if res.ErrorCode == "busy" {
				outerMessage = "上一次验证还在进行中，请稍候重试"
			} else {
				outerMessage = hongguoSMSMFAPendingDefault
			}
		}
		updated, ok := s.updateHongguoSMSMfaPending(user, challengeID, providerMessage, res.Directions)
		if !ok {
			message := hongguoSMSMFAExpiredMessage
			logResult("error", "mfa_expired", false)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
			return
		}
		pendingTrue := true
		pendingCode := res.ErrorCode
		if pendingCode == "" {
			pendingCode = "mfa_pending"
		}
		if res.ErrorCode == "busy" {
			pendingCode = "busy"
		}
		logResult("mfa_pending", pendingCode, true)
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:  bindingStatusMFAPending,
			Pending: &pendingTrue,
			Message: &outerMessage,
			Mfa:     &updated,
		})
		return
	}
	errorCode := strings.TrimSpace(res.ErrorCode)
	if errorCode == "" {
		errorCode = "mfa_failed"
	}
	if hongguoSMSMFATerminalCode(errorCode) {
		s.removeHongguoSMSMfaChallengeForUser(user.ID, challengeID)
	}
	message := hongguoSMSMFAVerifyErrorMessage(res)
	logResult("error", errorCode, false)
	c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
}

func errorCodeOfSMSCode(res *hongguo.BridgeSMSCodeResult) string {
	if res == nil {
		return ""
	}
	return res.ErrorCode
}

func retryTimeOfSMSCode(res *hongguo.BridgeSMSCodeResult) int {
	if res == nil {
		return 0
	}
	return res.RetryTime
}

func errorCodeOfSMSLogin(res *hongguo.BridgeSMSLoginResult) string {
	if res == nil {
		return ""
	}
	return res.ErrorCode
}
