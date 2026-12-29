package httpapi

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
	"sharethefun/server/internal/netease"
	"sharethefun/server/internal/qqmusic"
	"sharethefun/server/internal/room"
)

const pendingBindingTTL = 3 * time.Minute

const (
	bindingStatusWaiting     api.BindingQrStatusResponseStatus = "waiting"
	bindingStatusScanned     api.BindingQrStatusResponseStatus = "scanned"
	bindingStatusCaptcha     api.BindingQrStatusResponseStatus = "captcha"
	bindingStatusVerify      api.BindingQrStatusResponseStatus = "verify"
	bindingStatusExpired     api.BindingQrStatusResponseStatus = "expired"
	bindingStatusConfirmed   api.BindingQrStatusResponseStatus = "confirmed"
	bindingStatusError       api.BindingQrStatusResponseStatus = "error"
	bindingStatusMFARequired api.BindingQrStatusResponseStatus = "mfa_required"
	bindingStatusMFAPending  api.BindingQrStatusResponseStatus = "mfa_pending"
)

type pendingBinding struct {
	userID        uuid.UUID
	platform      string
	qrKey         string
	qrCookie      string
	qrChainID     string
	qqCookies     map[string]string
	secureCaptcha string
	verifyToken   string
	verifyURL     string
	expiresAt     time.Time
}

func joinCookieMap(cookies map[string]string) string {
	keys := make([]string, 0, len(cookies))
	for k, v := range cookies {
		if k != "" && v != "" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+cookies[k])
	}
	return strings.Join(parts, "; ")
}

func toAPIPlatformBinding(b db.UserBinding, status api.PlatformBindingStatus) api.PlatformBinding {
	return api.PlatformBinding{
		Platform:    api.PlatformBindingPlatform(b.Platform),
		DisplayName: b.DisplayName,
		AvatarUrl:   b.AvatarUrl,
		BoundAt:     b.UpdatedAt.UTC(),
		Status:      status,
	}
}

// checkBindingStatus asks the upstream platform whether a stored credential
// still authenticates. Network/upstream failures yield "unknown" so a
// transient outage is not reported as an expired login.
func (s *Server) checkBindingStatus(ctx context.Context, platform, credential string) api.PlatformBindingStatus {
	raw, err := s.bindingBox.Open(credential)
	if err != nil {
		s.log.Warn("decrypt binding credential", "platform", platform, "error", err)
		return api.PlatformBindingStatusExpired
	}
	cookie := string(raw)
	var ok bool
	switch platform {
	case "bilibili":
		ok, err = s.bilibili.CheckLogin(ctx, cookie)
	case "netease":
		ok, err = s.netease.CheckLogin(ctx, cookie)
	case "qq":
		ok, err = s.qqmusic.CheckLogin(ctx, cookie)
	case "hongguo":
		storedCookie, _ := hongguo.ParseCredential(cookie)
		ok = hongguo.ValidCredentialCookie(storedCookie)
	default:
		return api.PlatformBindingStatusUnknown
	}
	if err != nil {
		s.log.Warn("check binding status", "platform", platform, "error", err)
		return api.PlatformBindingStatusUnknown
	}
	if ok {
		return api.PlatformBindingStatusValid
	}
	return api.PlatformBindingStatusExpired
}

func validBindingPlatform(platform string) bool {
	return platform == "bilibili" || platform == "netease" || platform == "qq" || platform == "hongguo"
}

// bindingCookie returns the decrypted cookie header for a user's platform
// binding, or "" when the user has no binding for that platform.
func (s *Server) bindingCookie(ctx context.Context, userID uuid.UUID, platform string) string {
	binding, err := s.queries.GetUserBinding(ctx, db.GetUserBindingParams{UserID: userID, Platform: platform})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			s.log.Warn("load binding", "platform", platform, "error", err)
		}
		return ""
	}
	raw, err := s.bindingBox.Open(binding.Credential)
	if err != nil {
		s.log.Warn("decrypt binding credential", "platform", platform, "error", err)
		return ""
	}
	return string(raw)
}

