package httpapi

import (
	"reflect"
	"testing"
)

func TestPlaybackCredentialCandidates(t *testing.T) {
	cases := []struct {
		name   string
		own    string
		shared string
		want   []string
	}{
		{"none", "", "", []string{""}},
		{"own only", "own", "", []string{"own", ""}},
		{"shared only", "", "shared", []string{"shared", ""}},
		{"same cookie", "same", "same", []string{"same", ""}},
		{"own then shared", "own", "shared", []string{"own", "shared", ""}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := playbackCredentialCandidates(tc.own, tc.shared)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("playbackCredentialCandidates(%q, %q) = %v, want %v", tc.own, tc.shared, got, tc.want)
			}
		})
	}
}
