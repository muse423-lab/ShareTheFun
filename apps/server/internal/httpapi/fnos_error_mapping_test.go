package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/bindingbox"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/storage"
)

type fnosErrorEnvelope struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func serveCloudError(t *testing.T, write func(c *gin.Context, s *Server, err error), err error) (int, fnosErrorEnvelope, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/test", nil)
	srv := &Server{log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	write(c, srv, err)
	c.Writer.WriteHeaderNow()
	var env fnosErrorEnvelope
	if decodeErr := json.Unmarshal(rec.Body.Bytes(), &env); decodeErr != nil {
		t.Fatalf("decode error envelope: %v (%q)", decodeErr, rec.Body.String())
	}
	return rec.Code, env, rec.Body.String()
}

func TestWriteCloudStorageErrorMapping(t *testing.T) {
	secret := "TOP-SECRET-UPSTREAM-BODY"
	cases := []struct {
		name     string
		err      error
		status   int
		code     string
		contains string
	}{
		{"invalid path", storage.ErrInvalidPath, http.StatusBadRequest, "invalid_path", "目录路径不正确"},
		{"invalid config", storage.ErrInvalidConfig, http.StatusBadRequest, "invalid_storage_path", "路径或存储配置不正确"},
		{"not found", storage.ErrNotFound, http.StatusNotFound, "cloud_path_not_found", "云端路径不存在"},
		{"permission", fmt.Errorf("%w: %s", storage.ErrPermission, secret), http.StatusBadGateway, "cloud_storage_auth", "认证失败"},
		{"upstream", fmt.Errorf("%w: %s", storage.ErrUpstream, secret), http.StatusBadGateway, "cloud_storage_upstream", "云存储访问失败"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, env, raw := serveCloudError(t, writeCloudStorageError, tc.err)
			if status != tc.status || env.Error.Code != tc.code {
				t.Fatalf("status=%d code=%q, want %d %q", status, env.Error.Code, tc.status, tc.code)
			}
			if !strings.Contains(env.Error.Message, tc.contains) {
				t.Fatalf("message = %q, want substring %q", env.Error.Message, tc.contains)
			}
			if strings.Contains(raw, secret) {
				t.Fatalf("response leaked upstream body: %q", raw)
			}
		})
	}
}

func TestWriteCloudStreamErrorMapping(t *testing.T) {
	secret := "TOP-SECRET-UPSTREAM-BODY"
	cases := []struct {
		name     string
		err      error
		status   int
		code     string
		contains string
	}{
		{"not found", storage.ErrNotFound, http.StatusNotFound, "cloud_file_not_found", "云端文件不存在"},
		{"permission", fmt.Errorf("%w: %s", storage.ErrPermission, secret), http.StatusBadGateway, "cloud_storage_auth", "认证失败"},
		{"invalid config", storage.ErrInvalidConfig, http.StatusBadRequest, "invalid_cloud_file", "云端文件路径或配置不正确"},
		{"upstream", fmt.Errorf("%w: %s", storage.ErrUpstream, secret), http.StatusBadGateway, "cloud_storage_upstream", "云存储访问失败"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, env, raw := serveCloudError(t, writeCloudStreamError, tc.err)
			if status != tc.status || env.Error.Code != tc.code {
				t.Fatalf("status=%d code=%q, want %d %q", status, env.Error.Code, tc.status, tc.code)
			}
			if !strings.Contains(env.Error.Message, tc.contains) {
				t.Fatalf("message = %q, want substring %q", env.Error.Message, tc.contains)
			}
			if strings.Contains(raw, secret) {
				t.Fatalf("response leaked upstream body: %q", raw)
			}
		})
	}
}

func TestCloudStorageConfigCorruptedCredentialNoLeak(t *testing.T) {
	srv := &Server{bindingBox: bindingbox.New("unit-test-binding-secret")}
	rawCredential := "not-a-valid-sealed-blob TOP-SECRET-CIPHERTEXT"
	row := db.CloudStorage{
		Kind:       "fnos",
		Endpoint:   "http://fnos.example:5666",
		Credential: rawCredential,
	}
	if _, err := srv.cloudStorageConfig(row); err == nil {
		t.Fatal("expected corrupted credential to fail")
	}
	if _, err := srv.decodeCloudStorageCredential(rawCredential); err == nil {
		t.Fatal("expected decodeCloudStorageCredential to fail")
	} else if strings.Contains(err.Error(), "TOP-SECRET-CIPHERTEXT") {
		t.Fatalf("credential error leaked ciphertext: %v", err)
	}

	// A truncated but otherwise base64-like sealed value must also fail cleanly.
	if _, err := srv.decodeCloudStorageCredential("AAAA"); err == nil {
		t.Fatal("expected short ciphertext to fail")
	}

	// Errors wrapped by handlers remain fixed Chinese messages.
	err := errors.New("stored credential secret")
	status, env, raw := serveCloudError(t, writeCloudStreamError, fmt.Errorf("%w: %v", storage.ErrInvalidConfig, err))
	if status != http.StatusBadRequest || env.Error.Code != "invalid_cloud_file" {
		t.Fatalf("status=%d code=%q", status, env.Error.Code)
	}
	if strings.Contains(raw, "stored credential secret") {
		t.Fatalf("handler leaked error detail: %q", raw)
	}
}
