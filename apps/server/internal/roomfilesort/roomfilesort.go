// Package roomfilesort implements the single room-file ordering comparator
// shared by the file list API and watch auto-next candidate selection.
//
// Ordering rules (docs/specs/add-flow-and-sorting.md chapter 4):
//  1. folders always come before items;
//  2. recognized episode keys come before unrecognized names, ordered by
//     season then episode;
//  3. natural name order (case-insensitive, ASCII digit runs by numeric value);
//  4. created_at ascending;
//  5. canonical UUID string ascending.
package roomfilesort

import (
	"sort"
	"strings"
	"time"
	"unicode"
)

const folderKind = "folder"

// Entry is the minimal set of room file fields needed by the comparator.
type Entry struct {
	Kind      string
	Name      string
	CreatedAt time.Time
	ID        string
}

// EpisodeKey is the parsed (season, episode) pair for a file name.
type EpisodeKey struct {
	Season  int
	Episode int
}

// Compare returns -1, 0 or 1 when a sorts before, equal to, or after b.
func Compare(a, b Entry) int {
	aFolder := a.Kind == folderKind
	bFolder := b.Kind == folderKind
	if aFolder != bFolder {
		if aFolder {
			return -1
		}
		return 1
	}

	aName := strings.TrimSpace(a.Name)
	bName := strings.TrimSpace(b.Name)
	aEpisode, aOK := ParseEpisode(aName)
	bEpisode, bOK := ParseEpisode(bName)
	if aOK != bOK {
		if aOK {
			return -1
		}
		return 1
	}
	if aOK && bOK {
		if aEpisode.Season != bEpisode.Season {
			if aEpisode.Season < bEpisode.Season {
				return -1
			}
			return 1
		}
		if aEpisode.Episode != bEpisode.Episode {
			if aEpisode.Episode < bEpisode.Episode {
				return -1
			}
			return 1
		}
	}
	if c := NaturalCompare(aName, bName); c != 0 {
		return c
	}
	if !a.CreatedAt.Equal(b.CreatedAt) {
		if a.CreatedAt.Before(b.CreatedAt) {
			return -1
		}
		return 1
	}
	switch {
	case a.ID < b.ID:
		return -1
	case a.ID > b.ID:
		return 1
	default:
		return 0
	}
}

// Less reports whether a sorts before b.
func Less(a, b Entry) bool {
	return Compare(a, b) < 0
}

// Sort stably sorts items in place using the shared comparator.
func Sort[T any](items []T, key func(T) Entry) {
	sort.SliceStable(items, func(i, j int) bool {
		return Compare(key(items[i]), key(items[j])) < 0
	})
}

// SortEntries stably sorts a slice of Entry values in place.
func SortEntries(entries []Entry) {
	Sort(entries, func(e Entry) Entry { return e })
}

// ParseEpisode extracts an episode key from a room file name following the
// priority and exclusion rules in spec 4.3. The name is trimmed first.
func ParseEpisode(raw string) (EpisodeKey, bool) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return EpisodeKey{}, false
	}
	if key, ok := parseDiNJiHua(name); ok {
		return key, true
	}
	if key, ok := parseSeasonEpisode(name); ok {
		return key, true
	}
	if key, ok := parseEP(name); ok {
		return key, true
	}
	if key, ok := parseLeadingNumber(name); ok {
		return key, true
	}
	return EpisodeKey{}, false
}

