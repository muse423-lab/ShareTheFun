package httpapi

import (
	"testing"
)

func TestInviteTokenGenerationAndHash(t *testing.T) {
	a, err := randomInviteToken()
	if err != nil {
		t.Fatal(err)
	}
	b, err := randomInviteToken()
	if err != nil {
		t.Fatal(err)
	}
	if len(a) < 32 || len(b) < 32 || a == b {
		t.Fatalf("tokens = %q, %q", a, b)
	}
	ha, hb := hashInviteToken(a), hashInviteToken(b)
	if len(ha) != 64 || ha == hb {
		t.Fatalf("hash = %q, %q", ha, hb)
	}
	if hashInviteToken(" "+a+" ") != ha {
		t.Fatal("hash should trim surrounding spaces")
	}
}
