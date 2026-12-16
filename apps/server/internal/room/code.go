// Package room contains room-level helpers shared by HTTP and WebSocket code:
// room code generation, input validation and normalization.
package room

import (
	"crypto/rand"
	"strings"
)

const CodeLength = 6

// codeAlphabet omits visually ambiguous characters (I, O, 0, 1) and has
// length 32, so modulo reduction of a random byte is unbiased.
const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// GenerateCode returns a cryptographically random room code such as "K7M2QX".
func GenerateCode() (string, error) {
	b := make([]byte, CodeLength)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	out := make([]byte, CodeLength)
	for i, v := range b {
		out[i] = codeAlphabet[int(v)%len(codeAlphabet)]
	}
	return string(out), nil
}

// NormalizeCode trims and upper-cases user input before lookup.
func NormalizeCode(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// ValidateCode reports whether s is a syntactically valid room code.
func ValidateCode(s string) bool {
	if len(s) != CodeLength {
		return false
	}
	for i := 0; i < len(s); i++ {
		if !strings.ContainsRune(codeAlphabet, rune(s[i])) {
			return false
		}
	}
	return true
}
