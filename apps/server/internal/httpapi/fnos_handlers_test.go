package httpapi

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bindingbox"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/storage"
)

func TestNormalizeFnosEndpoint(t *testing.T) {
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{" http://fnos.example:5666/ ", "http://fnos.example:5666", false},
		{"http://fnos.example:5666/v/", "http://fnos.example:5666", false},
		{"http://fnos.example:5666/music", "http://fnos.example:5666", false},
		{"http://fnos.example:5666/music/", "http://fnos.example:5666", false},
		{"https://fnos.example/proxy/v", "https://fnos.example/proxy", false},
		{"ftp://fnos.example", "", true},
		{"http://fnos.example:5666?a=1", "", true},
		{"http://fnos.example:5666#frag", "", true},
		{"http://user:secret-pass@fnos.example:5666", "", true},
		{"http:///no-host", "", true},
		{"", "", true},
		{"http://fnos.example/" + strings.Repeat("a", 2100), "", true},
	}
	for _, tc := range cases {
		got, err := normalizeFnosEndpoint(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("normalizeFnosEndpoint(%q) = %q, want error", tc.raw, got)
			}
			if strings.Contains(err.Error(), "secret-pass") {
				t.Fatalf("endpoint error leaked userinfo: %v", err)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("normalizeFnosEndpoint(%q) = %q, %v; want %q", tc.raw, got, err, tc.want)
		}
	}
}

func TestValidateCloudStorageRequestFnos(t *testing.T) {
	srv := &Server{bindingBox: bindingbox.New("test-binding-secret")}

	req := api.CloudStorageCreateRequest{
		Name:          " 我的飞牛 ",
		Type:          api.CloudStorageCreateRequestTypeFnos,
		Endpoint:      " http://fnos.example:5666/v/ ",
		Bucket:        strp("ignored-bucket"),
		RootPath:      strp("ignored/root"),
		PublicBaseUrl: strp("http://public.example"),
		AccessKey:     strp("ignore-ak"),
		SecretKey:     strp("ignore-sk"),
		Region:        strp("ignore-region"),
		Token:         strp("ignore-token"),
		Username:      strp(" mock-user "),
		Password:      strp("mock-pass"),
	}
	params, err := srv.validateCloudStorageRequest(req, nil)
	if err != nil {
		t.Fatalf("validate create: %v", err)
	}
	if params.Name != "我的飞牛" || params.Kind != storage.KindFnos ||
		params.Endpoint != "http://fnos.example:5666" ||
		params.Bucket != "" || params.RootPath != "" || params.PublicBaseUrl != "" {
		t.Fatalf("params = %+v", params)
	}
	cred, err := srv.decodeCloudStorageCredential(params.Credential)
	if err != nil {
		t.Fatalf("decode credential: %v", err)
	}
	if cred.Username != "mock-user" || cred.Password != "mock-pass" ||
		cred.AccessKey != "" || cred.SecretKey != "" || cred.Region != "" || cred.Token != "" {
		t.Fatalf("credential = %+v", cred)
	}
	if strings.Contains(params.Credential, "mock-pass") {
		t.Fatal("sealed credential must not contain plaintext password")
	}

	// Missing username or password on create.
	for _, mutate := range []func(*api.CloudStorageCreateRequest){
		func(r *api.CloudStorageCreateRequest) { r.Username = nil },
		func(r *api.CloudStorageCreateRequest) { r.Username = strp("   ") },
		func(r *api.CloudStorageCreateRequest) { r.Password = nil },
		func(r *api.CloudStorageCreateRequest) { r.Password = strp("") },
	} {
		r := req
		r.Name = "bad"
		mutate(&r)
		if _, err := srv.validateCloudStorageRequest(r, nil); err == nil || !strings.Contains(err.Error(), "用户名") {
			t.Fatalf("missing credential err = %v", err)
		}
	}

	// Update with empty username/password keeps stored credentials, clears unused fields.
	existing := &cloudStorageCredential{
		Username:  "old-user",
		Password:  "old-pass",
		AccessKey: "old-ak",
		SecretKey: "old-sk",
		Region:    "old-region",
		Token:     "old-token",
	}
	updateReq := api.CloudStorageCreateRequest{
		Name:          "更新飞牛",
		Type:          api.CloudStorageCreateRequestTypeFnos,
		Endpoint:      "http://fnos.example:5666",
		Bucket:        strp("x"),
		RootPath:      strp("x"),
		PublicBaseUrl: strp("http://public.example"),
		Username:      strp("   "),
		Password:      strp(""),
	}
	updateParams, err := srv.validateCloudStorageRequest(updateReq, existing)
	if err != nil {
		t.Fatalf("validate update keeping credentials: %v", err)
	}
	updateCred, err := srv.decodeCloudStorageCredential(updateParams.Credential)
	if err != nil {
		t.Fatal(err)
	}
	if updateCred.Username != "old-user" || updateCred.Password != "old-pass" ||
		updateCred.AccessKey != "" || updateCred.SecretKey != "" || updateCred.Region != "" || updateCred.Token != "" {
		t.Fatalf("update credential = %+v", updateCred)
	}

	updateReq.Username = strp("new-user")
	updateReq.Password = strp("new-pass")
	updateParams, err = srv.validateCloudStorageRequest(updateReq, existing)
	if err != nil {
		t.Fatal(err)
	}
	updateCred, _ = srv.decodeCloudStorageCredential(updateParams.Credential)
	if updateCred.Username != "new-user" || updateCred.Password != "new-pass" {
		t.Fatalf("updated credential = %+v", updateCred)
	}

	// Corrupted/missing stored credentials on update must be rejected.
	emptyExisting := &cloudStorageCredential{}
	updateReq.Username = strp("")
	updateReq.Password = strp("")
	if _, err := srv.validateCloudStorageRequest(updateReq, emptyExisting); err == nil {
		t.Fatal("expected error when both stored and provided fnos credentials are missing")
	}
}

