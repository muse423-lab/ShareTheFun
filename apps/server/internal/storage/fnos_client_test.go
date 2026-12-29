package storage

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func mockFnosConfig(endpoint string) Config {
	return Config{
		Kind:     KindFnos,
		Endpoint: endpoint,
		Credentials: Credentials{
			Username: mockFnosUser,
			Password: mockFnosPass,
		},
	}
}

func TestFnosSignatureAndQueryHash(t *testing.T) {
	q := url.Values{}
	q.Set("q", "hello world")
	q.Add("a", "1")
	sum := md5.Sum([]byte("a=1&q=hello world"))
	wantQuery := hex.EncodeToString(sum[:])
	if got := fnosQueryHash(q); got != wantQuery {
		t.Fatalf("fnosQueryHash = %s, want %s", got, wantQuery)
	}
	emptySum := md5.Sum(nil)
	if got := fnosQueryHash(nil); got != hex.EncodeToString(emptySum[:]) {
		t.Fatalf("empty query hash = %s", got)
	}

	path := "/v/api/v1/mediadb/list"
	nonce := "abc123"
	ts := "1700000000000"
	hash := fnosMD5Hex(nil)
	raw := fnosSignSalt + "_" + path + "_" + nonce + "_" + ts + "_" + hash + "_" + fnosVideoAPIKey
	signSum := md5.Sum([]byte(raw))
	wantSign := hex.EncodeToString(signSum[:])
	if got := fnosSignPayload(fnosVideoAPIKey, path, nonce, ts, hash); got != wantSign {
		t.Fatalf("fnosSignPayload = %s, want %s", got, wantSign)
	}
	body := []byte(`{"item_guid":"abc"}`)
	bodySum := md5.Sum(body)
	if got := fnosBodyHash(body); got != hex.EncodeToString(bodySum[:]) {
		t.Fatalf("fnosBodyHash = %s", got)
	}
	if n := fnosNonce(); len(n) != 6 {
		t.Fatalf("nonce length = %d", len(n))
	}
}

func TestFnosPathHelpers(t *testing.T) {
	guid, mediaType, ok := ParseFnosPlayablePath("vplay/movie-1")
	if !ok || guid != "movie-1" || mediaType != "vod" {
		t.Fatalf("vplay parse = %q %q %v", guid, mediaType, ok)
	}
	guid, mediaType, ok = ParseFnosPlayablePath("mtrack/track-1")
	if !ok || guid != "track-1" || mediaType != "audio" {
		t.Fatalf("mtrack parse = %q %q %v", guid, mediaType, ok)
	}
	for _, bad := range []string{
		"vlib/lib-1", "vdir/lib-1/series-1", "mroot/songs", "malbum/a",
		"vplay/a/b", "vplay/bad$id", "mtrack/", "../vplay/movie-1",
	} {
		if _, _, ok := ParseFnosPlayablePath(bad); ok {
			t.Fatalf("ParseFnosPlayablePath(%q) unexpectedly ok", bad)
		}
	}
	if !MediaTypeMatchesKind(KindFnos, "vod", "vplay/movie-1") ||
		!MediaTypeMatchesKind(KindFnos, "audio", "mtrack/track-1") ||
		MediaTypeMatchesKind(KindFnos, "audio", "vplay/movie-1") ||
		MediaTypeMatchesKind(KindFnos, "lyric", "mtrack/track-1") ||
		MediaTypeMatchesKind(KindFnos, "vod", "vdir/lib-1/dir-1") {
		t.Fatal("MediaTypeMatchesKind fnos mismatch")
	}
	seg := fnosEncodeGUID("guid/with space")
	if !strings.HasPrefix(seg, "~") {
		t.Fatalf("unsafe guid segment = %q", seg)
	}
	decoded, ok := fnosDecodeGUID(seg)
	if !ok || decoded != "guid/with space" {
		t.Fatalf("decode guid = %q %v", decoded, ok)
	}
	if g, mt, ok := ParseFnosPlayablePath("vplay/" + seg); !ok || g != "guid/with space" || mt != "vod" {
		t.Fatalf("encoded guid parse = %q %q %v", g, mt, ok)
	}
}

