package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	mediaServerDeviceID = "sharethefun-server"
	mediaServerClient   = "ShareTheFun"
	mediaServerVersion  = "0.0.3"
	mediaSessionTTL     = 12 * time.Hour
	mediaMaxJSONBytes   = 8 << 20
	mediaMaxImageBytes  = 5 << 20
	mediaMaxPlaylist    = 4 << 20
)

type mediaSession struct {
	token   string
	userID  string
	expires time.Time
}

type mediaNameID struct {
	Name string `json:"Name"`
	ID   string `json:"Id"`
}

type mediaStream struct {
	Type         string `json:"Type"`
	Codec        string `json:"Codec"`
	Language     string `json:"Language"`
	DisplayTitle string `json:"DisplayTitle"`
	Height       int    `json:"Height"`
	Width        int    `json:"Width"`
	Index        int    `json:"Index"`
	Channels     int    `json:"Channels"`
	IsDefault    bool   `json:"IsDefault"`
}

type mediaSource struct {
	ID                     string        `json:"Id"`
	Name                   string        `json:"Name"`
	Container              string        `json:"Container"`
	Size                   int64         `json:"Size"`
	RunTimeTicks           *int64        `json:"RunTimeTicks"`
	MediaStreams           []mediaStream `json:"MediaStreams"`
	SupportsDirectPlay     bool          `json:"SupportsDirectPlay"`
	SupportsDirectStream   bool          `json:"SupportsDirectStream"`
	TranscodingURL         string        `json:"TranscodingUrl"`
	TranscodingSubProtocol string        `json:"TranscodingSubProtocol"`
	TranscodingContainer   string        `json:"TranscodingContainer"`
}

type mediaItem struct {
	ID                    string            `json:"Id"`
	Name                  string            `json:"Name"`
	Type                  string            `json:"Type"`
	CollectionType        string            `json:"CollectionType"`
	ParentID              string            `json:"ParentId"`
	SeriesName            string            `json:"SeriesName"`
	SeriesID              string            `json:"SeriesId"`
	SeasonName            string            `json:"SeasonName"`
	SeasonID              string            `json:"SeasonId"`
	ParentIndexNumber     *int              `json:"ParentIndexNumber"`
	IndexNumber           *int              `json:"IndexNumber"`
	ProductionYear        *int              `json:"ProductionYear"`
	RunTimeTicks          *int64            `json:"RunTimeTicks"`
	Album                 string            `json:"Album"`
	AlbumID               string            `json:"AlbumId"`
	AlbumArtist           string            `json:"AlbumArtist"`
	Artists               []string          `json:"Artists"`
	AlbumArtists          []mediaNameID     `json:"AlbumArtists"`
	ArtistItems           []mediaNameID     `json:"ArtistItems"`
	ImageTags             map[string]string `json:"ImageTags"`
	AlbumPrimaryImageTag  string            `json:"AlbumPrimaryImageTag"`
	SeriesPrimaryImageTag string            `json:"SeriesPrimaryImageTag"`
	BackdropImageTags     []string          `json:"BackdropImageTags"`
	MediaSources          []mediaSource     `json:"MediaSources"`
	MediaStreams          []mediaStream     `json:"MediaStreams"`
	MediaSourceCount      int               `json:"MediaSourceCount"`
	IsFolder              bool              `json:"IsFolder"`
	HasLyrics             bool              `json:"HasLyrics"`
	Container             string            `json:"Container"`
	Path                  string            `json:"Path"`
}

type mediaQueryResult struct {
	Items            []mediaItem `json:"Items"`
	TotalRecordCount int         `json:"TotalRecordCount"`
	StartIndex       int         `json:"StartIndex"`
}

type mediaUser struct {
	ID     string `json:"Id"`
	Name   string `json:"Name"`
	Policy struct {
		IsAdministrator bool `json:"IsAdministrator"`
		IsDisabled      bool `json:"IsDisabled"`
	} `json:"Policy"`
}

type mediaAuthResult struct {
	AccessToken string    `json:"AccessToken"`
	User        mediaUser `json:"User"`
}

// MediaPlaylist is an upstream HLS playlist body plus its resolution base.
type MediaPlaylist struct {
	Body        []byte
	ContentType string
	BaseURL     *url.URL
}

// MediaAsset is either a playlist or a byte stream fetched from a media server.
type MediaAsset struct {
	Playlist    *MediaPlaylist
	Stream      *Stream
	ContentType string
}

// ParseMediaServerPath extracts the item id, media type ("vod"/"audio") and
// optional upstream media source id from an Emby/Jellyfin remote path segment.
func ParseMediaServerPath(rel string) (itemID, mediaType, sourceID string, ok bool) {
	rel = strings.Trim(strings.ReplaceAll(strings.TrimSpace(rel), "\\", "/"), "/")
	if rel == "" {
		return "", "", "", false
	}
	seg := path.Base(rel)
	parts := strings.Split(seg, "~")
	if len(parts) < 2 || len(parts) > 3 {
		return "", "", "", false
	}
	itemID = parts[0]
	if !validMediaID(itemID) {
		return "", "", "", false
	}
	switch parts[1] {
	case "v":
		mediaType = "vod"
	case "a":
		mediaType = "audio"
	default:
		return "", "", "", false
	}
	if len(parts) == 3 && parts[2] != "" {
		raw, err := base64.RawURLEncoding.DecodeString(parts[2])
		if err != nil || len(raw) > 512 {
			return "", "", "", false
		}
		sourceID = string(raw)
	}
	return itemID, mediaType, sourceID, true
}

func validMediaID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '-' || r == '_' {
			continue
		}
		return false
	}
	return true
}

func mediaPathSegment(itemID, mediaType, sourceID string) string {
	flag := "v"
	if mediaType == "audio" {
		flag = "a"
	}
	seg := itemID + "~" + flag
	if sourceID != "" {
		seg += "~" + base64.RawURLEncoding.EncodeToString([]byte(sourceID))
	}
	return seg
}

func mediaServerBase(cfg Config) (*url.URL, error) {
	raw := strings.TrimSpace(cfg.Endpoint)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return nil, fmt.Errorf("%w: 媒体服务器地址需为 http/https 地址", ErrInvalidConfig)
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	return u, nil
}

func mediaServerURL(cfg Config, apiPath string, query url.Values) (string, error) {
	base, err := mediaServerBase(cfg)
	if err != nil {
		return "", err
	}
	u := *base
	u.Path = strings.TrimRight(base.Path, "/") + "/" + strings.TrimLeft(apiPath, "/")
	u.RawQuery = query.Encode()
	return u.String(), nil
}

func sameMediaOrigin(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	if !strings.EqualFold(a.Scheme, b.Scheme) {
		return false
	}
	return strings.EqualFold(a.Host, b.Host)
}