// parseDiNJiHua recognizes 第N集 / 第N话 anywhere in the name (priority 1).
func parseDiNJiHua(name string) (EpisodeKey, bool) {
	rs := []rune(name)
	for i := 0; i < len(rs); i++ {
		if rs[i] != '第' {
			continue
		}
		j := i + 1
		for j < len(rs) && unicode.IsSpace(rs[j]) {
			j++
		}
		if j >= len(rs) {
			continue
		}
		var (
			n  int
			ok bool
		)
		if isASCIIDigit(rs[j]) {
			var next int
			n, next, ok = parseASCIIDigitRun(rs, j, 4)
			j = next
		} else {
			n, j, ok = parseChineseNumber(rs, j)
		}
		if !ok || n < 1 || n > 9999 {
			continue
		}
		k := j
		for k < len(rs) && unicode.IsSpace(rs[k]) {
			k++
		}
		if k < len(rs) && (rs[k] == '集' || rs[k] == '话') {
			return EpisodeKey{Season: 1, Episode: n}, true
		}
	}
	return EpisodeKey{}, false
}

// parseSeasonEpisode recognizes SxxEyy anywhere in the name (priority 2).
func parseSeasonEpisode(name string) (EpisodeKey, bool) {
	rs := []rune(name)
	for i := 0; i < len(rs); i++ {
		if rs[i] != 's' && rs[i] != 'S' {
			continue
		}
		if i > 0 && isASCIIAlnum(rs[i-1]) {
			continue
		}
		season, next, ok := parseASCIIDigitRun(rs, i+1, 2)
		if !ok || next == i+1 || season < 1 || season > 99 {
			continue
		}
		if next >= len(rs) || (rs[next] != 'e' && rs[next] != 'E') {
			continue
		}
		episode, end, ok := parseASCIIDigitRun(rs, next+1, 4)
		if !ok || end == next+1 || episode < 1 || episode > 9999 {
			continue
		}
		if end < len(rs) && isASCIIAlnum(rs[end]) {
			continue
		}
		return EpisodeKey{Season: season, Episode: episode}, true
	}
	return EpisodeKey{}, false
}

// parseEP recognizes EPxx / Exx anywhere in the name (priority 3).
func parseEP(name string) (EpisodeKey, bool) {
	rs := []rune(name)
	for i := 0; i < len(rs); i++ {
		if rs[i] != 'e' && rs[i] != 'E' {
			continue
		}
		if i > 0 && isASCIIAlnum(rs[i-1]) {
			continue
		}
		start := i + 1
		if start < len(rs) && (rs[start] == 'p' || rs[start] == 'P') {
			if start+1 >= len(rs) || !isASCIIDigit(rs[start+1]) {
				continue
			}
			start++
		}
		if start >= len(rs) || !isASCIIDigit(rs[start]) {
			continue
		}
		episode, end, ok := parseASCIIDigitRun(rs, start, 4)
		if !ok || episode < 1 || episode > 9999 {
			continue
		}
		if end < len(rs) && isASCIIAlnum(rs[end]) {
			continue
		}
		return EpisodeKey{Season: 1, Episode: episode}, true
	}
	return EpisodeKey{}, false
}

// parseLeadingNumber recognizes a 1-3 digit leading number (priority 4).
func parseLeadingNumber(name string) (EpisodeKey, bool) {
	rs := []rune(name)
	i := 0
	for i < len(rs) && unicode.IsSpace(rs[i]) {
		i++
	}
	if i >= len(rs) || !isASCIIDigit(rs[i]) {
		return EpisodeKey{}, false
	}
	value, end, ok := parseASCIIDigitRun(rs, i, 3)
	if !ok || value < 1 || value > 999 {
		return EpisodeKey{}, false
	}
	if end >= len(rs) {
		return EpisodeKey{Season: 1, Episode: value}, true
	}
	r := rs[end]
	if unicode.IsSpace(r) {
		k := end
		for k < len(rs) && unicode.IsSpace(rs[k]) {
			k++
		}
		if k < len(rs) && rs[k] == '年' {
			return EpisodeKey{}, false
		}
		return EpisodeKey{Season: 1, Episode: value}, true
	}
	if unicode.IsLetter(r) || unicode.IsDigit(r) {
		return EpisodeKey{}, false
	}
	return EpisodeKey{Season: 1, Episode: value}, true
}