func TestStorageErrorMessageFnosNoLeak(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":401,"msg":"bad credentials SECRET-BODY mock-pass"}`))
	}))
	defer upstream.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err := storage.New().Test(ctx, storage.Config{
		Kind:     storage.KindFnos,
		Endpoint: upstream.URL,
		Credentials: storage.Credentials{
			Username: "mock-user",
			Password: "mock-pass",
		},
	})
	if err == nil {
		t.Fatal("expected fnos test error")
	}
	srv := &Server{}
	msg := srv.storageErrorMessage(err)
	if !strings.Contains(msg, "账号或密码不正确") || !strings.Contains(msg, "飞牛影视") || !strings.Contains(msg, "飞牛音乐") {
		t.Fatalf("storageErrorMessage = %q", msg)
	}
	for _, secret := range []string{"SECRET-BODY", "mock-pass", "v-token", "m-token", "authx", "Authorization"} {
		if strings.Contains(msg, secret) {
			t.Fatalf("storageErrorMessage leaked %q: %q", secret, msg)
		}
	}
}

func runWriteUpstreamStream(t *testing.T, method string, stream *storage.Stream) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(method, "/api/v1/rooms/ABCD/files/x/stream", nil)
	writeUpstreamStream(c, stream, "vplay/movie1")
	c.Writer.WriteHeaderNow()
	return rec
}