func mediaSessionKey(cfg Config) string {
	h := sha256.New()
	for _, part := range []string{
		cfg.Kind,
		strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"),
		strings.TrimSpace(cfg.Credentials.Token),
		strings.TrimSpace(cfg.Credentials.Username),
		cfg.Credentials.Password,
	} {
		_, _ = h.Write([]byte(part))
		_, _ = h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (s *Service) cachedMediaSession(key string) (mediaSession, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.mediaSessions[key]
	if !ok || time.Now().After(sess.expires) {
		return mediaSession{}, false
	}
	return sess, true
}

func (s *Service) storeMediaSession(key string, sess mediaSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mediaSessions == nil {
		s.mediaSessions = make(map[string]mediaSession)
	}
	s.mediaSessions[key] = sess
}

func (s *Service) forgetMediaSession(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.mediaSessions, key)
}

func mediaAuthHeaderValue(token string) string {
	base := fmt.Sprintf(`MediaBrowser Client="%s", Device="%s", DeviceId="%s", Version="%s"`,
		mediaServerClient, mediaServerClient, mediaServerDeviceID, mediaServerVersion)
	if token != "" {
		base += fmt.Sprintf(`, Token="%s"`, strings.ReplaceAll(token, `"`, ""))
	}
	return base
}

func setMediaAuthHeaders(req *http.Request, token string) {
	req.Header.Set("Accept", "application/json")
	if token == "" {
		req.Header.Set("X-Emby-Authorization", mediaAuthHeaderValue(""))
		req.Header.Set("Authorization", mediaAuthHeaderValue(""))
		return
	}
	req.Header.Set("X-Emby-Token", token)
	req.Header.Set("X-Emby-Authorization", mediaAuthHeaderValue(token))
	req.Header.Set("Authorization", mediaAuthHeaderValue(token))
}

func mediaStatusError(status int) error {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return ErrPermission
	case http.StatusNotFound, http.StatusGone:
		return ErrNotFound
	default:
		if status >= 400 {
			return fmt.Errorf("%w: HTTP %d", ErrUpstream, status)
		}
		return nil
	}
}

func (s *Service) mediaLogin(ctx context.Context, cfg Config) (mediaSession, error) {
	if _, err := mediaServerBase(cfg); err != nil {
		return mediaSession{}, err
	}
	username := strings.TrimSpace(cfg.Credentials.Username)
	password := cfg.Credentials.Password
	if username == "" || password == "" {
		return mediaSession{}, fmt.Errorf("%w: 缺少媒体服务器用户名或密码", ErrInvalidConfig)
	}
	payload, _ := json.Marshal(map[string]string{"Username": username, "Pw": password})
	u, _ := mediaServerURL(cfg, "/Users/AuthenticateByName", nil)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(payload))
	if err != nil {
		return mediaSession{}, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	req.Header.Set("Content-Type", "application/json")
	setMediaAuthHeaders(req, "")
	res, err := s.do(ctx, req)
	if err != nil {
		return mediaSession{}, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
	if err != nil {
		return mediaSession{}, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		return mediaSession{}, err
	}
	var out mediaAuthResult
	if err := json.Unmarshal(body, &out); err != nil {
		return mediaSession{}, fmt.Errorf("%w: 媒体服务器登录返回无法解析", ErrUpstream)
	}
	if strings.TrimSpace(out.AccessToken) == "" || !validMediaID(strings.TrimSpace(out.User.ID)) {
		return mediaSession{}, fmt.Errorf("%w: 媒体服务器登录未返回有效凭据", ErrPermission)
	}
	return mediaSession{
		token:   strings.TrimSpace(out.AccessToken),
		userID:  strings.TrimSpace(out.User.ID),
		expires: time.Now().Add(mediaSessionTTL),
	}, nil
}

func (s *Service) mediaRawURL(ctx context.Context, cfg Config, sess mediaSession, method, fullURL string, body []byte, extraHeaders map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "*/*")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	setMediaAuthHeaders(req, sess.token)
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	res, err := s.do(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return res, nil
}

func canMediaRelogin(cfg Config) bool {
	return strings.TrimSpace(cfg.Credentials.Token) == "" &&
		strings.TrimSpace(cfg.Credentials.Username) != "" &&
		cfg.Credentials.Password != ""
}

// mediaAuth resolves and caches an authenticated media-server session.
func (s *Service) mediaAuth(ctx context.Context, cfg Config) (mediaSession, error) {
	if _, err := mediaServerBase(cfg); err != nil {
		return mediaSession{}, err
	}
	key := mediaSessionKey(cfg)
	if sess, ok := s.cachedMediaSession(key); ok {
		return sess, nil
	}
	if apiKey := strings.TrimSpace(cfg.Credentials.Token); apiKey != "" {
		uid, err := s.resolveMediaUserID(ctx, cfg, apiKey)
		if err != nil {
			return mediaSession{}, err
		}
		sess := mediaSession{token: apiKey, userID: uid, expires: time.Now().Add(mediaSessionTTL)}
		s.storeMediaSession(key, sess)
		return sess, nil
	}
	sess, err := s.mediaLogin(ctx, cfg)
	if err != nil {
		return mediaSession{}, err
	}
	s.storeMediaSession(key, sess)
	return sess, nil
}

func (s *Service) mediaJSONRequestWithToken(ctx context.Context, cfg Config, token, method, apiPath string, query url.Values, body []byte, out any) error {
	u, err := mediaServerURL(cfg, apiPath, query)
	if err != nil {
		return err
	}
	return s.mediaJSONURLWithToken(ctx, cfg, token, method, u, body, out)
}

func (s *Service) mediaJSONURLWithToken(ctx context.Context, cfg Config, token, method, fullURL string, body []byte, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	setMediaAuthHeaders(req, token)
	res, err := s.do(ctx, req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		return err
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("%w: 媒体服务器返回内容无法解析", ErrUpstream)
	}
	return nil
}

func (s *Service) resolveMediaUserID(ctx context.Context, cfg Config, token string) (string, error) {
	var me mediaUser
	if err := s.mediaJSONRequestWithToken(ctx, cfg, token, http.MethodGet, "/Users/Me", nil, nil, &me); err == nil && validMediaID(me.ID) {
		return me.ID, nil
	}
	var users []mediaUser
	q := url.Values{}
	q.Set("isDisabled", "false")
	if err := s.mediaJSONRequestWithToken(ctx, cfg, token, http.MethodGet, "/Users", q, nil, &users); err != nil {
		q2 := url.Values{}
		if err2 := s.mediaJSONRequestWithToken(ctx, cfg, token, http.MethodGet, "/Users", q2, nil, &users); err2 != nil {
			return "", err
		}
	}
	preferred := strings.TrimSpace(cfg.Credentials.Username)
	var fallback string
	for _, u := range users {
		if !validMediaID(u.ID) || u.Policy.IsDisabled {
			continue
		}
		if preferred != "" && strings.EqualFold(strings.TrimSpace(u.Name), preferred) {
			return u.ID, nil
		}
		if fallback == "" && u.Policy.IsAdministrator {
			fallback = u.ID
		}
		if fallback == "" {
			fallback = u.ID
		}
	}
	if fallback != "" {
		return fallback, nil
	}
	return "", ErrPermission
}

// mediaRaw performs an authenticated media-server request, retrying once with
// a fresh login for username/password connections when the token expired.
func (s *Service) mediaRaw(ctx context.Context, cfg Config, method, fullURL string, body []byte, extraHeaders map[string]string) (*http.Response, error) {
	key := mediaSessionKey(cfg)
	for attempt := 0; attempt < 2; attempt++ {
		sess, err := s.mediaAuth(ctx, cfg)
		if err != nil {
			return nil, err
		}
		res, err := s.mediaRawURL(ctx, cfg, sess, method, fullURL, body, extraHeaders)
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusUnauthorized && canMediaRelogin(cfg) && attempt == 0 {
			_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
			_ = res.Body.Close()
			s.forgetMediaSession(key)
			continue
		}
		return res, nil
	}
	return nil, ErrPermission
}

func (s *Service) mediaJSONURL(ctx context.Context, cfg Config, method, fullURL string, body any, out any) error {
	var rawBody []byte
	if body != nil {
		var err error
		rawBody, err = json.Marshal(body)
		if err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidConfig, err)
		}
	}
	res, err := s.mediaRaw(ctx, cfg, method, fullURL, rawBody, nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		return err
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("%w: 媒体服务器返回内容无法解析", ErrUpstream)
	}
	return nil
}

