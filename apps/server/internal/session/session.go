// Package session implements opaque, Redis-backed login sessions.
//
// The cookie carries a random 256-bit token; only its SHA-256 digest is stored
// as the Redis key, so a Redis dump never reveals usable session tokens.
package session

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/redis/go-redis/v9"
)

const keyPrefix = "stf:sess:"

type payload struct {
	UserID    string    `json:"userId"`
	CreatedAt time.Time `json:"createdAt"`
}

type Manager struct {
	rdb *redis.Client
	ttl time.Duration
}

func NewManager(rdb *redis.Client, ttl time.Duration) *Manager {
	return &Manager{rdb: rdb, ttl: ttl}
}

func (m *Manager) TTL() time.Duration { return m.ttl }

// Create issues a new session token for userID.
func (m *Manager) Create(ctx context.Context, userID string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)

	body, err := json.Marshal(payload{UserID: userID, CreatedAt: time.Now().UTC()})
	if err != nil {
		return "", err
	}
	if err := m.rdb.Set(ctx, m.key(token), body, m.ttl).Err(); err != nil {
		return "", err
	}
	return token, nil
}

// UserID resolves a token to its user. Tokens whose remaining lifetime has
// fallen below half the TTL are extended (sliding expiration). found is false
// when the token is unknown or expired.
func (m *Manager) UserID(ctx context.Context, token string) (userID string, found bool, err error) {
	if token == "" {
		return "", false, nil
	}
	key := m.key(token)
	body, err := m.rdb.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	var p payload
	if err := json.Unmarshal(body, &p); err != nil {
		return "", false, err
	}
	if ttl, err := m.rdb.TTL(ctx, key).Result(); err == nil && ttl > 0 && ttl < m.ttl/2 {
		_ = m.rdb.Expire(ctx, key, m.ttl).Err()
	}
	return p.UserID, true, nil
}

// Revoke deletes a session; revoking an unknown token is a no-op.
func (m *Manager) Revoke(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	return m.rdb.Del(ctx, m.key(token)).Err()
}

func (m *Manager) key(token string) string {
	sum := sha256.Sum256([]byte(token))
	return keyPrefix + hex.EncodeToString(sum[:])
}