func TestFnosAuthHeadersLoginAndNoSensitiveLogs(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL + "/")
	if err := svc.Test(context.Background(), cfg); err != nil {
		t.Fatalf("Test: %v", err)
	}
	videoLogins, musicLogins, _, _ := mock.counts()
	if videoLogins != 1 || musicLogins != 1 {
		t.Fatalf("login counts = %d/%d, want 1/1", videoLogins, musicLogins)
	}
	mock.mu.Lock()
	sawSHA := mock.sawSHA256Password
	sawPlain := mock.sawPlainPassword
	sawDevice := mock.sawDeviceID
	sawTrim := mock.sawVideoTrim
	videoAuth := mock.sawVideoAuthHeader
	musicAuth := mock.sawMusicAuthHeader
	musicCookie := mock.sawMusicCookie
	mock.mu.Unlock()
	if !sawSHA || sawPlain {
		t.Fatalf("password transport: sha256=%v plaintext=%v", sawSHA, sawPlain)
	}
	if !sawDevice || !sawTrim {
		t.Fatalf("missing deviceId=%v or trim headers=%v", sawDevice, sawTrim)
	}
	if videoAuth != "v-token-1" || musicAuth != "m-token-1" || !musicCookie {
		t.Fatalf("auth headers video=%q music=%q cookie=%v", videoAuth, musicAuth, musicCookie)
	}

	// Requests without authx must be rejected by the mock.
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/v/api/v1/mediadb/list", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing authx status = %d, want 401", res.StatusCode)
	}

	// No write endpoints were touched.
	for _, entry := range mock.requestLog() {
		parts := strings.SplitN(entry, " ", 2)
		if len(parts) != 2 {
			t.Fatalf("bad request log entry %q", entry)
		}
		method, path := parts[0], parts[1]
		if method != http.MethodGet && method != http.MethodPost {
			t.Fatalf("unexpected method %s %s", method, path)
		}
		if method == http.MethodPost {
			switch path {
			case "/v/api/v2/user/loginByPassword",
				"/music/api/v1/user/password-login",
				"/v/api/v1/item/list",
				"/v/api/v1/play/info":
			default:
				t.Fatalf("unexpected POST endpoint %s", path)
			}
		}
	}
}

func TestFnosConnectionTestBothSides(t *testing.T) {
	t.Run("both valid and session reused", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		if err := svc.Test(context.Background(), cfg); err != nil {
			t.Fatalf("Test: %v", err)
		}
		if err := svc.Test(context.Background(), cfg); err != nil {
			t.Fatalf("second Test: %v", err)
		}
		v, m, _, _ := mock.counts()
		if v != 1 || m != 1 {
			t.Fatalf("login counts = %d/%d, want 1/1", v, m)
		}
	})

	t.Run("only video unavailable", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setVideoUnavailable(true)
		err := New().Test(context.Background(), mockFnosConfig(srv.URL))
		var fe *FnosTestError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want *FnosTestError", err)
		}
		msg := fe.Message()
		if !strings.Contains(msg, "飞牛影视") || strings.Contains(msg, "飞牛音乐") {
			t.Fatalf("message = %q", msg)
		}
		assertNoSecrets(t, msg, "SECRET-TOKEN", mockFnosPass, "v-token", "m-token", "authx")
	})

	t.Run("only music unavailable", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setMusicUnavailable(true)
		err := New().Test(context.Background(), mockFnosConfig(srv.URL))
		var fe *FnosTestError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want *FnosTestError", err)
		}
		msg := fe.Message()
		if !strings.Contains(msg, "飞牛音乐") || strings.Contains(msg, "飞牛影视") {
			t.Fatalf("message = %q", msg)
		}
		assertNoSecrets(t, msg, "SECRET-TOKEN", mockFnosPass, "v-token", "m-token", "authx")
	})

	t.Run("wrong credentials both sides", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		cfg := mockFnosConfig(srv.URL)
		cfg.Credentials.Password = "mock-wrong-pass"
		err := New().Test(context.Background(), cfg)
		var fe *FnosTestError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want *FnosTestError", err)
		}
		msg := fe.Message()
		if !strings.Contains(msg, "账号或密码不正确") || !strings.Contains(msg, "飞牛影视") || !strings.Contains(msg, "飞牛音乐") {
			t.Fatalf("message = %q", msg)
		}
		assertNoSecrets(t, msg, "SECRET-TOKEN", "mock-wrong-pass", mockFnosPass, "v-token", "m-token")
		mock.mu.Lock()
		sawPlain := mock.sawPlainPassword
		mock.mu.Unlock()
		if sawPlain {
			t.Fatal("plaintext password was sent upstream")
		}
	})

	t.Run("network unreachable", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		endpoint := srv.URL
		srv.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		err := New().Test(ctx, mockFnosConfig(endpoint))
		if err == nil || !strings.Contains(err.Error(), "无法连接飞牛服务") {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("timeout", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setVideoDelay(300 * time.Millisecond)
		mock.setMusicDelay(300 * time.Millisecond)
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()
		err := New().Test(ctx, mockFnosConfig(srv.URL))
		if err == nil || !strings.Contains(err.Error(), "连接飞牛服务超时") {
			t.Fatalf("err = %v", err)
		}
		assertNoSecrets(t, err.Error(), "SECRET-TOKEN", mockFnosPass, "authx")
	})
}

