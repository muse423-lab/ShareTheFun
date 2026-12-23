package httpapi

import "testing"

func TestListenDirectoryFull(t *testing.T) {
	cases := []struct {
		children int32
		full     bool
	}{
		{0, false},
		{1, false},
		{499, false},
		{500, true},
		{501, true},
	}
	for _, tc := range cases {
		if got := listenDirectoryFull(tc.children); got != tc.full {
			t.Errorf("listenDirectoryFull(%d) = %v, want %v", tc.children, got, tc.full)
		}
	}
}

func TestRelayFileID(t *testing.T) {
	cases := []struct {
		url string
		id  string
		ok  bool
	}{
		{"/api/v1/relay/1234.mp3", "1234", true},
		{"/api/v1/relay/abc-def.lrc?x=1", "abc-def", true},
		{"/api/v1/relay/abc", "abc", true},
		{"/api/v1/relay/", "", false},
		{"/api/v1/relay/sub/abc.mp3", "", false},
		{"https://example.com/a.mp3", "", false},
		{"", "", false},
	}
	for _, tc := range cases {
		id, ok := relayFileID(tc.url)
		if id != tc.id || ok != tc.ok {
			t.Errorf("relayFileID(%q) = (%q, %v), want (%q, %v)", tc.url, id, ok, tc.id, tc.ok)
		}
	}
}
