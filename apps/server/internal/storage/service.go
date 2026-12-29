package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Service executes storage provider requests with a shared streaming client.
type Service struct {
	http *http.Client
	mu   sync.Mutex
	// OpenList login tokens cached by endpoint + username fingerprint.
	tokens map[string]cachedToken
	// Emby/Jellyfin authenticated sessions cached by connection fingerprint.
	mediaSessions map[string]mediaSession
	// fnOS video/music sessions cached by connection fingerprint + subsystem.
	fnosSessions map[string]fnosSession
	// fnOS metadata (titles, poster paths, cover ids) cached by connection + entity.
	fnosMeta map[string]fnosMetaEntry
	// Per-key login locks to avoid concurrent login storms.
	fnosLocks map[string]*sync.Mutex
}

type cachedToken struct {
	token   string
	expires time.Time
}

// New returns a storage service. The streaming client has no overall timeout
// (media can be large); it bounds connection and response-header timeouts.
func New() *Service {
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 20 * time.Second,
		IdleConnTimeout:       60 * time.Second,
		MaxIdleConnsPerHost:   8,
	}
	return &Service{
		http:          &http.Client{Transport: transport},
		tokens:        make(map[string]cachedToken),
		mediaSessions: make(map[string]mediaSession),
		fnosSessions:  make(map[string]fnosSession),
		fnosMeta:      make(map[string]fnosMetaEntry),
		fnosLocks:     make(map[string]*sync.Mutex),
	}
}

func tokenCacheKey(endpoint, username string) string {
	sum := sha256.Sum256([]byte(strings.TrimRight(endpoint, "/") + "\x00" + username))
	return hex.EncodeToString(sum[:])
}

func (s *Service) cachedOpenListToken(endpoint, username string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.tokens[tokenCacheKey(endpoint, username)]
	if !ok || time.Now().After(entry.expires) {
		return ""
	}
	return entry.token
}

func (s *Service) storeOpenListToken(endpoint, username, token string) {
	if token == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tokens[tokenCacheKey(endpoint, username)] = cachedToken{
		token:   token,
		expires: time.Now().Add(30 * time.Minute),
	}
}

func (s *Service) forgetOpenListToken(endpoint, username string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.tokens, tokenCacheKey(endpoint, username))
}

func (s *Service) do(ctx context.Context, req *http.Request) (*http.Response, error) {
	res, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	return res, nil
}