func (s *Service) mediaJSON(ctx context.Context, cfg Config, method, apiPath string, query url.Values, body any, out any) error {
	u, err := mediaServerURL(cfg, apiPath, query)
	if err != nil {
		return err
	}
	return s.mediaJSONURL(ctx, cfg, method, u, body, out)
}

func mediaQueryParams(kind, userID, parentID, searchTerm string, recursive bool, start, limit int, includeTypes string) url.Values {
	q := url.Values{}
	q.Set("Fields", "MediaSources,MediaStreams,PrimaryImageAspectRatio,Path")
	q.Set("EnableImageTypes", "Primary")
	q.Set("ImageTypeLimit", "1")
	q.Set("EnableTotalRecordCount", "true")
	if limit > 0 {
		q.Set("Limit", strconv.Itoa(limit))
	}
	if start > 0 {
		q.Set("StartIndex", strconv.Itoa(start))
	}
	if kind == KindJellyfin {
		q.Set("userId", userID)
		if parentID != "" {
			q.Set("parentId", parentID)
		}
		if searchTerm != "" {
			q.Set("searchTerm", searchTerm)
		}
		if recursive {
			q.Set("recursive", "true")
		}
		if includeTypes != "" {
			for _, itemType := range strings.Split(includeTypes, ",") {
				if v := strings.TrimSpace(itemType); v != "" {
					q.Add("includeItemTypes", v)
				}
			}
		}
		if parentID == "" && searchTerm == "" {
			q.Set("sortBy", "SortName")
			q.Set("sortOrder", "Ascending")
		}
	} else {
		q.Set("UserId", userID)
		if parentID != "" {
			q.Set("ParentId", parentID)
		}
		if searchTerm != "" {
			q.Set("SearchTerm", searchTerm)
		}
		if recursive {
			q.Set("Recursive", "true")
		}
		if includeTypes != "" {
			q.Set("IncludeItemTypes", includeTypes)
		}
		if parentID == "" && searchTerm == "" {
			q.Set("SortBy", "SortName")
			q.Set("SortOrder", "Ascending")
		}
	}
	return q
}

func (s *Service) fetchMediaItems(ctx context.Context, cfg Config, sess mediaSession, parentID, searchTerm string, recursive bool, start, limit int, includeTypes string) (mediaQueryResult, error) {
	attempt := func(kind string) (mediaQueryResult, error) {
		q := mediaQueryParams(kind, sess.userID, parentID, searchTerm, recursive, start, limit, includeTypes)
		apiPath := "/Items"
		if kind == KindEmby {
			apiPath = "/Users/" + url.PathEscape(sess.userID) + "/Items"
			q.Del("UserId")
		}
		u, err := mediaServerURL(cfg, apiPath, q)
		if err != nil {
			return mediaQueryResult{}, err
		}
		var out mediaQueryResult
		if err := s.mediaJSONURL(ctx, cfg, http.MethodGet, u, nil, &out); err != nil {
			return mediaQueryResult{}, err
		}
		return out, nil
	}
	primaryKind := cfg.Kind
	res, err := attempt(primaryKind)
	if errors.Is(err, ErrNotFound) {
		other := KindEmby
		if primaryKind == KindEmby {
			other = KindJellyfin
		}
		if res2, err2 := attempt(other); err2 == nil {
			return res2, nil
		}
	}
	return res, err
}

func (s *Service) listMediaServerViews(ctx context.Context, cfg Config, sess mediaSession) ([]mediaItem, error) {
	type viewsResponse struct {
		Items []mediaItem `json:"Items"`
	}
	attempt := func(kind string) ([]mediaItem, error) {
		var out viewsResponse
		q := url.Values{}
		path := ""
		if kind == KindJellyfin {
			q.Set("userId", sess.userID)
			path = "/UserViews"
		} else {
			path = "/Users/" + url.PathEscape(sess.userID) + "/Views"
		}
		u, err := mediaServerURL(cfg, path, q)
		if err != nil {
			return nil, err
		}
		err = s.mediaJSONURL(ctx, cfg, http.MethodGet, u, nil, &out)
		return out.Items, err
	}
	items, err := attempt(cfg.Kind)
	if errors.Is(err, ErrNotFound) {
		other := KindEmby
		if cfg.Kind == KindEmby {
			other = KindJellyfin
		}
		if items2, err2 := attempt(other); err2 == nil {
			items, err = items2, nil
		}
	}
	return items, err
}

func excludedMediaCollection(collectionType string) bool {
	switch strings.ToLower(strings.TrimSpace(collectionType)) {
	case "livetv", "books", "playlists", "boxsets", "channels":
		return true
	default:
		return false
	}
}