// parseASCIIDigitRun parses a contiguous ASCII digit run starting at start.
// It requires 1..maxDigits digits; on failure next is unspecified.
func parseASCIIDigitRun(rs []rune, start, maxDigits int) (value, next int, ok bool) {
	end := start
	for end < len(rs) && isASCIIDigit(rs[end]) {
		end++
	}
	count := end - start
	if count < 1 || count > maxDigits {
		return 0, end, false
	}
	for _, r := range rs[start:end] {
		value = value*10 + int(r-'0')
	}
	return value, end, true
}

var chineseDigits = map[rune]int{
	'零': 0, '〇': 0,
	'一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
	'五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
}

// parseChineseNumber parses a positional Chinese numeral (1..9999) starting at
// start, e.g. 一=1, 十=10, 二十三=23, 一百零五=105, 九百九十九=999.
func parseChineseNumber(rs []rune, start int) (value, next int, ok bool) {
	j := start
	total := 0
	digit := -1
	pendingZero := false
	lastUnit := 10000
	sawAny := false
	for j < len(rs) {
		r := rs[j]
		if d, isDigit := chineseDigits[r]; isDigit {
			if d == 0 {
				if digit != -1 {
					return 0, start, false
				}
				pendingZero = true
				sawAny = true
				j++
				continue
			}
			if digit != -1 {
				return 0, start, false
			}
			digit = d
			pendingZero = false
			sawAny = true
			j++
			continue
		}
		var unit int
		switch r {
		case '十':
			unit = 10
		case '百':
			unit = 100
		case '千':
			unit = 1000
		default:
			goto done
		}
		if unit >= lastUnit || pendingZero {
			return 0, start, false
		}
		if digit == -1 {
			if unit != 10 {
				return 0, start, false
			}
			digit = 1
		}
		total += digit * unit
		digit = -1
		lastUnit = unit
		sawAny = true
		j++
	}
done:
	if !sawAny || pendingZero {
		return 0, start, false
	}
	if digit != -1 {
		total += digit
	}
	if total < 1 || total > 9999 {
		return 0, start, false
	}
	return total, j, true
}

// NaturalCompare compares two names case-insensitively, treating runs of ASCII
// digits as decimal numbers ("第2集" < "第10集"). Leading zeros are ignored for
// numeric comparison; equal values continue with the following segments.
func NaturalCompare(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	ia, ib := 0, 0
	for ia < len(ra) && ib < len(rb) {
		ca, cb := ra[ia], rb[ib]
		da, dbDigit := isASCIIDigit(ca), isASCIIDigit(cb)
		if da && dbDigit {
			ja := ia
			for ja < len(ra) && isASCIIDigit(ra[ja]) {
				ja++
			}
			jb := ib
			for jb < len(rb) && isASCIIDigit(rb[jb]) {
				jb++
			}
			if c := compareDigitRuns(ra[ia:ja], rb[ib:jb]); c != 0 {
				return c
			}
			ia, ib = ja, jb
			continue
		}
		fa, fb := unicode.ToLower(ca), unicode.ToLower(cb)
		if fa != fb {
			if fa < fb {
				return -1
			}
			return 1
		}
		ia++
		ib++
	}
	switch {
	case ia < len(ra):
		return 1
	case ib < len(rb):
		return -1
	default:
		return 0
	}
}

func isASCIIDigit(r rune) bool { return r >= '0' && r <= '9' }

func isASCIIAlnum(r rune) bool {
	return isASCIIDigit(r) || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

func compareDigitRuns(a, b []rune) int {
	i, j := 0, 0
	for i < len(a) && a[i] == '0' {
		i++
	}
	for j < len(b) && b[j] == '0' {
		j++
	}
	da, dbDigits := a[i:], b[j:]
	if len(da) != len(dbDigits) {
		if len(da) < len(dbDigits) {
			return -1
		}
		return 1
	}
	for k := range da {
		if da[k] != dbDigits[k] {
			if da[k] < dbDigits[k] {
				return -1
			}
			return 1
		}
	}
	return 0
}
