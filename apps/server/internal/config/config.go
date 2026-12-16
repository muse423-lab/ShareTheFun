package config

import (
	"os"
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
	SuperadminUsername string
	SuperadminEmail    string
	SuperadminPassword string
	LogLevel           string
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
		SuperadminUsername: getenv("SUPERADMIN_USERNAME", ""),
		SuperadminEmail:    getenv("SUPERADMIN_EMAIL", ""),
		SuperadminPassword: getenv("SUPERADMIN_PASSWORD", ""),
		LogLevel:           getenv("LOG_LEVEL", "info"),
	}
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
