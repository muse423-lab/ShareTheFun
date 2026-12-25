package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHongguoEnabled(t *testing.T) {
	browserFile := filepath.Join(t.TempDir(), "custom-browser")
	if err := os.WriteFile(browserFile, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	missingBrowser := filepath.Join(t.TempDir(), "missing-browser")

	t.Run("production without base or browser is disabled", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("HONGGUO_API_BASE", "")
		t.Setenv("HONGGUO_API_KEY", "")
		t.Setenv("HONGGUO_PROVIDER", "")
		t.Setenv("HONGGUO_BROWSER_PATH", missingBrowser)
		cfg := Load()
		if cfg.HongguoEnabled() {
			t.Fatal("production without upstream/browser should be disabled")
		}
	})

	t.Run("production with upstream is enabled", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("HONGGUO_API_BASE", "https://api.example.com")
		t.Setenv("HONGGUO_API_KEY", "key-1")
		t.Setenv("HONGGUO_PROVIDER", "")
		t.Setenv("HONGGUO_BROWSER_PATH", missingBrowser)
		cfg := Load()
		if !cfg.HongguoEnabled() || cfg.HongguoAPIBase != "https://api.example.com" || cfg.HongguoAPIKey != "key-1" {
			t.Fatalf("config = %+v, want enabled with base/key", cfg)
		}
	})

	t.Run("development without base or browser is disabled (no implicit mock)", func(t *testing.T) {
		t.Setenv("APP_ENV", "development")
		t.Setenv("HONGGUO_API_BASE", "")
		t.Setenv("HONGGUO_API_KEY", "")
		t.Setenv("HONGGUO_PROVIDER", "")
		t.Setenv("HONGGUO_BROWSER_PATH", missingBrowser)
		cfg := Load()
		if cfg.HongguoEnabled() {
			t.Fatal("development without base/browser must not fall back to mock")
		}
		if cfg.HongguoAPIBase != "" {
			t.Fatalf("APIBase = %q, want empty", cfg.HongguoAPIBase)
		}
	})

	t.Run("configured browser enables the web provider", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("HONGGUO_API_BASE", "")
		t.Setenv("HONGGUO_PROVIDER", "")
		t.Setenv("HONGGUO_BROWSER_PATH", browserFile)
		cfg := Load()
		if !cfg.HongguoEnabled() || cfg.HongguoBrowserPath != browserFile {
			t.Fatalf("config = %+v, want enabled via browser path", cfg)
		}
	})

	t.Run("explicit mock provider override is enabled", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("HONGGUO_API_BASE", "")
		t.Setenv("HONGGUO_PROVIDER", "mock")
		t.Setenv("HONGGUO_BROWSER_PATH", missingBrowser)
		cfg := Load()
		if !cfg.HongguoEnabled() || cfg.HongguoProvider != "mock" {
			t.Fatalf("config = %+v, want explicit mock enabled", cfg)
		}
	})
}

func TestHongguoBridgeConfig(t *testing.T) {
	t.Setenv("HONGGUO_RUNTIME_DIR", " /tmp/hg-runtime ")
	t.Setenv("HONGGUO_BRIDGE_SCRIPT", "/tmp/bridge.py")
	t.Setenv("HONGGUO_BRIDGE_SERVICE_DIR", "/tmp/hg-service")
	t.Setenv("HONGGUO_BRIDGE_DATA_DIR", "/tmp/hg-data")
	t.Setenv("HONGGUO_APP_BRIDGE_URL", "http://127.0.0.1:9999")
	t.Setenv("HONGGUO_APP_BRIDGE_TOKEN", "tok")
	cfg := Load()
	if cfg.HongguoRuntimeDir != "/tmp/hg-runtime" || cfg.HongguoBridgeScript != "/tmp/bridge.py" ||
		cfg.HongguoBridgeServiceDir != "/tmp/hg-service" || cfg.HongguoBridgeDataDir != "/tmp/hg-data" ||
		cfg.HongguoAppBridgeURL != "http://127.0.0.1:9999" || cfg.HongguoAppBridgeToken != "tok" {
		t.Fatalf("bridge config = %+v", cfg)
	}
}
