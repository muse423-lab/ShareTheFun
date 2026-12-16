package turn

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestCredentialMatchesCoturnScheme(t *testing.T) {
	secret := "north"
	now := time.Unix(1_700_000_000, 0)
	ttl := 2 * time.Hour

	username, credential := Credential(secret, "user-42", ttl, now)
	wantUser := "1700007200:user-42"
	if username != wantUser {
		t.Fatalf("username = %q, want %q", username, wantUser)
	}
	mac := hmac.New(sha1.New, []byte(secret))
	mac.Write([]byte(wantUser))
	wantCred := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if credential != wantCred {
		t.Fatalf("credential = %q, want %q", credential, wantCred)
	}
}

func TestBuildConfig(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cfg := BuildConfig(
		[]string{"stun:stun.example.com:3478"},
		[]string{"turn:turn.example.com:3478?transport=udp", "turn:turn.example.com:3478?transport=tcp"},
		"secret", "alice", time.Hour, now,
	)
	if len(cfg.IceServers) != 2 {
		t.Fatalf("servers = %+v", cfg.IceServers)
	}
	if cfg.IceServers[0].Username != "" || cfg.IceServers[0].URLs[0] != "stun:stun.example.com:3478" {
		t.Fatalf("stun entry = %+v", cfg.IceServers[0])
	}
	turnEntry := cfg.IceServers[1]
	if !strings.HasPrefix(turnEntry.Username, "1700003600:alice") && turnEntry.Username != "1700003600:alice" {
		t.Fatalf("turn username = %q", turnEntry.Username)
	}
	if turnEntry.Credential == "" || len(turnEntry.URLs) != 2 {
		t.Fatalf("turn entry = %+v", turnEntry)
	}

	// No secret or no turn urls -> no TURN entry.
	if cfg := BuildConfig(nil, []string{"turn:x"}, "", "alice", time.Hour, now); len(cfg.IceServers) != 0 {
		t.Fatalf("expected no servers without secret: %+v", cfg.IceServers)
	}
	if cfg := BuildConfig(nil, nil, "s", "alice", time.Hour, now); cfg.IceServers == nil || len(cfg.IceServers) != 0 {
		t.Fatalf("expected empty non-nil slice: %+v", cfg.IceServers)
	}
}
