package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"sharethefun/server/internal/hongguo"
)

// Config holds all runtime configuration, loaded from environment variables.
type Config struct {
	Env                string
	Port               string
	DatabaseURL        string
	RedisAddr          string
	RedisPassword      string
	RedisDB            int
	JWTSecret          string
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

	// Hongguo short-drama search upstream. When HongguoAPIBase is configured
	// the HTTP provider is used; otherwise the real website is driven through
	// a local headless browser when one is available. HongguoProvider=mock is
	// an explicit test-only override.
	HongguoAPIBase     string
	HongguoAPIKey      string
	HongguoBrowserPath string
	HongguoProvider    string

	// Hongguo App bridge (optional): drives the mobile App protocol through a
	// local loopback bridge to obtain full episode lists. Disabled when unset
	// or when the runtime/reference components are missing.
	HongguoRuntimeDir       string
	HongguoBridgeScript     string
	HongguoBridgeServiceDir string
	HongguoBridgeDataDir    string
	HongguoAppBridgeURL     string
	HongguoAppBridgeToken   string
}

// Load reads configuration from the environment, applying development-friendly
// defaults so `go run ./cmd/server` works against the bundled compose stack.
func Load() Config {
	return Config{
		Env:                     getenv("APP_ENV", "development"),
		Port:                    getenv("PORT", "8080"),
		DatabaseURL:             getenv("DATABASE_URL", "postgres://sharethefun:sharethefun@localhost:5432/sharethefun?sslmode=disable"),
		RedisAddr:               getenv("REDIS_ADDR", "localhost:6379"),
		RedisPassword:           getenv("REDIS_PASSWORD", ""),
		RedisDB:                 getenvInt("REDIS_DB", 0),
		JWTSecret:               getenv("JWT_SECRET", "sharethefun-dev-jwt-secret"),
		SessionTTL:              getenvDuration("SESSION_TTL", 7*24*time.Hour),
		BindingSecret:           getenv("BINDING_SECRET", "sharethefun-dev-binding-secret"),
		SuperadminUsername:      getenv("SUPERADMIN_USERNAME", ""),
		SuperadminEmail:         getenv("SUPERADMIN_EMAIL", ""),
		SuperadminPassword:      getenv("SUPERADMIN_PASSWORD", ""),
		LogLevel:                getenv("LOG_LEVEL", "info"),
		RelayDir:                getenv("RELAY_DIR", filepath.Join(os.TempDir(), "sharethefun-relay")),
		RelayMaxBytes:           getenvInt64("RELAY_MAX_BYTES", 1<<30),
		WebDir:                  getenv("WEB_DIR", ""),
		TurnURLs:                getenvList("TURN_URLS", "turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp"),
		TurnSecret:              getenv("TURN_SECRET", "sharethefun-dev-secret"),
		TurnTTL:                 getenvDuration("TURN_TTL", time.Hour),
		StunURLs:                getenvList("STUN_URLS", "stun:localhost:3478"),
		HongguoAPIBase:          getenv("HONGGUO_API_BASE", ""),
		HongguoAPIKey:           getenv("HONGGUO_API_KEY", ""),
		HongguoBrowserPath:      getenv("HONGGUO_BROWSER_PATH", ""),
		HongguoProvider:         getenv("HONGGUO_PROVIDER", ""),
		HongguoRuntimeDir:       getenv("HONGGUO_RUNTIME_DIR", ""),
		HongguoBridgeScript:     getenv("HONGGUO_BRIDGE_SCRIPT", ""),
		HongguoBridgeServiceDir: getenv("HONGGUO_BRIDGE_SERVICE_DIR", ""),
		HongguoBridgeDataDir:    getenv("HONGGUO_BRIDGE_DATA_DIR", ""),
		HongguoAppBridgeURL:     getenv("HONGGUO_APP_BRIDGE_URL", ""),
		HongguoAppBridgeToken:   getenv("HONGGUO_APP_BRIDGE_TOKEN", ""),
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

// HongguoEnabled reports whether Hongguo short-drama search/playback is
// available: with an explicit mock test override, a configured HTTP upstream
// base URL, or a local headless browser installation. There is no implicit
// mock fallback.
func (c Config) HongguoEnabled() bool {
	if strings.EqualFold(strings.TrimSpace(c.HongguoProvider), "mock") {
		return true
	}
	if strings.TrimSpace(c.HongguoAPIBase) != "" {
		return true
	}
	return hongguo.DiscoverBrowserPath(c.HongguoBrowserPath) != ""
}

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
