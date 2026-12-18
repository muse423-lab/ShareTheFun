package room

import (
	"errors"
	"strings"
	"unicode/utf8"
)

const (
	MaxNameLen        = 40
	MaxDescriptionLen = 200
	MaxTags           = 5
	MaxTagLen         = 12
	MinPasswordLen    = 4
	MaxPasswordLen    = 64
	MinMembers        = 2
	MaxMembers        = 8
	DefaultMaxMembers = 8
)

var (
	ErrInvalidName        = errors.New("房间名称长度需为 1–40 个字符")
	ErrInvalidDescription = errors.New("房间简介不能超过 200 个字符")
	ErrInvalidTags        = errors.New("最多 5 个标签，每个不超过 12 个字符")
	ErrInvalidPassword    = errors.New("房间密码长度需为 4–64 个字符")
	ErrInvalidMaxMembers  = errors.New("房间人数上限需为 2–8 人")
	ErrInvalidVisibility  = errors.New("房间可见性只能是 public 或 private")
	ErrInvalidThemeColor  = errors.New("房间主题色需为 #RRGGBB 格式")

	ErrPublicRoomHasPassword    = errors.New("公开房间不能设置密码")
	ErrPrivateRoomNeedsPassword = errors.New("私密房间必须设置密码")
)

// NormalizeName trims and collapses internal whitespace.
func NormalizeName(raw string) string {
	return strings.Join(strings.Fields(raw), " ")
}

func ValidateName(name string) error {
	n := utf8.RuneCountInString(name)
	if n < 1 || n > MaxNameLen {
		return ErrInvalidName
	}
	return nil
}

func ValidateDescription(desc string) error {
	if utf8.RuneCountInString(desc) > MaxDescriptionLen {
		return ErrInvalidDescription
	}
	return nil
}

// NormalizeTags trims entries, drops empties and de-duplicates case-insensitively.
func NormalizeTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	seen := make(map[string]struct{}, len(tags))
	for _, t := range tags {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		key := strings.ToLower(t)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, t)
	}
	return out
}

func ValidateTags(tags []string) error {
	if len(tags) > MaxTags {
		return ErrInvalidTags
	}
	for _, t := range tags {
		if n := utf8.RuneCountInString(t); n < 1 || n > MaxTagLen {
			return ErrInvalidTags
		}
	}
	return nil
}

func ValidateRoomPassword(pw string) error {
	n := utf8.RuneCountInString(pw)
	if n < MinPasswordLen || n > MaxPasswordLen {
		return ErrInvalidPassword
	}
	return nil
}

func ValidateMaxMembers(n int) error {
	if n < MinMembers || n > MaxMembers {
		return ErrInvalidMaxMembers
	}
	return nil
}

// NormalizeThemeColor trims and lower-cases a theme color; empty inherits the
// global default theme.
func NormalizeThemeColor(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// ValidateThemeColor accepts an empty string (default theme) or #rrggbb.
func ValidateThemeColor(color string) error {
	if color == "" {
		return nil
	}
	if len(color) != 7 || color[0] != '#' {
		return ErrInvalidThemeColor
	}
	for i := 1; i < 7; i++ {
		ch := color[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return ErrInvalidThemeColor
		}
	}
	return nil
}

func ValidateVisibility(v string) error {
	if v != "public" && v != "private" {
		return ErrInvalidVisibility
	}
	return nil
}

// CheckPasswordPolicy enforces the room visibility/password invariant:
// public rooms must not have a password; private rooms must have one.
func CheckPasswordPolicy(visibility string, hasPassword bool) error {
	switch visibility {
	case "public":
		if hasPassword {
			return ErrPublicRoomHasPassword
		}
	case "private":
		if !hasPassword {
			return ErrPrivateRoomNeedsPassword
		}
	}
	return nil
}
