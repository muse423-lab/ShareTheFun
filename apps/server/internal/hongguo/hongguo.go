// Package hongguo provides keyword search and episode playback resolution for
// Hongguo short dramas. Only keyword search is supported; direct URL parsing
// is intentionally not provided.
package hongguo

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	// PageSize is the number of search results per page.
	PageSize = 20
	// MaxPage is the highest page number accepted by search.
	MaxPage = 50
	// MaxQueryRunes is the maximum keyword length in characters.
	MaxQueryRunes = 80
)

var (
	// ErrInvalidInput marks malformed client input.
	ErrInvalidInput = errors.New("invalid hongguo input")
	// ErrNotFound marks an unknown drama or episode.
	ErrNotFound = errors.New("hongguo drama not found")
	// ErrLocked marks a restricted (locked) episode that cannot be resolved.
	ErrLocked = errors.New("hongguo episode is locked")
	// ErrUpstream marks a network or protocol failure talking to the upstream.
	ErrUpstream = errors.New("hongguo upstream request failed")
	// ErrDisabled marks calls made while the feature is disabled.
	ErrDisabled = errors.New("hongguo is disabled")
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ValidID reports whether s is an acceptable drama or episode id.
func ValidID(s string) bool {
	return idRe.MatchString(strings.TrimSpace(s))
}

// Drama is one Hongguo short drama summary.
type Drama struct {
	ID            string   `json:"id"`
	Title         string   `json:"title"`
	Cover         string   `json:"cover"`
	Description   string   `json:"description"`
	Tags          []string `json:"tags"`
	TotalEpisodes int      `json:"totalEpisodes"`
}

// Episode is one episode of a drama. Locked episodes cannot be played.
type Episode struct {
	ID       string  `json:"id"`
	Number   int     `json:"number"`
	Title    string  `json:"title"`
	Duration float64 `json:"duration"`
	Cover    string  `json:"cover"`
	Locked   bool    `json:"locked"`
}

// EpisodesResult is the full episode listing of a drama.
type EpisodesResult struct {
	DramaID     string    `json:"dramaId"`
	Title       string    `json:"title"`
	Cover       string    `json:"cover"`
	Description string    `json:"description"`
	Episodes    []Episode `json:"episodes"`
}

// PlayInfo is a freshly resolved stream URL for an episode.
type PlayInfo struct {
	URL      string  `json:"url"`
	Duration float64 `json:"duration"`
}

// Provider abstracts the Hongguo catalog backend (mock, HTTP upstream or the
// real website via a headless browser). credential is an optional Cookie
// header value ("name=value; ...") from the user's Hongguo binding; providers
// that do not use credentials ignore it.
type Provider interface {
	Search(ctx context.Context, q string, page int, credential string) (items []Drama, hasMore bool, err error)
	Episodes(ctx context.Context, dramaID, credential string) (*EpisodesResult, error)
	Play(ctx context.Context, dramaID, episodeID, credential string) (*PlayInfo, error)
}

// ValidateSearchQuery trims and validates a keyword search request. Links are
// rejected because only keyword search is supported.
func ValidateSearchQuery(q string, page int) (string, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return "", fmt.Errorf("%w: 请输入搜索关键词", ErrInvalidInput)
	}
	if utf8.RuneCountInString(q) > MaxQueryRunes {
		return "", fmt.Errorf("%w: 搜索关键词不能超过 %d 个字符", ErrInvalidInput, MaxQueryRunes)
	}
	lower := strings.ToLower(q)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") {
		return "", fmt.Errorf("%w: 只支持输入关键词搜索，不支持粘贴链接", ErrInvalidInput)
	}
	if page < 1 || page > MaxPage {
		return "", fmt.Errorf("%w: 页码不正确", ErrInvalidInput)
	}
	return q, nil
}

// DramaURL returns the canonical Hongguo drama page URL for an episode.
func DramaURL(dramaID, episodeID string) string {
	return "https://www.hongguo.com/drama/" + url.PathEscape(dramaID) + "?episode=" + url.QueryEscape(episodeID)
}

// UserMessage extracts the client-safe detail from a wrapped hongguo error,
// falling back to fallback when no detail was attached.
func UserMessage(err error, fallback string) string {
	if err == nil {
		return fallback
	}
	msg := err.Error()
	for _, sentinel := range []error{ErrInvalidInput, ErrNotFound, ErrLocked, ErrUpstream, ErrDisabled} {
		prefix := sentinel.Error() + ": "
		if strings.HasPrefix(msg, prefix) {
			if detail := strings.TrimSpace(strings.TrimPrefix(msg, prefix)); detail != "" {
				return detail
			}
		}
	}
	return fallback
}
