package httpapi

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"sharethefun/server/internal/api"
	"sharethefun/server/internal/bindingbox"
	"sharethefun/server/internal/hongguo"
)

func TestHongguoBindingPlatformAndStatus(t *testing.T) {
	if !validBindingPlatform("hongguo") {
		t.Fatal("hongguo should be a valid binding platform")
	}

	s := &Server{
		log:        slog.New(slog.NewTextHandler(io.Discard, nil)),
		bindingBox: bindingbox.New("test-binding-secret"),
	}
	validSeal, err := s.bindingBox.Seal([]byte("sessionid=abc; sessionid_ss=def; foo=bar"))
	if err != nil {
		t.Fatal(err)
	}
	validWithToken, err := s.bindingBox.Seal([]byte(hongguo.EncodeCredential("sessionid=abc; passport_csrf_token=csrf", "tt-token")))
	if err != nil {
		t.Fatal(err)
	}
	expiredSeal, err := s.bindingBox.Seal([]byte("foo=bar; sid_tt=only-non-session"))
	if err != nil {
		t.Fatal(err)
	}

	if got := s.checkBindingStatus(context.Background(), "hongguo", validSeal); got != api.PlatformBindingStatusValid {
		t.Fatalf("valid cookie status = %q, want valid", got)
	}
	if got := s.checkBindingStatus(context.Background(), "hongguo", validWithToken); got != api.PlatformBindingStatusValid {
		t.Fatalf("valid cookie+token status = %q, want valid", got)
	}
	if got := s.checkBindingStatus(context.Background(), "hongguo", expiredSeal); got != api.PlatformBindingStatusExpired {
		t.Fatalf("expired cookie status = %q, want expired", got)
	}
	if got := s.checkBindingStatus(context.Background(), "hongguo", "not-a-sealed-token"); got != api.PlatformBindingStatusExpired {
		t.Fatalf("malformed credential status = %q, want expired", got)
	}
}
