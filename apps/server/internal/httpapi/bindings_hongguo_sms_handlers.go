package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

var (
	hongguoSMSMobileRe = regexp.MustCompile(`^1[3-9][0-9]{9}$`)
	hongguoSMSCodeRe   = regexp.MustCompile(`^[0-9]{4,8}$`)
)

func (s *Server) hongguoSMSProvider() (hongguo.SMSProvider, bool) {
	if s == nil || s.hongguo == nil {
		return nil, false
	}
	provider, ok := s.hongguo.(hongguo.SMSProvider)
	return provider, ok
}

func (s *Server) writeHongguoSMSUpstreamError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, hongguo.ErrDisabled):
		abortError(c, http.StatusServiceUnavailable, "hongguo_disabled", "本服务未启用红果短剧")
	case errors.Is(err, hongguo.ErrInvalidInput):
		abortError(c, http.StatusBadRequest, "invalid_input", hongguo.UserMessage(err, "手机号或验证码格式不正确"))
	default:
		s.log.Warn("hongguo sms upstream error", "error", err)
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
		s.log.Error("check hongguo binding", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return false
	}
	return true
}

// handleHongguoSmsSendCode requests a Hongguo mobile login verification code
// through the optional App bridge.
func (s *Server) handleHongguoSmsSendCode(c *gin.Context) {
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
	res, err := provider.SendHongguoSMSCode(c.Request.Context(), mobile)
	if err != nil {
		s.writeHongguoSMSUpstreamError(c, err)
		return
	}
	message := ""
	if res != nil {
		message = strings.TrimSpace(res.Error)
	}
	s.log.Info("hongguo sms send", "ok", res != nil && res.OK, "errorCode", errorCodeOfSMSCode(res), "hasTicket", res != nil && res.HasTicket, "retryTime", retryTimeOfSMSCode(res))
	c.JSON(http.StatusOK, gin.H{
		"ok":        res != nil && res.OK,
		"error":     message,
		"errorCode": res.ErrorCode,
		"retryTime": res.RetryTime,
		"hasTicket": res.HasTicket,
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
	res, err := provider.HongguoSMSLogin(c.Request.Context(), mobile, code)
	if err != nil {
		s.log.Warn("hongguo sms login upstream error", "error", err)
		s.writeHongguoSMSUpstreamError(c, err)
		return
	}
	s.log.Info("hongguo sms login", "ok", res != nil && res.OK, "errorCode", errorCodeOfSMSLogin(res), "mfaRequired", res != nil && res.MFARequired)
	if res != nil && res.OK {
		s.log.Info("hongguo sms login diagnostics", "tokenPresent", strings.TrimSpace(res.Token) != "", "tokenPath", res.TokenPath, "diagHeaders", res.DiagHeaders, "diagKeys", res.DiagKeys)
	}
	if res == nil {
		message := "登录失败，请稍后重试"
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	if !res.OK {
		message := strings.TrimSpace(res.Error)
		if message == "" {
			message = "登录失败，请检查验证码或稍后重试"
		}
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	cookieHeader := strings.TrimSpace(res.Cookie)
	authToken := strings.TrimSpace(res.Token)
	if cookieHeader == "" && authToken == "" {
		message := "登录未返回有效会话，请重试"
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusError, Message: &message})
		return
	}
	storedCredential := hongguo.EncodeCredential(cookieHeader, authToken)
	sealed, err := s.bindingBox.Seal([]byte(storedCredential))
	if err != nil {
		s.log.Error("seal hongguo sms credential", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	uid := strings.TrimSpace(res.UID)
	if uid == "" {
		uid = "hongguo-" + user.ID.String()
	}
	displayName := strings.TrimSpace(res.UserName)
	if displayName == "" {
		displayName = "红果账号"
	}
	updated, err := s.queries.UpsertUserBinding(c.Request.Context(), db.UpsertUserBindingParams{
		UserID:      user.ID,
		Platform:    "hongguo",
		PlatformUid: uid,
		DisplayName: displayName,
		Credential:  sealed,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			abortError(c, http.StatusConflict, "binding_taken", "该第三方账号已绑定其他用户")
			return
		}
		s.log.Error("upsert hongguo sms binding", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	binding := toAPIPlatformBinding(updated, api.PlatformBindingStatusValid)
	c.JSON(http.StatusOK, api.BindingQrStatusResponse{
		Status:  bindingStatusConfirmed,
		Binding: &binding,
	})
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
