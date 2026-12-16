package auth

import (
	"errors"
	"net/mail"
	"regexp"
	"strings"
	"unicode/utf8"
)

var usernameRe = regexp.MustCompile(`^[a-zA-Z0-9_]{3,24}$`)

var (
	ErrInvalidUsername = errors.New("用户名需为 3–24 位字母、数字或下划线")
	ErrInvalidEmail    = errors.New("邮箱格式不正确")
	ErrInvalidPassword = errors.New("密码长度需为 8–72 个字符")
)

// NormalizeUsername lowercases and trims a username so uniqueness is
// case-insensitive and the stored form is canonical.
func NormalizeUsername(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// NormalizeEmail trims and lowercases an email; empty input is returned as "".
func NormalizeEmail(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func ValidateUsername(raw string) error {
	if !usernameRe.MatchString(strings.TrimSpace(raw)) {
		return ErrInvalidUsername
	}
	return nil
}

func ValidateEmail(raw string) error {
	if raw == "" {
		return nil
	}
	addr, err := mail.ParseAddress(raw)
	if err != nil || addr.Address != raw || !strings.Contains(addr.Address, "@") {
		return ErrInvalidEmail
	}
	parts := strings.Split(addr.Address, "@")
	if len(parts) != 2 || parts[0] == "" || !strings.Contains(parts[1], ".") {
		return ErrInvalidEmail
	}
	return nil
}

// ValidatePassword enforces 8–72 characters. The upper bound keeps inputs within
// a reasonable size for Argon2 and matches common provider limits.
func ValidatePassword(raw string) error {
	n := utf8.RuneCountInString(raw)
	if n < 8 || n > 72 || strings.TrimSpace(raw) == "" {
		return ErrInvalidPassword
	}
	return nil
}