// userBindingCookie returns the signed-in user's decrypted binding cookie for
// platform, or "" when unavailable (including in unit tests without a store).
func (s *Server) userBindingCookie(c *gin.Context, platform string) string {
	if s == nil || s.queries == nil {
		return ""
	}
	user, ok := currentUser(c)
	if !ok {
		return ""
	}
	return s.bindingCookie(c.Request.Context(), user.ID, platform)
}

// roomSharedBinding returns the room owner's binding cookie for platform when
// the requesting user is a member of the room identified by roomCode. This
// lets room members share the owner's bound account privileges (for example
// NetEase VIP playback) without binding accounts of their own.
func (s *Server) roomSharedBinding(ctx context.Context, roomCode, platform string, userID uuid.UUID) string {
	if s == nil || s.queries == nil {
		return ""
	}
	code := room.NormalizeCode(roomCode)
	if code == "" || !room.ValidateCode(code) {
		return ""
	}
	r, err := s.queries.GetRoomByCode(ctx, code)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			s.log.Warn("room shared binding lookup", "error", err)
		}
		return ""
	}
	if _, isMember, err := s.membership(ctx, r.ID, userID); err != nil || !isMember {
		return ""
	}
	if r.OwnerID == userID {
		return ""
	}
	return s.bindingCookie(ctx, r.OwnerID, platform)
}

