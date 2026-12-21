package qqmusic

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	qqConnectAppID    = 100497308
	qqConnectRedirect = "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F"
	qqConnectScope    = "get_user_info,get_app_friends"
	qqConnectState    = "state"
	qqConnectReferer  = "https://graph.qq.com/connect/?appid=100497308&redirect_uri=https%253A%252F%252Fy.qq.com%252Fportal%252Fwx_redirect.html%253Flogin_type%253D1%2526surl%253Dhttps%25253A%25252F%25252Fy.qq.com%25252F&scope=get_user_info%2Cget_app_friends&response_type=code&state=state&color_theme=light&redirect_type=parent"
)

var authCodeRe = regexp.MustCompile(`[?&]code=([^&#\s]+)`)

// QRSession is a pending QQ Music QR login session.
type QRSession struct {
	Token   string
	URL     string
	Context string
	UUID    string
}

// QRPollResult is the result of polling a QQ Music QR login. On confirmed it
// carries the decrypted QQ Music cookies and account profile.
type QRPollResult struct {
	Status  string // waiting | scanned | expired | confirmed | error
	Cookies map[string]string
	UID     string
	Name    string
	Avatar  string
	Message string
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func stableGUID(seed string) string {
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:])[:32]
}

// getGTK computes the QQ Music g_tk value from a session key.
func getGTK(skey string) int {
	hash := 5381
	for i := 0; i < len(skey); i++ {
		hash += (hash << 5) + int(skey[i])
	}
	return hash & 0x7fffffff
}

// parseCookieMap parses a stored Cookie header into a name->value map.
func parseCookieMap(header string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(header, ";") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) == 2 && strings.TrimSpace(kv[0]) != "" {
			out[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
		}
	}
	return out
}

func cookieMapString(cookies map[string]string) string {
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

func responseCookiesToMap(cookies []*http.Cookie) map[string]string {
	out := map[string]string{}
	for _, ck := range cookies {
		if ck.Name != "" && ck.Value != "" {
			out[ck.Name] = ck.Value
		}
	}
	return out
}

func cookieUin(cookies map[string]string) string {
	for _, key := range []string{"uin", "qqmusic_uin", "musicid", "wxuin"} {
		if v := strings.TrimSpace(cookies[key]); v != "" {
			return strings.TrimPrefix(v, "o")
		}
	}
	return ""
}

func cookieMusicKey(cookies map[string]string) string {
	for _, key := range []string{"qm_keyst", "qqmusic_key", "musickey"} {
		if v := strings.TrimSpace(cookies[key]); v != "" {
			return v
		}
	}
	return ""
}

func digitsOnly(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (c *Client) postJSON(ctx context.Context, rawURL string, payload any, headers map[string]string) ([]byte, []*http.Cookie, int, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rawURL, bytes.NewReader(raw))
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, nil, res.StatusCode, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return body, res.Cookies(), res.StatusCode, fmt.Errorf("%w: http %d", ErrUpstream, res.StatusCode)
	}
	return body, res.Cookies(), res.StatusCode, nil
}

func (c *Client) qqConnectHeaders(uuid string) map[string]string {
	return map[string]string{
		"Origin":           "https://graph.qq.com",
		"Referer":          qqConnectReferer,
		"x-connect-uuid":   uuid,
		"x-connect-locale": "2052",
	}
}

