package httpapi

import "testing"

func TestRewriteLocalICEURLs(t *testing.T) {
	in := []string{"turn:localhost:3478?transport=udp", "turn:127.0.0.1:3478?transport=tcp"}
	got := rewriteLocalICEURLs(in, "192.168.1.50")
	if got[0] != "turn:192.168.1.50:3478?transport=udp" || got[1] != "turn:192.168.1.50:3478?transport=tcp" {
		t.Fatalf("rewritten = %v", got)
	}
	// Public hostnames configured by the operator are kept as-is.
	if got := rewriteLocalICEURLs([]string{"turn:turn.example.com:3478"}, "192.168.1.50"); got[0] != "turn:turn.example.com:3478" {
		t.Fatalf("unexpected rewrite: %v", got)
	}
	// Loopback requests keep the loopback defaults.
	if got := rewriteLocalICEURLs(in, "localhost"); got[0] != in[0] {
		t.Fatalf("loopback should not be rewritten: %v", got)
	}
}

func TestIsLoopbackHost(t *testing.T) {
	for _, h := range []string{"localhost", "127.0.0.1", "::1", "[::1]", ""} {
		if !isLoopbackHost(h) {
			t.Fatalf("%q should be loopback", h)
		}
	}
	if isLoopbackHost("192.168.1.50") {
		t.Fatal("LAN host must not be loopback")
	}
}
