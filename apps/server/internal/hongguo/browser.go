package hongguo

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// DiscoverBrowserPath resolves a Chromium-based browser executable. An explicit
// override (HONGGUO_BROWSER_PATH) takes priority and, when invalid, does not
// silently fall back to another browser.
func DiscoverBrowserPath(override string) string {
	if override = strings.TrimSpace(strings.Trim(override, `"`)); override != "" {
		if isBrowserFile(override) {
			return override
		}
		return ""
	}
	var fixed []string
	var lookups []string
	switch runtime.GOOS {
	case "windows":
		fixed = []string{
			`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
			`C:\Program Files\Microsoft\Edge\Application\msedge.exe`,
			`C:\Program Files\Google\Chrome\Application\chrome.exe`,
			`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
		}
		if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
			fixed = append(fixed,
				filepath.Join(local, `Microsoft\Edge\Application\msedge.exe`),
				filepath.Join(local, `Google\Chrome\Application\chrome.exe`),
			)
		}
	case "darwin":
		fixed = []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
		}
	default:
		lookups = []string{
			"chromium",
			"chromium-browser",
			"google-chrome",
			"google-chrome-stable",
			"microsoft-edge",
			"microsoft-edge-stable",
		}
	}
	for _, candidate := range fixed {
		if isBrowserFile(candidate) {
			return candidate
		}
	}
	for _, name := range lookups {
		if p, err := exec.LookPath(name); err == nil && isBrowserFile(p) {
			return p
		}
	}
	return ""
}

func isBrowserFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	if runtime.GOOS != "windows" {
		return info.Mode().Perm()&0o111 != 0
	}
	return true
}