func (s *Server) handleListBindings(c *gin.Context) {
	user, _ := currentUser(c)
	rows, err := s.queries.ListUserBindings(c.Request.Context(), user.ID)
	if err != nil {
		s.log.Error("list bindings", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
	defer cancel()
	statuses := make([]api.PlatformBindingStatus, len(rows))
	resolved := make([]db.UserBinding, len(rows))
	var wg sync.WaitGroup
	for i, row := range rows {
		wg.Add(1)
		go func(i int, row db.UserBinding) {
			defer wg.Done()
			resolved[i] = row
			statuses[i] = s.checkBindingStatus(ctx, row.Platform, row.Credential)
			if row.Platform == "hongguo" && hongguoAvatarMissing(&row) {
				resolved[i] = s.backfillHongguoBinding(ctx, row)
			}
		}(i, row)
	}
	wg.Wait()
	items := make([]api.PlatformBinding, 0, len(rows))
	for i := range rows {
		items = append(items, toAPIPlatformBinding(resolved[i], statuses[i]))
	}
	c.JSON(http.StatusOK, api.PlatformBindingListResponse{Items: items})
}

func (s *Server) handleStartBindingQR(c *gin.Context) {
	user, _ := currentUser(c)
	platform := strings.ToLower(strings.TrimSpace(c.Param("platform")))
	if !validBindingPlatform(platform) {
		abortError(c, http.StatusBadRequest, "invalid_platform", "不支持的第三方平台")
		return
	}
	if platform == "hongguo" {
		abortError(c, http.StatusBadRequest, "invalid_platform", "红果短剧请使用手机验证码登录")
		return
	}
	ctx := c.Request.Context()
	if _, err := s.queries.GetUserBinding(ctx, db.GetUserBindingParams{UserID: user.ID, Platform: platform}); err == nil {
		abortError(c, http.StatusConflict, "already_bound", "该平台已绑定，请先解除绑定")
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		s.log.Error("check binding", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}

	var qrKey, qrURL, qrCookie, qrChainID string
	var qqCookies map[string]string
	expiresIn := int(pendingBindingTTL.Seconds())
	switch platform {
	case "bilibili":
		session, err := s.bilibili.QRGenerate(ctx)
		if err != nil {
			s.log.Warn("bilibili qr generate", "error", err)
			abortError(c, http.StatusBadGateway, "binding_upstream", "获取 B 站登录二维码失败，请稍后重试")
			return
		}
		qrKey, qrURL = session.Key, session.URL
	case "netease":
		session, err := s.netease.QRGenerate(ctx)
		if err != nil {
			s.log.Warn("netease qr generate", "error", err)
			abortError(c, http.StatusBadGateway, "binding_upstream", "获取网易云登录二维码失败，请稍后重试")
			return
		}
		qrKey, qrURL, qrCookie, qrChainID = session.Key, session.URL, session.Cookie, session.ChainID
	case "qq":
		session, err := s.qqmusic.QRGenerate(ctx)
		if err != nil {
			s.log.Warn("qq music qr generate", "error", err)
			abortError(c, http.StatusBadGateway, "binding_upstream", "获取 QQ 音乐登录二维码失败，请稍后重试")
			return
		}
		qrKey, qrURL, qrCookie, qrChainID = session.Token, session.URL, session.Context, session.UUID
		qqCookies = session.Cookies
	}

	sessionID := uuid.NewString()
	now := time.Now()
	s.bindingMu.Lock()
	for id, pending := range s.bindingSessions {
		if now.After(pending.expiresAt) {
			delete(s.bindingSessions, id)
		}
	}
	s.bindingSessions[sessionID] = &pendingBinding{
		userID:    user.ID,
		platform:  platform,
		qrKey:     qrKey,
		qrCookie:  qrCookie,
		qrChainID: qrChainID,
		qqCookies: qqCookies,
		expiresAt: now.Add(time.Duration(expiresIn) * time.Second),
	}
	s.bindingMu.Unlock()

	c.JSON(http.StatusOK, api.BindingQrStartResponse{
		SessionId: sessionID,
		QrUrl:     qrURL,
		ExpiresIn: expiresIn,
	})
}

func (s *Server) handlePollBindingQR(c *gin.Context) {
	user, _ := currentUser(c)
	platform := strings.ToLower(strings.TrimSpace(c.Param("platform")))
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	if !validBindingPlatform(platform) || sessionID == "" {
		abortError(c, http.StatusBadRequest, "invalid_request", "参数不正确")
		return
	}
	if platform == "hongguo" {
		abortError(c, http.StatusBadRequest, "invalid_platform", "红果短剧请使用手机验证码登录")
		return
	}
	now := time.Now()
	s.bindingMu.Lock()
	pending, ok := s.bindingSessions[sessionID]
	if ok && (pending.userID != user.ID || pending.platform != platform) {
		s.bindingMu.Unlock()
		abortError(c, http.StatusNotFound, "session_not_found", "扫码会话不存在或已失效")
		return
	}
	if ok && now.After(pending.expiresAt) {
		delete(s.bindingSessions, sessionID)
		s.bindingMu.Unlock()
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusExpired})
		return
	}
	var qrKey, qrCookie, qrChainID, secureCaptcha string
	if ok {
		qrKey = pending.qrKey
		qrCookie = pending.qrCookie
		qrChainID = pending.qrChainID
		secureCaptcha = pending.secureCaptcha
	}
	s.bindingMu.Unlock()
	if !ok {
		abortError(c, http.StatusNotFound, "session_not_found", "扫码会话不存在或已失效")
		return
	}

	ctx := c.Request.Context()
	var status string
	var cookies map[string]string
	var uid, name, avatar string
	var verifyURL, captchaID string
	switch platform {
	case "bilibili":
		res, err := s.bilibili.QRPoll(ctx, qrKey)
		if err != nil {
			s.log.Warn("bilibili qr poll", "error", err)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{
				Status:  bindingStatusError,
				Message: ptrString("查询扫码状态失败，请稍后重试"),
			})
			return
		}
		status = res.Status
		cookies, uid, name, avatar = res.Cookies, res.UID, res.Name, res.Avatar
	case "netease":
		res, err := s.netease.QRPollWithCaptcha(ctx, qrKey, qrCookie, qrChainID, secureCaptcha)
		if secureCaptcha != "" {
			s.bindingMu.Lock()
			if pending, ok := s.bindingSessions[sessionID]; ok {
				pending.secureCaptcha = ""
			}
			s.bindingMu.Unlock()
		}
		if err != nil {
			s.log.Warn("netease qr poll", "error", err)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{
				Status:  bindingStatusError,
				Message: ptrString("查询扫码状态失败，请稍后重试"),
			})
			return
		}
		status = res.Status
		cookies, uid, name, avatar = res.Cookies, res.UID, res.Name, res.Avatar
		switch status {
		case "captcha":
			if res.Verify != nil {
				captchaID = res.Verify.CaptchaID
				verifyURL = res.Verify.RedirectURL
			}
			s.log.Info("netease qr needs captcha", "captchaId", captchaID, "redirectUrl", verifyURL, "message", res.Message)
		case "verify":
			if res.Verify != nil {
				if res.Verify.VerifyID == "" && res.Verify.RedirectURL != "" {
					verifyURL = res.Verify.RedirectURL
					s.log.Info("netease qr needs app verification", "redirectUrl", verifyURL, "message", res.Message)
				} else {
					verifyURL = s.bindingVerifyURL(ctx, sessionID, res.Verify, qrCookie)
					if verifyURL != "" {
						s.log.Info("netease qr needs verification", "message", res.Message)
					}
				}
			}
			if verifyURL == "" {
				s.log.Warn("netease qr verify unavailable", "message", res.Message, "raw", truncateForLog(res.Raw, 800))
				status = "error"
			}
		case "scanned":
			s.log.Info("netease qr scanned")
		case "error":
			s.log.Warn("netease qr poll unexpected", "code", res.Code, "message", res.Message, "raw", truncateForLog(res.Raw, 800))
		}
	case "qq":
		session := &qqmusic.QRSession{Token: qrKey, Context: qrCookie, UUID: qrChainID}
		s.bindingMu.Lock()
		if pending, ok := s.bindingSessions[sessionID]; ok && pending.qqCookies != nil {
			session.Cookies = pending.qqCookies
		}
		s.bindingMu.Unlock()
		res, err := s.qqmusic.QRPoll(ctx, session)
		s.bindingMu.Lock()
		if pending, ok := s.bindingSessions[sessionID]; ok {
			pending.qrCookie = session.Context
			pending.qqCookies = session.Cookies
		}
		s.bindingMu.Unlock()
		if err != nil {
			s.log.Warn("qq music qr poll", "error", err)
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{
				Status:  bindingStatusError,
				Message: ptrString("查询扫码状态失败，请稍后重试"),
			})
			return
		}
		if res.Status == "error" {
			s.log.Warn("qq music qr login failed", "message", res.Message)
			message := res.Message
			if message == "" {
				message = "扫码登录失败，请刷新二维码重试"
			}
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{
				Status:  bindingStatusError,
				Message: ptrString(message),
			})
			return
		}
		status = res.Status
		cookies, uid, name, avatar = res.Cookies, res.UID, res.Name, res.Avatar
	}

	switch status {
	case "waiting":
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusWaiting})
		return
	case "scanned":
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusScanned})
		return
	case "captcha":
		resp := api.BindingQrStatusResponse{
			Status:    bindingStatusCaptcha,
			CaptchaId: ptrString(captchaID),
		}
		if verifyURL != "" {
			resp.VerifyUrl = ptrString(verifyURL)
		}
		c.JSON(http.StatusOK, resp)
		return
	case "verify":
		if verifyURL == "" {
			c.JSON(http.StatusOK, api.BindingQrStatusResponse{
				Status:  bindingStatusError,
				Message: ptrString("扫码登录失败，请刷新二维码重试"),
			})
			return
		}
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:    bindingStatusVerify,
			VerifyUrl: ptrString(verifyURL),
		})
		return
	case "expired":
		s.bindingMu.Lock()
		delete(s.bindingSessions, sessionID)
		s.bindingMu.Unlock()
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{Status: bindingStatusExpired})
		return
	case "confirmed":
		// handled below
	default:
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:  bindingStatusError,
			Message: ptrString("扫码登录失败，请刷新二维码重试"),
		})
		return
	}

	cookieHeader := joinCookieMap(cookies)
	if cookieHeader == "" {
		c.JSON(http.StatusOK, api.BindingQrStatusResponse{
			Status:  bindingStatusError,
			Message: ptrString("未获取到登录凭据，请重试"),
		})
		return
	}
	storedCredential := cookieHeader
	sealed, err := s.bindingBox.Seal([]byte(storedCredential))
	if err != nil {
		s.log.Error("seal binding credential", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	var avatarPtr *string
	if strings.TrimSpace(avatar) != "" {
		a := strings.TrimSpace(avatar)
		avatarPtr = &a
	}
	if strings.TrimSpace(uid) == "" {
		uid = platform + "-" + user.ID.String()
	}
	updated, err := s.queries.UpsertUserBinding(ctx, db.UpsertUserBindingParams{
		UserID:      user.ID,
		Platform:    platform,
		PlatformUid: uid,
		DisplayName: strings.TrimSpace(name),
		AvatarUrl:   avatarPtr,
		Credential:  sealed,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			s.bindingMu.Lock()
			delete(s.bindingSessions, sessionID)
			s.bindingMu.Unlock()
			abortError(c, http.StatusConflict, "binding_taken", "该第三方账号已绑定其他用户")
			return
		}
		s.log.Error("upsert binding", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	s.bindingMu.Lock()
	delete(s.bindingSessions, sessionID)
	s.bindingMu.Unlock()
	binding := toAPIPlatformBinding(updated, api.PlatformBindingStatusValid)
	c.JSON(http.StatusOK, api.BindingQrStatusResponse{
		Status:  bindingStatusConfirmed,
		Binding: &binding,
	})
}

func (s *Server) handleSubmitBindingCaptcha(c *gin.Context) {
	user, _ := currentUser(c)
	platform := strings.ToLower(strings.TrimSpace(c.Param("platform")))
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	if platform != "netease" || sessionID == "" {
		abortError(c, http.StatusBadRequest, "invalid_request", "参数不正确")
		return
	}
	var req api.BindingQrCaptchaRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Captcha) == "" {
		abortError(c, http.StatusBadRequest, "invalid_request", "参数不正确")
		return
	}
	now := time.Now()
	s.bindingMu.Lock()
	pending, ok := s.bindingSessions[sessionID]
	if ok && (pending.userID != user.ID || pending.platform != platform) {
		ok = false
	}
	if ok && now.After(pending.expiresAt) {
		delete(s.bindingSessions, sessionID)
		ok = false
	}
	if ok {
		pending.secureCaptcha = strings.TrimSpace(req.Captcha)
	}
	s.bindingMu.Unlock()
	if !ok {
		abortError(c, http.StatusNotFound, "session_not_found", "扫码会话不存在或已失效")
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleDeleteBinding(c *gin.Context) {
	user, _ := currentUser(c)
	platform := strings.ToLower(strings.TrimSpace(c.Param("platform")))
	if !validBindingPlatform(platform) {
		abortError(c, http.StatusBadRequest, "invalid_platform", "不支持的第三方平台")
		return
	}
	deleted, err := s.queries.DeleteUserBinding(c.Request.Context(), db.DeleteUserBindingParams{
		UserID:   user.ID,
		Platform: platform,
	})
	if err != nil {
		s.log.Error("delete binding", "error", err)
		abortError(c, http.StatusInternalServerError, "internal_error", "服务暂时不可用，请稍后再试")
		return
	}
	if deleted == 0 {
		abortError(c, http.StatusNotFound, "not_bound", "尚未绑定该平台")
		return
	}
	c.Status(http.StatusNoContent)
}

func ptrString(v string) *string { return &v }

// bindingVerifyURL returns the cached behavior-verification QR for a pending
// session, generating it on first sight. Caching by challenge token keeps the
// displayed verification QR stable across polls while the user scans it.
func (s *Server) bindingVerifyURL(ctx context.Context, sessionID string, params *netease.QRVerifyParams, cookie string) string {
	s.bindingMu.Lock()
	if pending, ok := s.bindingSessions[sessionID]; ok && pending.verifyToken == params.Token && pending.verifyURL != "" {
		url := pending.verifyURL
		s.bindingMu.Unlock()
		return url
	}
	s.bindingMu.Unlock()

	url, err := s.netease.QRVerifyURL(ctx, params, cookie)
	if err != nil {
		s.log.Warn("netease qr verify qr", "error", err)
		return ""
	}
	s.bindingMu.Lock()
	if pending, ok := s.bindingSessions[sessionID]; ok {
		pending.verifyToken = params.Token
		pending.verifyURL = url
	}
	s.bindingMu.Unlock()
	return url
}

func truncateForLog(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "…"
}
