package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config holds all runtime configuration, loaded from environment variables.
type Config struct {
	Env                string
	Port               string
	DatabaseURL        string
	RedisAddr          string
	RedisPassword      string
	RedisDB            int
	WebOrigin          string
	CookieSecure       bool
	SessionTTL         time.Duration
	BindingSecret      string
	SuperadminUsername string
	SuperadminEmail    string
	SuperadminPassword string
	LogLevel           string

	RelayDir      string
	RelayMaxBytes int64

	// WebDir optionally serves the built frontend SPA from a local directory
	// (production all-in-one image); empty disables static serving.
	WebDir string

	TurnURLs   []string
	TurnSecret string
	TurnTTL    time.Duration
	StunURLs   []string
}

// Load reads configuration from the environment, applying development-friendly
// defaults so `go run ./cmd/server` works against the bundled compose stack.
func Load() Config {
	return Config{
		Env:                getenv("APP_ENV", "development"),
		Port:               getenv("PORT", "8080"),
		DatabaseURL:        getenv("DATABASE_URL", "postgres://sharethefun:sharethefun@localhost:5432/sharethefun?sslmode=disable"),
		RedisAddr:          getenv("REDIS_ADDR", "localhost:6379"),
		RedisPassword:      getenv("REDIS_PASSWORD", ""),
		RedisDB:            getenvInt("REDIS_DB", 0),
		WebOrigin:          getenv("WEB_ORIGIN", "http://localhost:5173"),
		CookieSecure:       getenvBool("COOKIE_SECURE", false),
		SessionTTL:         getenvDuration("SESSION_TTL", 7*24*time.Hour),
		BindingSecret:      getenv("BINDING_SECRET", "sharethefun-dev-binding-secret"),
		SuperadminUsername: getenv("SUPERADMIN_USERNAME", ""),
		SuperadminEmail:    getenv("SUPERADMIN_EMAIL", ""),
		SuperadminPassword: getenv("SUPERADMIN_PASSWORD", ""),
		LogLevel:           getenv("LOG_LEVEL", "info"),
		RelayDir:           getenv("RELAY_DIR", filepath.Join(os.TempDir(), "sharethefun-relay")),
		RelayMaxBytes:      getenvInt64("RELAY_MAX_BYTES", 1<<30),
		WebDir:             getenv("WEB_DIR", ""),
		TurnURLs:           getenvList("TURN_URLS", "turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp"),
		TurnSecret:         getenv("TURN_SECRET", "sharethefun-dev-secret"),
		TurnTTL:            getenvDuration("TURN_TTL", time.Hour),
		StunURLs:           getenvList("STUN_URLS", ""),
	}
}

func getenvList(key, fallback string) []string {
	raw := getenv(key, fallback)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if v := strings.TrimSpace(p); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func (c Config) IsProduction() bool { return c.Env == "production" }

func getenv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getenvInt(key string, fallback int) int {
	v, err := strconv.Atoi(strings.TrimSpace(os.Getenv(key)))
	if err != nil {
		return fallback
	}
	return v
}

func getenvInt64(key string, fallback int64) int64 {
	v, err := strconv.ParseInt(strings.TrimSpace(os.Getenv(key)), 10, 64)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

func getenvBool(key string, fallback bool) bool {
	v, err := strconv.ParseBool(strings.TrimSpace(os.Getenv(key)))
	if err != nil {
		return fallback
	}
	return v
}

func getenvDuration(key string, fallback time.Duration) time.Duration {
	v, err := time.ParseDuration(strings.TrimSpace(os.Getenv(key)))
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}