func (s *Service) listMediaServer(ctx context.Context, cfg Config, dir string) ([]Entry, error) {
	sess, err := s.mediaAuth(ctx, cfg)
	if err != nil {
		return nil, err
	}
	dir = strings.Trim(dir, "/")
	if dir == "" {
		views, err := s.listMediaServerViews(ctx, cfg, sess)
		if err != nil {
			return nil, err
		}
		out := make([]Entry, 0, len(views))
		for _, v := range views {
			if excludedMediaCollection(v.CollectionType) || !validMediaID(strings.TrimSpace(v.ID)) {
				continue
			}
			name := strings.TrimSpace(v.Name)
			if name == "" {
				name = "媒体库"
			}
			out = append(out, Entry{
				Name:      name,
				Path:      v.ID,
				IsDir:     true,
				ItemType:  "library",
				MediaType: "",
			})
		}
		return out, nil
	}
	segments := strings.Split(dir, "/")
	parentID := segments[len(segments)-1]
	if !validMediaID(parentID) {
		return nil, ErrInvalidConfig
	}
	result, err := s.fetchMediaItems(ctx, cfg, sess, parentID, "", false, 0, 2000, "")
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(result.Items))
	for _, item := range result.Items {
		entries = append(entries, mediaEntriesFromItem(item, dir)...)
	}
	return entries, nil
}

func (s *Service) mediaItemByID(ctx context.Context, cfg Config, sess mediaSession, itemID string) (mediaItem, error) {
	attempt := func(kind string) (mediaItem, error) {
		var item mediaItem
		var q url.Values
		apiPath := "/Users/" + url.PathEscape(sess.userID) + "/Items/" + url.PathEscape(itemID)
		if kind == KindJellyfin {
			q = url.Values{}
			q.Set("userId", sess.userID)
			apiPath = "/Items/" + url.PathEscape(itemID)
		}
		u, err := mediaServerURL(cfg, apiPath, q)
		if err != nil {
			return item, err
		}
		err = s.mediaJSONURL(ctx, cfg, http.MethodGet, u, nil, &item)
		return item, err
	}
	item, err := attempt(cfg.Kind)
	if errors.Is(err, ErrNotFound) {
		other := KindEmby
		if cfg.Kind == KindEmby {
			other = KindJellyfin
		}
		if item2, err2 := attempt(other); err2 == nil {
			return item2, nil
		}
	}
	return item, err
}

// mediaBreadcrumbs resolves human-readable labels for a media-server path.
func (s *Service) mediaBreadcrumbs(ctx context.Context, cfg Config, dir string) ([]Breadcrumb, error) {
	dir = strings.Trim(dir, "/")
	if dir == "" {
		return nil, nil
	}
	sess, err := s.mediaAuth(ctx, cfg)
	if err != nil {
		return nil, err
	}
	segments := strings.Split(dir, "/")
	out := make([]Breadcrumb, 0, len(segments))
	prefix := ""
	for _, seg := range segments {
		id := strings.SplitN(seg, "~", 2)[0]
		if !validMediaID(id) {
			return nil, ErrInvalidConfig
		}
		if prefix == "" {
			prefix = seg
		} else {
			prefix = prefix + "/" + seg
		}
		name := id
		if item, itemErr := s.mediaItemByID(ctx, cfg, sess, id); itemErr == nil && strings.TrimSpace(item.Name) != "" {
			name = item.Name
		}
		out = append(out, Breadcrumb{Name: name, Path: prefix})
	}
	return out, nil
}

func mediaItemPlayableType(item mediaItem) (mediaType string, itemType string, ok bool) {
	switch strings.ToLower(item.Type) {
	case "movie":
		return "vod", "movie", true
	case "episode":
		return "vod", "episode", true
	case "video":
		return "vod", "video", true
	case "musicvideo":
		return "vod", "musicVideo", true
	case "audio":
		return "audio", "audio", true
	default:
		return "", "", false
	}
}

func mediaItemDirType(item mediaItem) (string, bool) {
	switch strings.ToLower(item.Type) {
	case "series":
		return "series", true
	case "season":
		return "season", true
	case "musicartist":
		return "musicArtist", true
	case "musicalbum":
		return "musicAlbum", true
	case "folder":
		return "folder", true
	case "collectionfolder", "userrootfolder", "aggregatefolder", "userview":
		return "folder", true
	default:
		if item.IsFolder {
			return "folder", true
		}
		return "", false
	}
}

func mediaItemHasThumbnail(item mediaItem, playable bool) bool {
	if item.ImageTags != nil && strings.TrimSpace(item.ImageTags["Primary"]) != "" {
		return true
	}
	if strings.EqualFold(item.Type, "Audio") {
		return strings.TrimSpace(item.AlbumPrimaryImageTag) != "" || validMediaID(item.AlbumID)
	}
	if strings.EqualFold(item.Type, "Episode") {
		if strings.TrimSpace(item.SeriesPrimaryImageTag) != "" {
			return true
		}
	}
	return len(item.BackdropImageTags) > 0
}

func mediaArtistLabel(item mediaItem) string {
	if len(item.Artists) > 0 {
		parts := make([]string, 0, len(item.Artists))
		for _, a := range item.Artists {
			if s := strings.TrimSpace(a); s != "" {
				parts = append(parts, s)
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, " / ")
		}
	}
	if s := strings.TrimSpace(item.AlbumArtist); s != "" {
		return s
	}
	names := make([]string, 0, len(item.AlbumArtists)+len(item.ArtistItems))
	for _, a := range item.AlbumArtists {
		if s := strings.TrimSpace(a.Name); s != "" {
			names = append(names, s)
		}
	}
	if len(names) > 0 {
		return strings.Join(names, " / ")
	}
	for _, a := range item.ArtistItems {
		if s := strings.TrimSpace(a.Name); s != "" {
			names = append(names, s)
		}
	}
	return strings.Join(names, " / ")
}

func mediaDisplayName(item mediaItem) string {
	name := strings.TrimSpace(item.Name)
	switch strings.ToLower(item.Type) {
	case "episode":
		series := strings.TrimSpace(item.SeriesName)
		if series == "" {
			return name
		}
		season := 0
		if item.ParentIndexNumber != nil {
			season = *item.ParentIndexNumber
		}
		code := ""
		if item.IndexNumber != nil {
			code = fmt.Sprintf(" S%02dE%02d", season, *item.IndexNumber)
		} else if season > 0 {
			code = fmt.Sprintf(" S%02d", season)
		}
		title := name
		if strings.EqualFold(title, series) {
			title = ""
		}
		out := series + code
		if title != "" {
			out += " " + title
		}
		return strings.TrimSpace(out)
	default:
		if name == "" {
			return "未命名"
		}
		return name
	}
}

func mediaDisplayPath(item mediaItem) string {
	switch strings.ToLower(item.Type) {
	case "episode":
		parts := []string{}
		if series := strings.TrimSpace(item.SeriesName); series != "" {
			parts = append(parts, series)
		}
		if season := strings.TrimSpace(item.SeasonName); season != "" {
			parts = append(parts, season)
		}
		return strings.Join(parts, " · ")
	case "audio":
		parts := []string{}
		if artist := mediaArtistLabel(item); artist != "" {
			parts = append(parts, artist)
		}
		if album := strings.TrimSpace(item.Album); album != "" {
			parts = append(parts, album)
		}
		return strings.Join(parts, " · ")
	default:
		return ""
	}
}

