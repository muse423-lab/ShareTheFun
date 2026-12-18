package room

import (
	"errors"
	"strings"
	"testing"
)

func TestGenerateCode(t *testing.T) {
	seen := make(map[string]struct{})
	for i := 0; i < 200; i++ {
		code, err := GenerateCode()
		if err != nil {
			t.Fatalf("GenerateCode: %v", err)
		}
		if !ValidateCode(code) {
			t.Fatalf("generated invalid code %q", code)
		}
		seen[code] = struct{}{}
	}
	if len(seen) < 190 {
		t.Fatalf("codes are not random enough: %d unique out of 200", len(seen))
	}
}

func TestNormalizeAndValidateCode(t *testing.T) {
	if got := NormalizeCode("  k7m2qx "); got != "K7M2QX" {
		t.Fatalf("NormalizeCode = %q", got)
	}
	for _, bad := range []string{"", "ABC", "ABCDEFG", "ABCDE0", "ABCDEI", "ABCDE1", "ABCDEa"} {
		if ValidateCode(bad) {
			t.Errorf("ValidateCode(%q) = true, want false", bad)
		}
	}
	if !ValidateCode("K7M2QX") {
		t.Error("valid code rejected")
	}
}

func TestValidateName(t *testing.T) {
	if err := ValidateName(NormalizeName("  周五  电影夜  ")); err != nil {
		t.Fatalf("valid name rejected: %v", err)
	}
	if got := NormalizeName("  周五  电影夜  "); got != "周五 电影夜" {
		t.Fatalf("NormalizeName = %q", got)
	}
	if !errors.Is(ValidateName(""), ErrInvalidName) {
		t.Error("empty name should fail")
	}
	if !errors.Is(ValidateName(strings.Repeat("啊", MaxNameLen+1)), ErrInvalidName) {
		t.Error("overlong name should fail")
	}
}

func TestValidateTags(t *testing.T) {
	got := NormalizeTags([]string{" 电影 ", "电影", "", "一起看", " 一起看 "})
	if len(got) != 2 || got[0] != "电影" || got[1] != "一起看" {
		t.Fatalf("NormalizeTags = %v", got)
	}
	if err := ValidateTags(got); err != nil {
		t.Errorf("valid tags rejected: %v", err)
	}
	if !errors.Is(ValidateTags([]string{"1", "2", "3", "4", "5", "6"}), ErrInvalidTags) {
		t.Error("too many tags should fail")
	}
	if !errors.Is(ValidateTags([]string{strings.Repeat("x", MaxTagLen+1)}), ErrInvalidTags) {
		t.Error("overlong tag should fail")
	}
}

func TestValidateRoomPasswordAndMembers(t *testing.T) {
	if err := ValidateRoomPassword("1234"); err != nil {
		t.Errorf("4-char password rejected: %v", err)
	}
	if !errors.Is(ValidateRoomPassword("123"), ErrInvalidPassword) {
		t.Error("short password should fail")
	}
	if err := ValidateMaxMembers(8); err != nil {
		t.Errorf("8 members rejected: %v", err)
	}
	if !errors.Is(ValidateMaxMembers(9), ErrInvalidMaxMembers) {
		t.Error("9 members should fail")
	}
	if !errors.Is(ValidateMaxMembers(1), ErrInvalidMaxMembers) {
		t.Error("1 member should fail")
	}
}

func TestCheckPasswordPolicy(t *testing.T) {
	if err := CheckPasswordPolicy("public", false); err != nil {
		t.Errorf("public without password should be allowed: %v", err)
	}
	if !errors.Is(CheckPasswordPolicy("public", true), ErrPublicRoomHasPassword) {
		t.Error("public with password should fail")
	}
	if err := CheckPasswordPolicy("private", true); err != nil {
		t.Errorf("private with password should be allowed: %v", err)
	}
	if !errors.Is(CheckPasswordPolicy("private", false), ErrPrivateRoomNeedsPassword) {
		t.Error("private without password should fail")
	}
}

func TestValidateThemeColor(t *testing.T) {
	if got := NormalizeThemeColor("  #AABBCC "); got != "#aabbcc" {
		t.Fatalf("NormalizeThemeColor = %q", got)
	}
	for _, ok := range []string{"", "#aabbcc", "#000000", "#ffffff"} {
		if err := ValidateThemeColor(ok); err != nil {
			t.Errorf("ValidateThemeColor(%q) = %v, want nil", ok, err)
		}
	}
	for _, bad := range []string{"#abc", "aabbcc", "#aabbc", "#aabbcg", "red"} {
		if err := ValidateThemeColor(bad); err == nil {
			t.Errorf("ValidateThemeColor(%q) = nil, want error", bad)
		}
	}
}