func assertNoSecrets(t *testing.T, text string, secrets ...string) {
	t.Helper()
	for _, secret := range secrets {
		if secret != "" && strings.Contains(text, secret) {
			t.Fatalf("sensitive value %q leaked in %q", secret, text)
		}
	}
}

func TestFnosSessionCacheReuseAndRelogin(t *testing.T) {
	t.Run("sessions cached per side and relogin once on expiry", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		ctx := context.Background()
		if _, err := svc.ListCategory(ctx, cfg, "", "watch"); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.ListCategory(ctx, cfg, "", "watch"); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen"); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen"); err != nil {
			t.Fatal(err)
		}
		vl, ml, _, _ := mock.counts()
		if vl != 1 || ml != 1 {
			t.Fatalf("login counts = %d/%d, want 1/1", vl, ml)
		}

		mock.expireVideoToken()
		if _, err := svc.ListCategory(ctx, cfg, "", "watch"); err != nil {
			t.Fatalf("after video expiry: %v", err)
		}
		vl, ml, _, _ = mock.counts()
		if vl != 2 || ml != 1 {
			t.Fatalf("login counts after video expiry = %d/%d, want 2/1", vl, ml)
		}

		mock.expireMusicToken()
		if _, err := svc.ListCategory(ctx, cfg, "mroot/songs", "listen"); err != nil {
			t.Fatalf("after music expiry: %v", err)
		}
		vl, ml, _, _ = mock.counts()
		if vl != 2 || ml != 2 {
			t.Fatalf("login counts after music expiry = %d/%d, want 2/2", vl, ml)
		}
	})

	t.Run("business auth code triggers relogin once", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		if _, err := svc.ListCategory(context.Background(), cfg, "", "watch"); err != nil {
			t.Fatal(err)
		}
		mock.setVideoBizAuthCode(true)
		mock.expireVideoToken()
		if _, err := svc.ListCategory(context.Background(), cfg, "", "watch"); err != nil {
			t.Fatalf("relogin after business auth code: %v", err)
		}
		vl, _, _, _ := mock.counts()
		if vl != 2 {
			t.Fatalf("video login count = %d, want 2", vl)
		}
	})

	t.Run("persistent auth failure stops after one relogin http 401", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setVideoRejectAll(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		_, err := svc.ListCategory(context.Background(), cfg, "", "watch")
		if !errors.Is(err, ErrPermission) {
			t.Fatalf("err = %v, want ErrPermission", err)
		}
		vl, _, vb, _ := mock.counts()
		if vl != 2 || vb != 2 {
			t.Fatalf("logins=%d business=%d, want 2/2", vl, vb)
		}
		assertNoSecrets(t, err.Error(), "SECRET-TOKEN", mockFnosPass, "authx")
	})

	t.Run("persistent auth failure stops after one relogin business code", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		mock.setMusicRejectAll(true)
		mock.setMusicBizAuthCode(true)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		_, err := svc.ListCategory(context.Background(), cfg, "mroot/songs", "listen")
		if !errors.Is(err, ErrPermission) {
			t.Fatalf("err = %v, want ErrPermission", err)
		}
		_, ml, _, mb := mock.counts()
		if ml != 2 || mb != 2 {
			t.Fatalf("logins=%d business=%d, want 2/2", ml, mb)
		}
	})

	t.Run("password change uses new credentials and session", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg1 := mockFnosConfig(srv.URL)
		if _, err := svc.ListCategory(context.Background(), cfg1, "", "watch"); err != nil {
			t.Fatal(err)
		}
		mock.setExtraPassword("mock-pass-2")
		cfg2 := mockFnosConfig(srv.URL)
		cfg2.Credentials.Password = "mock-pass-2"
		if _, err := svc.ListCategory(context.Background(), cfg2, "", "watch"); err != nil {
			t.Fatalf("new password login: %v", err)
		}
		vl, _, _, _ := mock.counts()
		if vl != 2 {
			t.Fatalf("video login count = %d, want 2", vl)
		}
		mock.mu.Lock()
		auth := mock.sawVideoAuthHeader
		mock.mu.Unlock()
		if auth != "v-token-2" {
			t.Fatalf("auth header after password change = %q, want v-token-2", auth)
		}
	})

	t.Run("concurrent requests share a single login per side", func(t *testing.T) {
		srv, mock := newFnosMock(t)
		svc := New()
		cfg := mockFnosConfig(srv.URL)
		var wg sync.WaitGroup
		errCh := make(chan error, 20)
		for i := 0; i < 10; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := svc.ListCategory(context.Background(), cfg, "", "watch"); err != nil {
					errCh <- err
				}
			}()
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := svc.ListCategory(context.Background(), cfg, "mroot/songs", "listen"); err != nil {
					errCh <- err
				}
			}()
		}
		wg.Wait()
		close(errCh)
		for err := range errCh {
			t.Fatalf("concurrent error: %v", err)
		}
		vl, ml, _, _ := mock.counts()
		if vl != 1 || ml != 1 {
			t.Fatalf("concurrent login counts = %d/%d, want 1/1", vl, ml)
		}
	})
}

