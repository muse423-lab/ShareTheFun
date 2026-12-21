// Package iptv parses M3U/M3U8 IPTV playlists (for example the iptv-org
// index) into a flat channel list.
package iptv

import (
	"bufio"
	"io"
	"net/url"
	"regexp"
	"strings"
)

// DefaultPlaylistURL is the iptv-org aggregate playlist loaded by default.
const DefaultPlaylistURL = "https://iptv-org.github.io/iptv/index.m3u"

// Channel is one playable entry from an M3U playlist.
type Channel struct {
	Name  string `json:"name"`
	URL   string `json:"url"`
	Group string `json:"group"`
}

var attrsRe = regexp.MustCompile(`([A-Za-z0-9_-]+)="([^"]*)"`)

// ParseM3U reads an extended M3U playlist and returns its HTTP(S) channels.
// Entries whose URL is not an HTTP(S) stream, or is an obvious DASH manifest
// (.mpd), are skipped because the player only supports HLS/direct media.
func ParseM3U(r io.Reader) ([]Channel, error) {
	scanner := bufio.NewScanner(r)
	// EXTINF lines with long attributes can exceed bufio's 64K default.
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)

	var (
		channels []Channel
		seen     = make(map[string]bool)
		pending  bool
		name     string
		group    string
	)
	for scanner.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\uFEFF"))
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#EXTINF") {
			attrs := make(map[string]string)
			for _, m := range attrsRe.FindAllStringSubmatch(line, -1) {
				attrs[strings.ToLower(m[1])] = m[2]
			}
			group = firstGroup(attrs["group-title"])
			if comma := strings.LastIndex(line, ","); comma >= 0 {
				name = strings.TrimSpace(line[comma+1:])
			} else {
				name = strings.TrimSpace(attrs["tvg-name"])
			}
			pending = name != ""
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if !pending {
			continue
		}
		pending = false
		if !playableURL(line) || seen[line] {
			continue
		}
		seen[line] = true
		channels = append(channels, Channel{Name: name, URL: line, Group: group})
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return channels, nil
}

// firstGroup turns iptv-org's semicolon-separated group-title into a single
// display/filter category.
func firstGroup(raw string) string {
	for _, part := range strings.Split(raw, ";") {
		if s := strings.TrimSpace(part); s != "" {
			return s
		}
	}
	return ""
}

func playableURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	path := strings.ToLower(u.Path)
	if strings.HasSuffix(path, ".mpd") || strings.HasSuffix(path, ".mp4") {
		return false
	}
	return true
}