func mediaDurationSeconds(item mediaItem, src mediaSource) float64 {
	ticks := int64(0)
	if src.RunTimeTicks != nil && *src.RunTimeTicks > 0 {
		ticks = *src.RunTimeTicks
	} else if item.RunTimeTicks != nil && *item.RunTimeTicks > 0 {
		ticks = *item.RunTimeTicks
	}
	if ticks <= 0 {
		return 0
	}
	return float64(ticks) / 10000000.0
}

func formatMediaBytes(size int64) string {
	if size <= 0 {
		return ""
	}
	const gib = 1024 * 1024 * 1024
	const mib = 1024 * 1024
	switch {
	case size >= gib:
		return fmt.Sprintf("%.1f GB", float64(size)/gib)
	case size >= mib:
		return fmt.Sprintf("%.1f MB", float64(size)/mib)
	default:
		return fmt.Sprintf("%d KB", size/1024)
	}
}

func mediaSourceResolution(src mediaSource) string {
	height := 0
	for _, st := range src.MediaStreams {
		if strings.EqualFold(st.Type, "Video") && st.Height > height {
			height = st.Height
		}
	}
	switch {
	case height >= 2160:
		return "4K"
	case height >= 1440:
		return "1440p"
	case height >= 1080:
		return "1080p"
	case height >= 720:
		return "720p"
	case height > 0:
		return fmt.Sprintf("%dp", height)
	default:
		return ""
	}
}

func mediaSourceContainer(item mediaItem, src mediaSource) string {
	container := strings.TrimSpace(src.Container)
	if container == "" {
		container = strings.TrimSpace(item.Container)
	}
	if i := strings.Index(container, ","); i >= 0 {
		container = container[:i]
	}
	container = strings.ToLower(strings.TrimSpace(container))
	if len(container) > 16 {
		container = ""
	}
	return container
}

func mediaVersionSuffix(src mediaSource, index int) string {
	parts := []string{}
	if res := mediaSourceResolution(src); res != "" {
		parts = append(parts, res)
	}
	if size := formatMediaBytes(src.Size); size != "" {
		parts = append(parts, size)
	}
	if len(parts) == 0 {
		if name := strings.TrimSpace(src.Name); name != "" {
			parts = append(parts, name)
		} else {
			parts = append(parts, fmt.Sprintf("版本 %d", index+1))
		}
	}
	return " (" + strings.Join(parts, ", ") + ")"
}

func mediaEntriesFromItem(item mediaItem, parentPath string) []Entry {
	if itemID := strings.TrimSpace(item.ID); !validMediaID(itemID) {
		return nil
	}
	if itemType, ok := mediaItemDirType(item); ok {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = itemType
		}
		return []Entry{{
			Name:         name,
			Path:         ChildPath(parentPath, item.ID),
			IsDir:        true,
			ItemType:     itemType,
			HasThumbnail: mediaItemHasThumbnail(item, false),
		}}
	}
	mediaType, itemType, ok := mediaItemPlayableType(item)
	if !ok {
		return nil
	}
	sources := item.MediaSources
	if len(sources) == 0 {
		sources = []mediaSource{{}}
	}
	multi := len(sources) > 1
	baseName := mediaDisplayName(item)
	displayPath := mediaDisplayPath(item)
	artist := ""
	album := ""
	if mediaType == "audio" {
		artist = mediaArtistLabel(item)
		album = strings.TrimSpace(item.Album)
	}
	hasThumb := mediaItemHasThumbnail(item, true)
	out := make([]Entry, 0, len(sources))
	for idx, src := range sources {
		sourceID := strings.TrimSpace(src.ID)
		seg := mediaPathSegment(item.ID, mediaType, sourceID)
		name := baseName
		if multi {
			name += mediaVersionSuffix(src, idx)
		}
		entry := Entry{
			Name:         name,
			Path:         ChildPath(parentPath, seg),
			IsDir:        false,
			Size:         src.Size,
			MediaType:    mediaType,
			ItemType:     itemType,
			HasThumbnail: hasThumb,
			DisplayPath:  displayPath,
			Artist:       artist,
			Album:        album,
			Duration:     mediaDurationSeconds(item, src),
			Container:    mediaSourceContainer(item, src),
		}
		out = append(out, entry)
	}
	return out
}

func mediaSearchIncludeTypes(category string) string {
	if category == "listen" {
		return "Audio"
	}
	return "Movie,Episode,Video,MusicVideo"
}

// Breadcrumbs resolves human-readable labels for a media-server directory path.
func (s *Service) Breadcrumbs(ctx context.Context, cfg Config, dir string) ([]Breadcrumb, error) {
	if cfg.Kind == KindFnos {
		return s.fnosBreadcrumbs(ctx, cfg, dir)
	}
	if !IsMediaServer(cfg.Kind) {
		return nil, nil
	}
	return s.mediaBreadcrumbs(ctx, cfg, dir)
}