// QRGenerate creates a QQ Connect QR login session for QQ Music.
func (c *Client) QRGenerate(ctx context.Context) (*QRSession, error) {
	uuid := randomHex(16)
	payload := map[string]any{
		"appid":         qqConnectAppID,
		"redirect_uri":  qqConnectRedirect,
		"scope":         qqConnectScope,
		"response_type": "code",
		"state":         qqConnectState,
	}
	body, _, _, err := c.postJSON(ctx, c.graphBase+"/connect/api/v1/qrcode/create", payload, c.qqConnectHeaders(uuid))
	if err != nil {
		return nil, err
	}
	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			QrURL   string `json:"qrUrl"`
			QrToken string `json:"qrToken"`
		} `json:"data"`
		Context string `json:"__context__"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Code != 0 || resp.Data.QrToken == "" || resp.Data.QrURL == "" {
		return nil, fmt.Errorf("%w: 获取 QQ 音乐登录二维码失败（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	return &QRSession{
		Token:   resp.Data.QrToken,
		URL:     resp.Data.QrURL,
		Context: resp.Context,
		UUID:    uuid,
	}, nil
}

// QRPoll polls a pending QQ Connect QR login session. It updates
// session.Context with the latest context returned by the upstream.
func (c *Client) QRPoll(ctx context.Context, session *QRSession) (*QRPollResult, error) {
	if session == nil || session.Token == "" {
		return nil, fmt.Errorf("%w: 扫码会话不存在", ErrInvalidInput)
	}
	payload := map[string]any{
		"qr_token":    session.Token,
		"__context__": session.Context,
	}
	body, _, _, err := c.postJSON(ctx, c.graphBase+"/connect/api/v1/qrcode/poll", payload, c.qqConnectHeaders(session.UUID))
	if err != nil {
		return nil, err
	}
	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			Status      string `json:"status"`
			RedirectURI string `json:"redirectUri"`
		} `json:"data"`
		Context string `json:"__context__"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if resp.Context != "" {
		session.Context = resp.Context
	}
	if resp.Code != 0 {
		return &QRPollResult{Status: "error", Message: strings.TrimSpace(resp.Message)}, nil
	}
	switch resp.Data.Status {
	case "QR_WAITING":
		return &QRPollResult{Status: "waiting"}, nil
	case "QR_SCANNED":
		return &QRPollResult{Status: "scanned"}, nil
	case "QR_EXPIRED", "QR_CANCELED":
		return &QRPollResult{Status: "expired"}, nil
	case "QR_CONFIRMED":
		return c.completeQQLogin(ctx, resp.Data.RedirectURI, session.UUID)
	default:
		return &QRPollResult{Status: "error", Message: "未知的扫码状态"}, nil
	}
}

func extractOAuthCode(redirectURI string) string {
	if m := authCodeRe.FindStringSubmatch(redirectURI); len(m) > 1 {
		if decoded, err := url.QueryUnescape(m[1]); err == nil {
			return decoded
		}
		return m[1]
	}
	if u, err := url.Parse(redirectURI); err == nil {
		return u.Query().Get("code")
	}
	return ""
}