func TestFnosCachedSessionCredentialFailureClassification(t *testing.T) {
	srv, mock := newFnosMock(t)
	svc := New()
	cfg := mockFnosConfig(srv.URL)
	ctx := context.Background()

	if err := svc.Test(ctx, cfg); err != nil {
		t.Fatalf("initial Test: %v", err)
	}
	vl, ml, _, _ := mock.counts()
	if vl != 1 || ml != 1 {
		t.Fatalf("initial login counts = %d/%d, want 1/1", vl, ml)
	}

	const rotatedPassword = "rotated-mock-pass"
	mock.rotatePassword(rotatedPassword)
	before := len(mock.requestLog())

	err := svc.Test(ctx, cfg)
	if err == nil {
		t.Fatal("expected Test to fail after upstream password rotation")
	}
	var fe *FnosTestError
	if !errors.As(err, &fe) {
		t.Fatalf("err = %v, want *FnosTestError", err)
	}
	if !errors.Is(err, ErrPermission) {
		t.Fatalf("err = %v, want ErrPermission", err)
	}
	msg := fe.Message()
	if !strings.Contains(msg, "账号或密码不正确") {
		t.Fatalf("message = %q, want account/password wording", msg)
	}
	if !strings.Contains(msg, "飞牛影视") || !strings.Contains(msg, "飞牛音乐") {
		t.Fatalf("message = %q, want both failed sides", msg)
	}
	assertNoSecrets(t, msg, rotatedPassword, mockFnosPass, "v-token", "m-token", "authx")

	videoLogins, musicLogins, videoBusiness, musicBusiness := 0, 0, 0, 0
	for _, req := range mock.requestLog()[before:] {
		switch req {
		case "POST /v/api/v2/user/loginByPassword":
			videoLogins++
		case "POST /music/api/v1/user/password-login":
			musicLogins++
		case "GET /v/api/v1/mediadb/list":
			videoBusiness++
		case "GET /music/api/v1/track/list":
			musicBusiness++
		}
	}
	if videoLogins != 1 || musicLogins != 1 {
		t.Fatalf("relogin attempts = %d/%d, want 1/1", videoLogins, musicLogins)
	}
	if videoBusiness > 1 || musicBusiness > 1 {
		t.Fatalf("business attempts after rotation = %d/%d, want at most 1/1", videoBusiness, musicBusiness)
	}
	vl, ml, _, _ = mock.counts()
	if vl != 1 || ml != 1 {
		t.Fatalf("successful login counts changed = %d/%d, want 1/1", vl, ml)
	}

	// A single-side credential failure must also name the failed side and the
	// account/password cause.
	single := &FnosTestError{videoFailed: true, videoKind: fnosFailCredentials}
	singleMsg := single.Message()
	if !strings.Contains(singleMsg, "飞牛影视") || !strings.Contains(singleMsg, "账号或密码不正确") {
		t.Fatalf("single-side message = %q", singleMsg)
	}
}