// SearchMedia searches playable media across all libraries of an Emby/Jellyfin
// connection. It returns the requested page plus whether more results exist.
func (s *Service) SearchMedia(ctx context.Context, cfg Config, query, category string, offset, limit int) ([]Entry, bool, error) {
	if cfg.Kind == KindFnos {
		return s.fnosSearchMedia(ctx, cfg, query, category, offset, limit)
	}
	if !IsMediaServer(cfg.Kind) {
		return nil, false, ErrInvalidConfig
	}
	sess, err := s.mediaAuth(ctx, cfg)
	if err != nil {
		return nil, false, err
	}
	const maxResults = 200
	collect := make([]Entry, 0, 64)
	seen := make(map[string]bool)
	addEntries := func(items []mediaItem) {
		for _, item := range items {
			for _, entry := range mediaEntriesFromItem(item, "") {
				if entry.IsDir || entry.MediaType == "" || seen[entry.Path] {
					continue
				}
				seen[entry.Path] = true
				collect = append(collect, entry)
				if len(collect) >= maxResults {
					return
				}
			}
			if len(collect) >= maxResults {
				return
			}
		}
	}
	direct, err := s.fetchMediaItems(ctx, cfg, sess, "", query, true, 0, maxResults, mediaSearchIncludeTypes(category))
	if err != nil {
		return nil, false, err
	}
	addEntries(direct.Items)
	if category == "listen" && len(collect) < maxResults {
		containers, err := s.fetchMediaItems(ctx, cfg, sess, "", query, true, 0, 5, "MusicAlbum,MusicArtist")
		if err == nil {
			count := 0
			for _, container := range containers.Items {
				if count >= 5 || len(collect) >= maxResults {
					break
				}
				id := strings.TrimSpace(container.ID)
				if !validMediaID(id) {
					continue
				}
				count++
				tracks, trackErr := s.fetchMediaItems(ctx, cfg, sess, id, "", true, 0, 50, "Audio")
				if trackErr != nil {
					continue
				}
				addEntries(tracks.Items)
			}
		}
	}
	if len(collect) > maxResults {
		collect = collect[:maxResults]
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= len(collect) {
		return []Entry{}, false, nil
	}
	end := offset + limit
	if end > len(collect) {
		end = len(collect)
	}
	page := collect[offset:end]
	hasMore := end < len(collect)
	return page, hasMore, nil
}

func mediaStreamURL(cfg Config, itemID, mediaType, sourceID, rangeHeader string, transcode bool) (string, error) {
	apiPath := "/Audio/" + url.PathEscape(itemID) + "/stream"
	if mediaType == "vod" {
		apiPath = "/Videos/" + url.PathEscape(itemID) + "/stream"
	}
	q := url.Values{}
	q.Set("DeviceId", mediaServerDeviceID)
	if sourceID != "" {
		q.Set("MediaSourceId", sourceID)
	}
	if mediaType == "vod" && transcode {
		q.Set("static", "false")
		q.Set("VideoCodec", "h264")
		q.Set("AudioCodec", "aac")
		q.Set("MaxWidth", "1920")
		q.Set("MaxHeight", "1080")
		q.Set("VideoBitrate", "8000000")
		q.Set("AudioBitrate", "192000")
	} else if mediaType == "audio" && transcode {
		apiPath = "/Audio/" + url.PathEscape(itemID) + "/stream.mp3"
		q.Set("static", "false")
		q.Set("AudioCodec", "mp3")
		q.Set("MaxStreamingBitrate", "192000")
	} else {
		q.Set("static", "true")
	}
	return mediaServerURL(cfg, apiPath, q)
}

func (s *Service) openMediaServer(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	itemID, mediaType, sourceID, ok := ParseMediaServerPath(rel)
	if !ok {
		return nil, ErrInvalidConfig
	}
	target, err := mediaStreamURL(cfg, itemID, mediaType, sourceID, rangeHeader, false)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{"Accept": "*/*"}
	if rangeHeader != "" {
		headers["Range"] = rangeHeader
	}
	res, err := s.mediaRaw(ctx, cfg, http.MethodGet, target, nil, headers)
	if err != nil {
		return nil, err
	}
	if res.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return streamFromResponse(res), nil
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		_ = res.Body.Close()
		return nil, err
	}
	return streamFromResponse(res), nil
}

// OpenMediaAudioTranscode streams an audio item transcoded to MP3 for browsers
// that cannot play the original audio codec/container.
func (s *Service) OpenMediaAudioTranscode(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	if cfg.Kind == KindFnos {
		_, mediaType, ok := ParseFnosPlayablePath(rel)
		if !ok || mediaType != "audio" {
			return nil, ErrInvalidConfig
		}
		return s.Open(ctx, cfg, rel, rangeHeader)
	}
	itemID, mediaType, sourceID, ok := ParseMediaServerPath(rel)
	if !ok || mediaType != "audio" {
		return nil, ErrInvalidConfig
	}
	target, err := mediaStreamURL(cfg, itemID, mediaType, sourceID, rangeHeader, true)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{"Accept": "*/*"}
	if rangeHeader != "" {
		headers["Range"] = rangeHeader
	}
	res, err := s.mediaRaw(ctx, cfg, http.MethodGet, target, nil, headers)
	if err != nil {
		return nil, err
	}
	if res.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return streamFromResponse(res), nil
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		_ = res.Body.Close()
		return nil, err
	}
	return streamFromResponse(res), nil
}

func mediaRandomSessionID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func mediaHLSFallbackURL(cfg Config, itemID, sourceID string) (string, error) {
	q := url.Values{}
	if sourceID != "" {
		q.Set("MediaSourceId", sourceID)
	}
	q.Set("VideoCodec", "h264")
	q.Set("AudioCodec", "aac")
	q.Set("VideoBitrate", "8000000")
	q.Set("AudioBitrate", "192000")
	q.Set("MaxWidth", "1920")
	q.Set("MaxHeight", "1080")
	q.Set("TranscodingProtocol", "hls")
	q.Set("TranscodingContainer", "ts")
	q.Set("SegmentContainer", "ts")
	q.Set("MinSegments", "1")
	q.Set("BreakOnNonKeyFrames", "true")
	q.Set("DeviceId", mediaServerDeviceID)
	q.Set("PlaySessionId", mediaRandomSessionID())
	return mediaServerURL(cfg, "/Videos/"+url.PathEscape(itemID)+"/master.m3u8", q)
}

