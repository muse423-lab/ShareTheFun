package httpapi

import "testing"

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