func TestWriteUpstreamStreamContentTypeAndHead(t *testing.T) {
	t.Run("octet-stream mp4 completed from stream name", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: 200, ContentType: "application/octet-stream", Name: "clip.mp4",
			Size: 3, AcceptRanges: "bytes", Body: io.NopCloser(strings.NewReader("abc")),
		})
		if rec.Code != 200 || rec.Body.String() != "abc" {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if ct := rec.Header().Get("Content-Type"); ct != "video/mp4" {
			t.Fatalf("Content-Type = %q", ct)
		}
		if rec.Header().Get("Cache-Control") != "private, no-store" ||
			rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
			rec.Header().Get("Accept-Ranges") != "bytes" || rec.Header().Get("Content-Length") != "3" {
			t.Fatalf("headers = %v", rec.Header())
		}
	})

	t.Run("html never returned as media", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: 200, ContentType: "text/html; charset=utf-8", Name: "clip.mp4",
			Size: 3, Body: io.NopCloser(strings.NewReader("abc")),
		})
		if ct := rec.Header().Get("Content-Type"); ct != "video/mp4" {
			t.Fatalf("Content-Type = %q", ct)
		}
		rec = runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: 200, ContentType: "text/html", Name: "",
			Size: 3, Body: io.NopCloser(strings.NewReader("abc")),
		})
		if ct := rec.Header().Get("Content-Type"); ct != "application/octet-stream" {
			t.Fatalf("fallback Content-Type = %q", ct)
		}
	})

	t.Run("known media type preserved", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: 200, ContentType: "video/webm",
			Size: 3, Body: io.NopCloser(strings.NewReader("abc")),
		})
		if ct := rec.Header().Get("Content-Type"); ct != "video/webm" {
			t.Fatalf("Content-Type = %q", ct)
		}
	})

	t.Run("HEAD has no body and keeps range headers", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodHead, &storage.Stream{
			StatusCode: 206, ContentType: "application/octet-stream", Name: "clip.mp4",
			ContentRange: "bytes 0-1/10", AcceptRanges: "bytes", Size: 2,
			Body: io.NopCloser(strings.NewReader("ab")),
		})
		if rec.Code != 206 || rec.Body.Len() != 0 {
			t.Fatalf("HEAD response = %d body=%q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Type") != "video/mp4" ||
			rec.Header().Get("Content-Range") != "bytes 0-1/10" ||
			rec.Header().Get("Content-Length") != "2" ||
			rec.Header().Get("Accept-Ranges") != "bytes" {
			t.Fatalf("HEAD headers = %v", rec.Header())
		}
	})

	t.Run("416 passthrough headers", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: http.StatusRequestedRangeNotSatisfiable, ContentRange: "bytes */10",
		})
		if rec.Code != 416 || rec.Body.Len() != 0 {
			t.Fatalf("416 response = %d %q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Range") != "bytes */10" ||
			rec.Header().Get("Cache-Control") != "private, no-store" ||
			rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("416 headers = %v", rec.Header())
		}
	})

	t.Run("416 synthesizes content-range from known size", func(t *testing.T) {
		rec := runWriteUpstreamStream(t, http.MethodGet, &storage.Stream{
			StatusCode: http.StatusRequestedRangeNotSatisfiable, Size: 10,
		})
		if rec.Code != 416 || rec.Body.Len() != 0 {
			t.Fatalf("416 response = %d %q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Range") != "bytes */10" {
			t.Fatalf("416 Content-Range = %q", rec.Header().Get("Content-Range"))
		}
	})
}

func TestRoomItemDirectFlagFnos(t *testing.T) {
	videoURL := "/api/v1/rooms/ABC/files/f1/stream?name=movie1"
	audioURL := "/api/v1/rooms/ABC/files/f2/stream?name=track1"
	cases := []struct {
		name        string
		source      string
		storageKind string
		mediaURL    string
		reqDirect   *bool
		want        bool
	}{
		{"fnos video direct=true saved", librarySourceStorage, storage.KindFnos, videoURL, boolp(true), true},
		{"fnos audio direct=true saved", librarySourceStorage, storage.KindFnos, audioURL, boolp(true), true},
		{"fnos direct omitted defaults proxy", librarySourceStorage, storage.KindFnos, videoURL, nil, false},
		{"fnos direct=false stays proxy", librarySourceStorage, storage.KindFnos, audioURL, boolp(false), false},
		{"fnos relay upload stays local", librarySourceStorage, storage.KindFnos, "/api/v1/relay/abc.mp3", boolp(true), false},
		{"emby forced proxy", librarySourceStorage, storage.KindEmby, videoURL, boolp(true), false},
		{"jellyfin forced proxy", librarySourceStorage, storage.KindJellyfin, videoURL, boolp(true), false},
		{"hongguo forced proxy", librarySourceHongguo, "", "https://www.hongguo.com/drama/hg-1?episode=ep-1", boolp(true), false},
		{"minio storage direct unchanged", librarySourceStorage, storage.KindMinIO, videoURL, boolp(true), true},
		{"url direct unchanged", librarySourceURL, "", "https://media.example/video.mp4", boolp(true), true},
		{"url direct omitted", librarySourceURL, "", "https://media.example/video.mp4", nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := roomItemDirectFlag(tc.source, tc.storageKind, tc.mediaURL, tc.reqDirect); got != tc.want {
				t.Fatalf("roomItemDirectFlag = %v, want %v", got, tc.want)
			}
		})
	}
}