func mediaPlaybackInfoURL(ctx context.Context, s *Service, cfg Config, sess mediaSession, itemID, sourceID string) (string, error) {
	body := map[string]any{
		"UserId":              sess.userID,
		"MediaSourceId":       sourceID,
		"EnableDirectPlay":    false,
		"EnableDirectStream":  false,
		"EnableTranscoding":   true,
		"MaxStreamingBitrate": 12000000,
		"AutoOpenLiveStream":  false,
		"DeviceProfile": map[string]any{
			"Name":                "ShareTheFun",
			"MaxStreamingBitrate": 12000000,
			"DirectPlayProfiles":  []any{},
			"TranscodingProfiles": []any{
				map[string]any{
					"Container":                 "ts",
					"Type":                      "Video",
					"VideoCodec":                "h264",
					"AudioCodec":                "aac",
					"Protocol":                  "hls",
					"Context":                   "Streaming",
					"MaxAudioChannels":          "2",
					"MinSegments":               1,
					"BreakOnNonKeyFrames":       true,
					"MaxWidth":                  1920,
					"MaxHeight":                 1080,
					"EnableSubtitlesInManifest": false,
				},
			},
			"ContainerProfiles": []any{},
			"CodecProfiles":     []any{},
			"SubtitleProfiles":  []any{},
		},
	}
	q := url.Values{}
	if cfg.Kind == KindJellyfin {
		q.Set("userId", sess.userID)
	} else {
		q.Set("UserId", sess.userID)
	}
	apiPath := "/Items/" + url.PathEscape(itemID) + "/PlaybackInfo"
	raw, _ := json.Marshal(body)
	u, err := mediaServerURL(cfg, apiPath, q)
	if err != nil {
		return "", err
	}
	res, err := s.mediaRaw(ctx, cfg, http.MethodPost, u, raw, map[string]string{"Accept": "application/json"})
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		return "", err
	}
	var out struct {
		MediaSources  []mediaSource `json:"MediaSources"`
		PlaySessionID string        `json:"PlaySessionId"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return "", fmt.Errorf("%w: 播放信息无法解析", ErrUpstream)
	}
	for _, src := range out.MediaSources {
		if sourceID != "" && src.ID != "" && !strings.EqualFold(src.ID, sourceID) {
			continue
		}
		if strings.TrimSpace(src.TranscodingURL) != "" {
			base, err := mediaServerBase(cfg)
			if err == nil {
				ref, err := url.Parse(src.TranscodingURL)
				if err == nil {
					abs := base.ResolveReference(ref)
					if sameMediaOrigin(abs, base) {
						q := abs.Query()
						if q.Get("MaxWidth") == "" {
							q.Set("MaxWidth", "1920")
						}
						if q.Get("MaxHeight") == "" {
							q.Set("MaxHeight", "1080")
						}
						if q.Get("VideoCodec") == "" {
							q.Set("VideoCodec", "h264")
						}
						if q.Get("AudioCodec") == "" {
							q.Set("AudioCodec", "aac")
						}
						abs.RawQuery = q.Encode()
						return abs.String(), nil
					}
				}
			}
		}
	}
	return "", ErrNotFound
}

// OpenHLSMaster obtains an HLS master playlist for an Emby/Jellyfin video item,
// preferring PlaybackInfo and falling back to constructing the transcode URL.
func (s *Service) OpenHLSMaster(ctx context.Context, cfg Config, rel string) (*MediaPlaylist, error) {
	if cfg.Kind == KindFnos {
		return nil, ErrInvalidConfig
	}
	itemID, mediaType, sourceID, ok := ParseMediaServerPath(rel)
	if !ok || mediaType != "vod" {
		return nil, ErrInvalidConfig
	}
	sess, err := s.mediaAuth(ctx, cfg)
	if err != nil {
		return nil, err
	}
	target := ""
	if u, err := mediaPlaybackInfoURL(ctx, s, cfg, sess, itemID, sourceID); err == nil && u != "" {
		target = u
	}
	if target == "" {
		target, err = mediaHLSFallbackURL(cfg, itemID, sourceID)
		if err != nil {
			return nil, err
		}
	}
	headers := map[string]string{"Accept": "application/vnd.apple.mpegurl, application/x-mpegURL, */*"}
	res, err := s.mediaRaw(ctx, cfg, http.MethodGet, target, nil, headers)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if err := mediaStatusError(res.StatusCode); err != nil {
		return nil, err
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, mediaMaxPlaylist))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	contentType := strings.TrimSpace(res.Header.Get("Content-Type"))
	if !looksLikeMediaPlaylist(contentType, target, body) {
		return nil, fmt.Errorf("%w: 媒体服务器未返回 HLS 播放列表", ErrUpstream)
	}
	base := res.Request.URL
	if base == nil {
		base, _ = url.Parse(target)
	}
	return &MediaPlaylist{Body: body, ContentType: contentType, BaseURL: base}, nil
}

func looksLikeMediaPlaylist(contentType, target string, body []byte) bool {
	ct := strings.ToLower(contentType)
	if strings.Contains(ct, "mpegurl") || strings.Contains(ct, "m3u8") {
		return true
	}
	trimmed := strings.TrimSpace(string(body))
	if strings.HasPrefix(trimmed, "#EXTM3U") {
		return true
	}
	if u, err := url.Parse(target); err == nil {
		lp := strings.ToLower(u.Path)
		return strings.HasSuffix(lp, ".m3u8") || strings.HasSuffix(lp, ".m3u")
	}
	return false
}

// CleanMediaTargetURL returns a copy of u with media-server auth query
// parameters removed so it can be safely exposed to browser HLS requests.
func CleanMediaTargetURL(u *url.URL) string {
	if u == nil {
		return ""
	}
	return stripMediaAuthQuery(u).String()
}

// MediaTargetURL validates and cleans an upstream media-server asset URL.
func MediaTargetURL(cfg Config, raw string) (string, bool) {
	target, err := ValidateMediaHLSAssetURL(cfg, raw)
	if err != nil {
		return "", false
	}
	return target.String(), true
}

func stripMediaAuthQuery(u *url.URL) *url.URL {
	clone := *u
	vals := clone.Query()
	for key := range vals {
		switch strings.ToLower(key) {
		case "api_key", "apikey", "x-emby-token", "api-key":
			vals.Del(key)
		}
	}
	clone.RawQuery = vals.Encode()
	clone.Fragment = ""
	return &clone
}

// ValidateMediaHLSAssetURL resolves a proxied upstream asset URL and verifies
// it belongs to the configured media server origin.
func ValidateMediaHLSAssetURL(cfg Config, raw string) (*url.URL, error) {
	if cfg.Kind == KindFnos {
		return nil, ErrInvalidConfig
	}
	base, err := mediaServerBase(cfg)
	if err != nil {
		return nil, err
	}
	target, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || target == nil || target.Scheme == "" || target.Host == "" {
		return nil, ErrInvalidConfig
	}
	clean := stripMediaAuthQuery(target)
	if (clean.Scheme != "http" && clean.Scheme != "https") || !sameMediaOrigin(clean, base) {
		return nil, ErrInvalidConfig
	}
	return clean, nil
}

// OpenHLSAsset proxies an HLS playlist or segment URL belonging to the media
// server. Playlists are returned parsed for rewriting; other responses streamed.
func (s *Service) OpenHLSAsset(ctx context.Context, cfg Config, rawTarget, rangeHeader string) (*MediaAsset, error) {
	target, err := ValidateMediaHLSAssetURL(cfg, rawTarget)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{"Accept": "*/*"}
	if rangeHeader != "" {
		headers["Range"] = rangeHeader
	}
	res, err := s.mediaRaw(ctx, cfg, http.MethodGet, target.String(), nil, headers)
	if err != nil {
		return nil, err
	}
	if res.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		st := streamFromResponse(res)
		return &MediaAsset{Stream: st, ContentType: st.ContentType}, nil
	}
	if err := mediaStatusError(res.StatusCode); err != nil {
		_ = res.Body.Close()
		return nil, err
	}
	contentType := strings.TrimSpace(res.Header.Get("Content-Type"))
	lowerPath := strings.ToLower(target.Path)
	isPlaylist := strings.Contains(strings.ToLower(contentType), "mpegurl") ||
		strings.Contains(strings.ToLower(contentType), "m3u8") ||
		strings.HasSuffix(lowerPath, ".m3u8") || strings.HasSuffix(lowerPath, ".m3u")
	if isPlaylist {
		body, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxPlaylist))
		_ = res.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("%w: %v", ErrUpstream, readErr)
		}
		base := res.Request.URL
		if base == nil {
			base = target
		}
		return &MediaAsset{
			Playlist:    &MediaPlaylist{Body: body, ContentType: contentType, BaseURL: base},
			ContentType: contentType,
		}, nil
	}
	st := streamFromResponse(res)
	return &MediaAsset{Stream: st, ContentType: st.ContentType}, nil
}

// RewriteMediaPlaylist rewrites playlist segment/key/variant URIs using rewrite.
func RewriteMediaPlaylist(body []byte, base *url.URL, rewrite func(*url.URL) string) []byte {
	normalized := strings.ReplaceAll(string(body), "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	uriRe := regexp.MustCompile(`URI="([^"]+)"`)
	rewriteRef := func(ref string) string {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			return ref
		}
		u, err := url.Parse(ref)
		if err != nil {
			return ref
		}
		if u.Scheme != "" && u.Scheme != "http" && u.Scheme != "https" {
			return ref
		}
		abs := u
		if base != nil {
			abs = base.ResolveReference(u)
		}
		if abs.Scheme != "http" && abs.Scheme != "https" {
			return ref
		}
		return rewrite(abs)
	}
	for i, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			lines[i] = ""
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			lines[i] = uriRe.ReplaceAllStringFunc(line, func(match string) string {
				sub := uriRe.FindStringSubmatch(match)
				if len(sub) != 2 {
					return match
				}
				return `URI="` + rewriteRef(sub[1]) + `"`
			})
			continue
		}
		lines[i] = rewriteRef(trimmed)
	}
	return []byte(strings.Join(lines, "\n"))
}

