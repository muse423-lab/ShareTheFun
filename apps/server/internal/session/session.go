// Package session issues and validates HS256 JWT login tokens.
//
// Tokens are stateless (signed with JWT_SECRET) so no cookie configuration is
// needed; logout revokes a token by recording its jti in Redis until expiry.
package session

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	revokedPrefix = "stf:jwt:revoked:"
	jwtHeader     = `{"alg":"HS256","typ":"JWT"}`
)

type claims struct {
	Sub string `json:"sub"`
	Iat int64  `json:"iat"`
	Exp int64  `json:"exp"`
	Jti string `json:"jti"`
}

type Manager struct {
	rdb    *redis.Client
	ttl    time.Duration
	secret []byte
}

func NewManager(rdb *redis.Client, ttl time.Duration, secret string) *Manager {
	return &Manager{rdb: rdb, ttl: ttl, secret: []byte(secret)}
}

func (m *Manager) TTL() time.Duration { return m.ttl }

// Create issues a signed JWT for userID.
func (m *Manager) Create(_ context.Context, userID string) (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	return m.sign(claims{
		Sub: userID,
		Iat: now.Unix(),
		Exp: now.Add(m.ttl).Unix(),
		Jti: hex.EncodeToString(raw),
	})
}

// UserID verifies a token's signature and expiry, then rejects tokens whose
// jti was revoked by logout. found is false for invalid, expired or revoked
// tokens.
func (m *Manager) UserID(ctx context.Context, token string) (userID string, found bool, err error) {
	c, ok := m.parse(token)
	if !ok {
		return "", false, nil
	}
	if m.rdb != nil {
		n, err := m.rdb.Exists(ctx, revokedPrefix+c.Jti).Result()
		if err != nil {
			return "", false, err
		}
		if n > 0 {
			return "", false, nil
		}
	}
	return c.Sub, true, nil
}

// Revoke blacklists a token until its natural expiry; invalid or expired
// tokens are ignored.
func (m *Manager) Revoke(ctx context.Context, token string) error {
	c, ok := m.parse(token)
	if !ok || m.rdb == nil {
		return nil
	}
	ttl := time.Until(time.Unix(c.Exp, 0))
	if ttl <= 0 {
		return nil
	}
	return m.rdb.Set(ctx, revokedPrefix+c.Jti, "1", ttl).Err()
}

func (m *Manager) sign(c claims) (string, error) {
	payload, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	header := base64.RawURLEncoding.EncodeToString([]byte(jwtHeader))
	body := base64.RawURLEncoding.EncodeToString(payload)
	signingInput := header + "." + body
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signingInput + "." + sig, nil
}

func (m *Manager) parse(token string) (claims, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return claims{}, false
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return claims{}, false
	}
	var header struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
	}
	if err := json.Unmarshal(headerBytes, &header); err != nil || header.Alg != "HS256" {
		return claims{}, false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return claims{}, false
	}
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return claims{}, false
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return claims{}, false
	}
	var c claims
	if err := json.Unmarshal(payloadBytes, &c); err != nil || c.Sub == "" || c.Jti == "" || c.Exp <= 0 {
		return claims{}, false
	}
	if time.Now().Unix() >= c.Exp {
		return claims{}, false
	}
	return c, true
}