func (c *Client) completeQQLogin(ctx context.Context, redirectURI, uuid string) (*QRPollResult, error) {
	code := extractOAuthCode(redirectURI)
	if code == "" {
		return &QRPollResult{Status: "error", Message: "未获取到 QQ 授权码"}, nil
	}
	comm := map[string]any{
		"ct":                24,
		"cv":                4747474,
		"platform":          "yqq.json",
		"chid":              "0",
		"uin":               "0",
		"g_tk":              5381,
		"g_tk_new_20200303": 5381,
		"format":            "json",
		"inCharset":         "utf-8",
		"outCharset":        "utf-8",
		"notice":            0,
		"need_new_code":     1,
	}
	payload := map[string]any{
		"comm": comm,
		"req_0": map[string]any{
			"module": "QQConnectLogin.LoginServer",
			"method": "QQLogin",
			"param":  map[string]any{"code": code},
		},
	}
	body, resCookies, _, err := c.postJSON(ctx, c.musicuBase+"/cgi-bin/musicu.fcg", payload, map[string]string{
		"Content-Type": "application/json;charset=utf-8",
		"Origin":       "https://y.qq.com",
		"Referer":      "https://y.qq.com/",
	})
	if err != nil {
		return nil, err
	}
	cookies := responseCookiesToMap(resCookies)
	var resp struct {
		Req0 struct {
			Code int            `json:"code"`
			Data map[string]any `json:"data"`
		} `json:"req_0"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	data := resp.Req0.Data
	mergeLoginCookies(cookies, data)
	if cookieMusicKey(cookies) == "" {
		code := resp.Req0.Code
		if code == 0 {
			code = intFromAny(data["code"])
		}
		return &QRPollResult{Status: "error", Message: fmt.Sprintf("QQ 音乐登录失败（%d）", code)}, nil
	}
	uid := cookieUin(cookies)
	if uid == "" {
		uid = digitsOnly(stringValue(data["musicid"]))
	}
	if uid == "" {
		uid = digitsOnly(stringValue(data["uin"]))
	}
	if uid == "" {
		uid = "qq-" + shortHash(cookieMapString(cookies))
	}
	guid := uuid
	if guid == "" {
		guid = stableGUID(uid)
	}
	cookies["guid"] = guid
	name, avatar := c.fetchLoginProfile(ctx, cookieMapString(cookies), cookies, uid)
	if name == "" {
		name = "QQ用户_" + uid[max(0, len(uid)-4):]
	}
	if avatar == "" && uid != "" && !strings.HasPrefix(uid, "qq-") {
		avatar = "https://q2.qlogo.cn/headimg_dl?dst_uin=" + url.QueryEscape(uid) + "&spec=100"
	}
	return &QRPollResult{
		Status:  "confirmed",
		Cookies: cookies,
		UID:     uid,
		Name:    name,
		Avatar:  avatar,
	}, nil
}

// mergeLoginCookies merges credentials returned in a CGI login payload into
// the cookie map, matching the browser's cookie fields.
func mergeLoginCookies(cookies map[string]string, data map[string]any) {
	if len(data) == 0 {
		return
	}
	read := func(keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(stringValue(data[k])); v != "" {
				return v
			}
		}
		return ""
	}
	if key := read("musickey"); key != "" {
		cookies["qm_keyst"] = key
		cookies["qqmusic_key"] = key
		cookies["musickey"] = key
	}
	if uin := read("str_musicid", "musicid", "uin"); uin != "" {
		cookies["uin"] = uin
		cookies["qqmusic_uin"] = uin
		cookies["musicid"] = uin
	}
	if euin := read("encryptUin", "euin"); euin != "" {
		cookies["euin"] = euin
		cookies["encryptUin"] = euin
	}
	if token := read("refresh_token"); token != "" {
		cookies["refresh_token"] = token
	}
	if key := read("refresh_key"); key != "" {
		cookies["refresh_key"] = key
	}
}

func stringValue(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		if x == float64(int64(x)) {
			return fmt.Sprintf("%d", int64(x))
		}
		return fmt.Sprintf("%v", x)
	case json.Number:
		return x.String()
	case bool:
		if x {
			return "1"
		}
		return "0"
	default:
		if v == nil {
			return ""
		}
		return fmt.Sprintf("%v", v)
	}
}

func intFromAny(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case json.Number:
		n, _ := x.Int64()
		return int(n)
	case string:
		var n int
		_, _ = fmt.Sscanf(x, "%d", &n)
		return n
	default:
		return 0
	}
}

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func mapValue(v any, key string) any {
	if m, ok := v.(map[string]any); ok {
		return m[key]
	}
	return nil
}

func (c *Client) cgiAndroid(ctx context.Context, cookie string, module, method string, param map[string]any) (map[string]any, []*http.Cookie, error) {
	cookies := parseCookieMap(cookie)
	uinDigits := digitsOnly(cookieUin(cookies))
	if uinDigits == "" {
		uinDigits = "0"
	}
	guid := cookies["guid"]
	if guid == "" {
		guid = stableGUID(uinDigits)
	}
	musicKey := cookieMusicKey(cookies)
	comm := map[string]any{
		"ct":       11,
		"cv":       20090008,
		"v":        20090008,
		"chid":     "10003505",
		"qq":       uinDigits,
		"authst":   musicKey,
		"tmeAppID": "qqmusic",
		"guid":     guid,
	}
	payload := map[string]any{
		"comm":  comm,
		"req_0": map[string]any{"module": module, "method": method, "param": param},
	}
	headers := map[string]string{
		"Content-Type": "application/json;charset=utf-8",
		"Origin":       "https://y.qq.com",
		"Referer":      "https://y.qq.com/",
		"User-Agent":   "QQMusic 20090008(android 14)",
	}
	if cookie != "" {
		headers["Cookie"] = cookie
	}
	body, resCookies, _, err := c.postJSON(ctx, c.musicuBase+"/cgi-bin/musicu.fcg", payload, headers)
	if err != nil {
		return nil, nil, err
	}
	var resp struct {
		Req0 struct {
			Code int            `json:"code"`
			Data map[string]any `json:"data"`
		} `json:"req_0"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	data := resp.Req0.Data
	if data == nil {
		data = map[string]any{}
	}
	if _, ok := data["code"]; !ok {
		data["code"] = resp.Req0.Code
	}
	return data, resCookies, nil
}

// CheckLogin reports whether the cookie header still belongs to a logged-in
// QQ Music account.
func (c *Client) CheckLogin(ctx context.Context, cookie string) (bool, error) {
	cookie = strings.TrimSpace(cookie)
	if cookie == "" {
		return false, nil
	}
	data, _, err := c.cgiAndroid(ctx, cookie, "music.UserInfo.userInfoServer", "GetLoginUserInfo", map[string]any{})
	if err != nil {
		return false, err
	}
	if code := intFromAny(data["code"]); code != 0 {
		return false, nil
	}
	if info, ok := data["info"].(map[string]any); ok {
		if strings.TrimSpace(stringValue(info["nick"])) != "" || strings.TrimSpace(stringValue(info["logo"])) != "" {
			return true, nil
		}
	}
	for _, key := range []string{"user", "userInfo"} {
		if u, ok := data[key].(map[string]any); ok {
			if strings.TrimSpace(stringValue(u["uin"])) != "" || strings.TrimSpace(stringValue(u["encryptUin"])) != "" ||
				strings.TrimSpace(stringValue(u["nick"])) != "" {
				return true, nil
			}
		}
	}
	if strings.TrimSpace(stringValue(data["uin"])) != "" || strings.TrimSpace(stringValue(data["encryptUin"])) != "" {
		return true, nil
	}
	return false, nil
}

func (c *Client) fetchLoginProfile(ctx context.Context, cookieHeader string, cookies map[string]string, uid string) (string, string) {
	data, _, err := c.cgiAndroid(ctx, cookieHeader, "music.UserInfo.userInfoServer", "GetLoginUserInfo", map[string]any{})
	if err != nil {
		return "", ""
	}
	var name, avatar string
	if info, ok := data["info"].(map[string]any); ok {
		name = strings.TrimSpace(stringValue(info["nick"]))
		avatar = strings.TrimSpace(stringValue(info["logo"]))
	}
	for _, key := range []string{"user", "userInfo"} {
		if u, ok := data[key].(map[string]any); ok {
			if name == "" {
				name = strings.TrimSpace(stringValue(u["nick"]))
			}
			if name == "" {
				name = strings.TrimSpace(stringValue(u["nickname"]))
			}
			if avatar == "" {
				avatar = strings.TrimSpace(stringValue(u["headurl"]))
			}
			if avatar == "" {
				avatar = strings.TrimSpace(stringValue(u["avatar"]))
			}
		}
	}
	avatar = strings.Replace(avatar, "http://", "https://", 1)
	return name, avatar
}

// ErrNoAccount is returned internally when a confirmed login has no account id.
var ErrNoAccount = errors.New("qq music login has no account")

var _ = sort.Strings