func newFnosHandlerTestUpstream(t *testing.T) *httptest.Server {
	t.Helper()
	const videoToken = "synthetic-video-token-123"
	const musicToken = "synthetic-music-token-456"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v/api/v2/user/loginByPassword":
			_, _ = w.Write([]byte(`{"code":0,"data":{"token":"` + videoToken + `"}}`))
		case "/v/api/v1/play/info":
			_, _ = w.Write([]byte(`{"code":0,"data":{"media_guid":"media-xyz"}}`))
		case "/v/api/v1/media/range/media-xyz":
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Range", "bytes 0-1/10")
			w.Header().Set("Content-Length", "2")
			w.WriteHeader(http.StatusPartialContent)
			if r.Method != http.MethodHead {
				_, _ = w.Write([]byte("01"))
			}
		case "/music/api/v1/user/password-login":
			_, _ = w.Write([]byte(`{"code":0,"data":{"userToken":"` + musicToken + `"}}`))
		case "/music/api/v1/track/detail":
			_, _ = w.Write([]byte(`{"code":0,"data":{"guid":"track-1","title":"Song","path":"/song.mp3"}}`))
		case "/music/api/v1/track/stream":
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Range", "bytes 0-3/10")
			w.Header().Set("Content-Length", "4")
			w.WriteHeader(http.StatusPartialContent)
			if r.Method != http.MethodHead {
				_, _ = w.Write([]byte("0123"))
			}
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"msg":"not found"}`))
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestFnosDirectRedirectAndProxyFallback(t *testing.T) {
	const videoToken = "synthetic-video-token-123"
	const musicToken = "synthetic-music-token-456"
	upstream := newFnosHandlerTestUpstream(t)
	var logBuf bytes.Buffer
	srv := &Server{
		storages: storage.New(),
		log:      slog.New(slog.NewTextHandler(&logBuf, nil)),
	}
	cfg := storage.Config{
		Kind:     storage.KindFnos,
		Endpoint: upstream.URL,
		Credentials: storage.Credentials{
			Username: "mock-user",
			Password: "mock-pass",
		},
	}
	ownerID := uuid.New()
	otherMemberID := uuid.New()
	row := db.CloudStorage{Kind: storage.KindFnos, UserID: ownerID}
	const remoteVideo = "vplay/movie1"

	gin.SetMode(gin.TestMode)

	t.Run("GET video direct returns 302 with token only in Location", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rooms/ABC/files/1/stream", nil)
		c.Set(ctxUserKey, authedUser{ID: ownerID})
		if !srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: true}, remoteVideo) {
			t.Fatal("expected fnos video direct redirect")
		}
		c.Writer.WriteHeaderNow()
		if rec.Code != http.StatusFound {
			t.Fatalf("status = %d, want 302", rec.Code)
		}
		loc := rec.Header().Get("Location")
		u, err := url.Parse(loc)
		if err != nil {
			t.Fatalf("Location parse: %v (%q)", err, loc)
		}
		if u.Path != "/v/api/v1/media/range/media-xyz" || u.Query().Get("authorization") != videoToken {
			t.Fatalf("Location = %q", loc)
		}
		if rec.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("Cache-Control = %q", rec.Header().Get("Cache-Control"))
		}
		if rec.Body.Len() != 0 {
			t.Fatalf("redirect body must be empty, got %q", rec.Body.String())
		}
		if strings.Contains(logBuf.String(), videoToken) {
			t.Fatal("video token leaked into logs")
		}
		for k, vals := range rec.Header() {
			if strings.EqualFold(k, "Location") {
				continue
			}
			for _, v := range vals {
				if strings.Contains(v, videoToken) {
					t.Fatalf("video token leaked in header %s", k)
				}
			}
		}
	})

	t.Run("HEAD video direct returns 302 without body", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodHead, "/api/v1/rooms/ABC/files/1/stream", nil)
		c.Set(ctxUserKey, authedUser{ID: ownerID})
		if !srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: true}, remoteVideo) {
			t.Fatal("expected fnos HEAD direct redirect")
		}
		c.Writer.WriteHeaderNow()
		if rec.Code != http.StatusFound || rec.Body.Len() != 0 {
			t.Fatalf("HEAD redirect = %d body=%q", rec.Code, rec.Body.String())
		}
		u, err := url.Parse(rec.Header().Get("Location"))
		if err != nil || u.Path != "/v/api/v1/media/range/media-xyz" || u.Query().Get("authorization") != videoToken {
			t.Fatalf("HEAD Location = %q err=%v", rec.Header().Get("Location"), err)
		}
	})

	t.Run("music direct request falls back to proxied Range stream", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rooms/ABC/files/2/stream", nil)
		c.Set(ctxUserKey, authedUser{ID: ownerID})
		if srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: true}, "mtrack/track-1") {
			t.Fatal("fnos music must not use direct redirect")
		}
		if rec.Header().Get("Location") != "" {
			t.Fatalf("unexpected Location %q", rec.Header().Get("Location"))
		}
		srv.serveFnosStorageStream(c, cfg, "mtrack/track-1", "bytes=0-3")
		c.Writer.WriteHeaderNow()
		if rec.Code != http.StatusPartialContent || rec.Body.String() != "0123" {
			t.Fatalf("music proxy stream = %d body=%q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Type") != "audio/mpeg" {
			t.Fatalf("music proxy Content-Type = %q", rec.Header().Get("Content-Type"))
		}
		if rec.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("music proxy Cache-Control = %q", rec.Header().Get("Cache-Control"))
		}
		if strings.Contains(logBuf.String(), musicToken) || strings.Contains(rec.Body.String(), musicToken) {
			t.Fatal("music token leaked in proxy fallback")
		}
		for k, vals := range rec.Header() {
			for _, v := range vals {
				if strings.Contains(v, musicToken) {
					t.Fatalf("music token leaked in header %s", k)
				}
			}
		}
	})

	t.Run("fnos proxy mode remains proxied", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rooms/ABC/files/3/stream", nil)
		c.Set(ctxUserKey, authedUser{ID: ownerID})
		if srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: false}, remoteVideo) {
			t.Fatal("direct=false must stay proxied")
		}
		srv.serveFnosStorageStream(c, cfg, remoteVideo, "bytes=0-1")
		c.Writer.WriteHeaderNow()
		if rec.Code != http.StatusPartialContent || rec.Body.String() != "01" {
			t.Fatalf("proxy video stream = %d body=%q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Type") != "video/mp4" {
			t.Fatalf("proxy video Content-Type = %q", rec.Header().Get("Content-Type"))
		}
		if rec.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("proxy video Cache-Control = %q", rec.Header().Get("Cache-Control"))
		}
		if strings.Contains(logBuf.String(), videoToken) || strings.Contains(rec.Body.String(), videoToken) {
			t.Fatal("video token leaked in proxy mode")
		}
	})
	t.Run("non-owner room member falls back to proxy without Location or token", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rooms/ABC/files/4/stream", nil)
		c.Set(ctxUserKey, authedUser{ID: otherMemberID})
		if srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: true}, remoteVideo) {
			t.Fatal("non-owner member must not receive a direct redirect")
		}
		if rec.Header().Get("Location") != "" {
			t.Fatalf("non-owner member got Location %q", rec.Header().Get("Location"))
		}
		srv.serveFnosStorageStream(c, cfg, remoteVideo, "bytes=0-1")
		c.Writer.WriteHeaderNow()
		if rec.Code != http.StatusPartialContent || rec.Body.String() != "01" {
			t.Fatalf("non-owner proxy stream = %d body=%q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("Content-Type") != "video/mp4" {
			t.Fatalf("non-owner Content-Type = %q", rec.Header().Get("Content-Type"))
		}
		if strings.Contains(logBuf.String(), videoToken) || strings.Contains(rec.Body.String(), videoToken) {
			t.Fatal("video token leaked for non-owner member")
		}
		for k, vals := range rec.Header() {
			for _, v := range vals {
				if strings.Contains(v, videoToken) {
					t.Fatalf("video token leaked in non-owner header %s", k)
				}
			}
		}
	})

	t.Run("missing authenticated user context does not redirect", func(t *testing.T) {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rooms/ABC/files/5/stream", nil)
		if srv.tryFnosDirectRedirect(c, row, cfg, db.RoomFile{Direct: true}, remoteVideo) {
			t.Fatal("unauthenticated context must not receive a direct redirect")
		}
		if rec.Header().Get("Location") != "" {
			t.Fatalf("unexpected Location %q", rec.Header().Get("Location"))
		}
	})
}

func TestFnosStreamRequiresAuthentication(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var logBuf bytes.Buffer
	srv := &Server{log: slog.New(slog.NewTextHandler(&logBuf, nil))}
	r := gin.New()
	r.GET("/stream", srv.authRequired(), func(c *gin.Context) {
		t.Fatal("handler must not run without authentication")
	})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stream", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated stream status = %d, want 401", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "unauthenticated") {
		t.Fatalf("unauthenticated response = %q", rec.Body.String())
	}
}