// FetchImage downloads a small cover image for an Emby/Jellyfin item.
func (s *Service) FetchImage(ctx context.Context, cfg Config, rel string, maxWidth int) ([]byte, string, error) {
	if cfg.Kind == KindFnos {
		return s.fnosFetchImage(ctx, cfg, rel, maxWidth)
	}
	if !IsMediaServer(cfg.Kind) {
		return nil, "", ErrInvalidConfig
	}
	rel = strings.Trim(rel, "/")
	if rel == "" {
		return nil, "", ErrNotFound
	}
	segments := strings.Split(rel, "/")
	last := strings.SplitN(segments[len(segments)-1], "~", 2)[0]
	if !validMediaID(last) {
		return nil, "", ErrInvalidConfig
	}
	if maxWidth <= 0 || maxWidth > 640 {
		maxWidth = 160
	}
	sess, err := s.mediaAuth(ctx, cfg)
	if err != nil {
		return nil, "", err
	}
	candidates := []string{last}
	_, mediaType, _, parsed := ParseMediaServerPath(rel)
	if parsed && mediaType == "audio" {
		if len(segments) >= 2 {
			parent := strings.SplitN(segments[len(segments)-2], "~", 2)[0]
			if validMediaID(parent) && parent != last {
				candidates = append(candidates, parent)
			}
		}
		if item, itemErr := s.mediaItemByID(ctx, cfg, sess, last); itemErr == nil && validMediaID(strings.TrimSpace(item.AlbumID)) {
			albumID := strings.TrimSpace(item.AlbumID)
			found := false
			for _, c := range candidates {
				if c == albumID {
					found = true
				}
			}
			if !found {
				candidates = append(candidates, albumID)
			}
		}
	}
	var lastErr error = ErrNotFound
	for _, id := range candidates {
		q := url.Values{}
		q.Set("maxWidth", strconv.Itoa(maxWidth))
		q.Set("quality", "85")
		u, err := mediaServerURL(cfg, "/Items/"+url.PathEscape(id)+"/Images/Primary", q)
		if err != nil {
			return nil, "", err
		}
		res, err := s.mediaRaw(ctx, cfg, http.MethodGet, u, nil, map[string]string{"Accept": "image/*"})
		if err != nil {
			lastErr = err
			continue
		}
		if res.StatusCode == http.StatusNotFound {
			_ = res.Body.Close()
			lastErr = ErrNotFound
			continue
		}
		if err := mediaStatusError(res.StatusCode); err != nil {
			_ = res.Body.Close()
			lastErr = err
			continue
		}
		ct := strings.TrimSpace(res.Header.Get("Content-Type"))
		if !strings.HasPrefix(strings.ToLower(ct), "image/") {
			_ = res.Body.Close()
			lastErr = ErrNotFound
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxImageBytes))
		_ = res.Body.Close()
		if readErr != nil {
			lastErr = fmt.Errorf("%w: %v", ErrUpstream, readErr)
			continue
		}
		return body, ct, nil
	}
	if lastErr == nil {
		lastErr = ErrNotFound
	}
	return nil, "", lastErr
}

type mediaLyricLine struct {
	Text  string `json:"Text"`
	Start *int64 `json:"Start"`
}

type mediaLyricResponse struct {
	Lyrics []mediaLyricLine `json:"Lyrics"`
}

func mediaLyricsToLRC(lines []mediaLyricLine) string {
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		text := strings.TrimSpace(line.Text)
		if text == "" {
			continue
		}
		sec := 0.0
		if line.Start != nil && *line.Start > 0 {
			sec = float64(*line.Start) / 10000000.0
		}
		min := int(math.Floor(sec / 60))
		rem := sec - float64(min*60)
		out = append(out, fmt.Sprintf("[%02d:%05.2f]%s", min, rem, text))
	}
	return strings.Join(out, "\n")
}

// FetchLyrics retrieves synced/unsynced lyrics from a media server as LRC text.
// A missing lyrics resource returns an empty string without error.
func (s *Service) FetchLyrics(ctx context.Context, cfg Config, rel string) (string, error) {
	if cfg.Kind == KindFnos {
		return "", ErrNotFound
	}
	if !IsMediaServer(cfg.Kind) {
		return "", ErrInvalidConfig
	}
	itemID, mediaType, _, ok := ParseMediaServerPath(rel)
	if !ok || mediaType != "audio" {
		return "", ErrInvalidConfig
	}
	for _, apiPath := range []string{
		"/Audio/" + url.PathEscape(itemID) + "/Lyrics",
		"/Items/" + url.PathEscape(itemID) + "/Lyrics",
	} {
		u, err := mediaServerURL(cfg, apiPath, nil)
		if err != nil {
			return "", err
		}
		res, reqErr := s.mediaRaw(ctx, cfg, http.MethodGet, u, nil, map[string]string{"Accept": "application/json"})
		if reqErr != nil {
			return "", reqErr
		}
		body, readErr := io.ReadAll(io.LimitReader(res.Body, mediaMaxJSONBytes))
		_ = res.Body.Close()
		if readErr != nil {
			return "", fmt.Errorf("%w: %v", ErrUpstream, readErr)
		}
		if res.StatusCode == http.StatusNotFound {
			continue
		}
		if err := mediaStatusError(res.StatusCode); err != nil {
			return "", err
		}
		var parsed mediaLyricResponse
		if err := json.Unmarshal(body, &parsed); err == nil && len(parsed.Lyrics) > 0 {
			return mediaLyricsToLRC(parsed.Lyrics), nil
		}
		// Some servers/versions return an LRC string or a plain text body.
		trimmed := strings.TrimSpace(string(body))
		if trimmed != "" && !strings.HasPrefix(trimmed, "<") && !strings.HasPrefix(trimmed, "{") {
			return trimmed, nil
		}
		return "", nil
	}
	return "", nil
}
