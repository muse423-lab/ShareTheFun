package hongguo

import (
	"encoding/json"
	"strings"
)

// StoredCredential is the JSON form used when a binding carries both the
// cookie header and the x-tt-token captured during login. Legacy bindings
// stored the cookie header as plain text and remain readable.
type StoredCredential struct {
	Cookie string `json:"cookie"`
	Token  string `json:"token,omitempty"`
}

// EncodeCredential serializes cookie/token for encrypted binding storage. When
// token is empty the legacy plain cookie header form is kept.
func EncodeCredential(cookie, token string) string {
	cookie = strings.TrimSpace(cookie)
	token = strings.TrimSpace(token)
	if token == "" {
		return cookie
	}
	raw, err := json.Marshal(StoredCredential{Cookie: cookie, Token: token})
	if err != nil {
		return cookie
	}
	return string(raw)
}

// ParseCredential accepts both the legacy plain cookie header and the JSON
// StoredCredential form. Invalid JSON falls back to treating the input as a
// cookie header so old/corrupt bindings never panic.
func ParseCredential(raw string) (cookie, token string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", ""
	}
	if strings.HasPrefix(trimmed, "{") {
		var stored StoredCredential
		if err := json.Unmarshal([]byte(trimmed), &stored); err == nil && (stored.Cookie != "" || stored.Token != "") {
			return strings.TrimSpace(stored.Cookie), strings.TrimSpace(stored.Token)
		}
	}
	return trimmed, ""
}

// ValidCredentialCookie reports whether a stored Hongguo binding cookie
// contains a non-empty session cookie.
func ValidCredentialCookie(cookie string) bool {
	cookies := parseCookieHeader(cookie)
	sid := strings.TrimSpace(cookies["sessionid"])
	sidSS := strings.TrimSpace(cookies["sessionid_ss"])
	return sid != "" || sidSS != ""
}

// parseCookieHeader parses a "name=value; name2=value2" cookie header.
func parseCookieHeader(header string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(header, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		name, value, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		name = strings.TrimSpace(name)
		value = strings.TrimSpace(value)
		if name == "" || value == "" {
			continue
		}
		out[name] = value
	}
	return out
}

// normalizeXTTToken validates an x-tt-token-like header value.
func normalizeXTTToken(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 8192 {
		return ""
	}
	for _, r := range raw {
		if r < 33 || r > 126 {
			return ""
		}
	}
	return raw
}
