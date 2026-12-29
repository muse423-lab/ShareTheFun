package hongguo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode"
)

const hongguoAvatarMaxBytes = 2000

// NormalizeAvatarURL validates a Hongguo avatar URL. Only bounded http(s) URLs
// without whitespace/control characters are accepted; http:// is upgraded to
// https:// to avoid mixed content. Invalid values are dropped.
func NormalizeAvatarURL(raw string) string {
	if raw == "" || len(raw) > hongguoAvatarMaxBytes {
		return ""
	}
	for _, r := range raw {
		if r <= 0x20 || r == 0x7f || unicode.IsSpace(r) {
			return ""
		}
	}
	var scheme string
	switch {
	case strings.HasPrefix(raw, "http://"):
		scheme = "http"
	case strings.HasPrefix(raw, "https://"):
		scheme = "https"
	default:
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != scheme || parsed.Host == "" {
		return ""
	}
	if scheme == "http" {
		raw = "https://" + raw[len("http://"):]
	}
	return raw
}

// BridgeProfileResult is the bounded account profile returned by the bridge
// /account/profile endpoint. Cookie and token are never echoed back.
type BridgeProfileResult struct {
	OK       bool   `json:"ok"`
	Error    string `json:"error"`
	UID      string `json:"uid"`
	UserName string `json:"userName"`
	Avatar   string `json:"avatar"`
}

// ProfileBridge is an optional bridge capability that reads the signed-in
// account profile for a cookie/token pair.
type ProfileBridge interface {
	FetchProfile(ctx context.Context, cookie, token string) (*BridgeProfileResult, error)
}

// ProfileProvider is an optional provider capability for Hongguo account
// profile lookup, used to backfill missing avatars on existing bindings.
type ProfileProvider interface {
	HongguoProfile(ctx context.Context, cookie, token string) (*BridgeProfileResult, error)
}

func normalizeBridgeProfileResult(res *BridgeProfileResult) error {
	if res == nil {
		return fmt.Errorf("%w: 账号信息响应为空", ErrUpstream)
	}
	res.Error = cleanBoundedText(res.Error, smsMFAMaxErrorRunes)
	res.UID = cleanBoundedText(res.UID, smsMFAMaxUIDRunes)
	res.UserName = cleanBoundedText(res.UserName, smsMFAMaxUserNameRunes)
	res.Avatar = NormalizeAvatarURL(res.Avatar)
	if !res.OK {
		res.UID = ""
		res.UserName = ""
		res.Avatar = ""
		return nil
	}
	res.Error = ""
	return nil
}

// FetchProfile reads the signed-in Hongguo profile through the bridge. The
// returned fields are bounded and the avatar URL is validated/normalized.
func (b *BridgeClient) FetchProfile(ctx context.Context, cookie, token string) (*BridgeProfileResult, error) {
	cookie = strings.TrimSpace(cookie)
	token = strings.TrimSpace(token)
	if len(cookie) > smsMFAMaxCookieBytes || len(token) > smsMFAMaxTokenBytes ||
		hasBridgeQRControlChars(cookie) || hasBridgeQRControlChars(token) ||
		(cookie == "" && token == "") {
		return nil, fmt.Errorf("%w: 红果账号信息请求不正确", ErrInvalidInput)
	}
	var out BridgeProfileResult
	payload := map[string]string{"cookie": cookie, "token": token}
	if err := b.postBridgeJSON(ctx, "/account/profile", payload, &out); err != nil {
		var httpErr *bridgeHTTPError
		if errors.As(err, &httpErr) && httpErr.status == http.StatusBadRequest {
			return nil, fmt.Errorf("%w: 红果账号信息请求不正确", ErrInvalidInput)
		}
		return nil, fmt.Errorf("%w: 红果账号信息暂时无法获取", ErrUpstream)
	}
	if err := normalizeBridgeProfileResult(&out); err != nil {
		return nil, err
	}
	if !out.OK {
		return nil, fmt.Errorf("%w: 红果账号信息暂时无法获取", ErrUpstream)
	}
	return &out, nil
}

func (p *WebProvider) profileBridge() (ProfileBridge, error) {
	if p == nil || p.bridge == nil {
		return nil, fmt.Errorf("%w: 红果 App bridge 未启用", ErrDisabled)
	}
	pb, ok := p.bridge.(ProfileBridge)
	if !ok {
		return nil, fmt.Errorf("%w: 红果 App bridge 不支持账号信息查询", ErrDisabled)
	}
	return pb, nil
}

// HongguoProfile implements ProfileProvider for the real website/App provider.
func (p *WebProvider) HongguoProfile(ctx context.Context, cookie, token string) (*BridgeProfileResult, error) {
	pb, err := p.profileBridge()
	if err != nil {
		return nil, err
	}
	return pb.FetchProfile(ctx, cookie, token)
}
