package roomfilesort

import (
	"reflect"
	"testing"
	"time"
)

func TestParseEpisode(t *testing.T) {
	cases := []struct {
		name      string
		want      EpisodeKey
		wantFound bool
	}{
		// 第N集 / 第N话 (priority 1)
		{"第1集", EpisodeKey{1, 1}, true},
		{"第2集", EpisodeKey{1, 2}, true},
		{"第10集", EpisodeKey{1, 10}, true},
		{"第02集", EpisodeKey{1, 2}, true},
		{"第 2 集", EpisodeKey{1, 2}, true},
		{"第2话", EpisodeKey{1, 2}, true},
		{"第 10 话", EpisodeKey{1, 10}, true},
		{"第10000集", EpisodeKey{}, false},
		{"第0000集", EpisodeKey{}, false},
		{" 第3集 ", EpisodeKey{1, 3}, true},
		// Chinese numerals
		{"第一集", EpisodeKey{1, 1}, true},
		{"第二话", EpisodeKey{1, 2}, true},
		{"第十集", EpisodeKey{1, 10}, true},
		{"第十一集", EpisodeKey{1, 11}, true},
		{"第二十集", EpisodeKey{1, 20}, true},
		{"第二十三集", EpisodeKey{1, 23}, true},
		{"第一百集", EpisodeKey{1, 100}, true},
		{"第一百零五集", EpisodeKey{1, 105}, true},
		{"第二百五十集", EpisodeKey{1, 250}, true},
		{"第九百九十九集", EpisodeKey{1, 999}, true},
		// SxxEyy (priority 2)
		{"S01E01", EpisodeKey{1, 1}, true},
		{"S01E02", EpisodeKey{1, 2}, true},
		{"S01E10", EpisodeKey{1, 10}, true},
		{"S02E01", EpisodeKey{2, 1}, true},
		{"s1e2", EpisodeKey{1, 2}, true},
		{"剧名 S01E04 标题", EpisodeKey{1, 4}, true},
		{"S02E03 EP07", EpisodeKey{2, 3}, true},
		// EPxx / Exx (priority 3)
		{"EP01", EpisodeKey{1, 1}, true},
		{"ep2", EpisodeKey{1, 2}, true},
		{"EP10", EpisodeKey{1, 10}, true},
		{"E05", EpisodeKey{1, 5}, true},
		{"video E05", EpisodeKey{1, 5}, true},
		{"EP002", EpisodeKey{1, 2}, true},
		// Leading 1-3 digit numbers (priority 4)
		{"01 曲目", EpisodeKey{1, 1}, true},
		{"2 曲目", EpisodeKey{1, 2}, true},
		{"10 曲目", EpisodeKey{1, 10}, true},
		{"010 曲目", EpisodeKey{1, 10}, true},
		{"05 终章", EpisodeKey{1, 5}, true},
		{"  3 标题", EpisodeKey{1, 3}, true},
		{"7", EpisodeKey{1, 7}, true},
		{"01.标题", EpisodeKey{1, 1}, true},
		{"2_标题", EpisodeKey{1, 2}, true},
		{"3-标题", EpisodeKey{1, 3}, true},
		{"4、标题", EpisodeKey{1, 4}, true},
		{"5,标题", EpisodeKey{1, 5}, true},
		{"6:标题", EpisodeKey{1, 6}, true},
		{"7：标题", EpisodeKey{1, 7}, true},
		{"8)标题", EpisodeKey{1, 8}, true},
		{"9）标题", EpisodeKey{1, 9}, true},
		{"10]标题", EpisodeKey{1, 10}, true},
		{"11】标题", EpisodeKey{1, 11}, true},
		{"12》标题", EpisodeKey{1, 12}, true},
		// Priority across mixed patterns
		{"第2集 S01E05", EpisodeKey{1, 2}, true},
		{"S01E05 第3集", EpisodeKey{1, 3}, true},
		{"S02E03 第1集", EpisodeKey{1, 1}, true},
		{"EP03 05", EpisodeKey{1, 3}, true},
		// Exclusions / misrecognitions
		{"第2季", EpisodeKey{}, false},
		{"第二季", EpisodeKey{}, false},
		{"第2部", EpisodeKey{}, false},
		{"第0集", EpisodeKey{}, false},
		{"720p", EpisodeKey{}, false},
		{"1080p", EpisodeKey{}, false},
		{"4K", EpisodeKey{}, false},
		{"2160p", EpisodeKey{}, false},
		{"2024", EpisodeKey{}, false},
		{"2024 年度", EpisodeKey{}, false},
		{"24 年", EpisodeKey{}, false},
		{"24 年 纪念", EpisodeKey{}, false},
		{"Season 2", EpisodeKey{}, false},
		{"Episode 5", EpisodeKey{}, false},
		{"S02", EpisodeKey{}, false},
		{"EP 05", EpisodeKey{}, false},
		{"E 05", EpisodeKey{}, false},
		{"type01", EpisodeKey{}, false},
		{"videoE05", EpisodeKey{}, false},
		{"E05x", EpisodeKey{}, false},
		{"xS01E02", EpisodeKey{}, false},
		{"S01E02x", EpisodeKey{}, false},
		{"S00E01", EpisodeKey{}, false},
		{"S01E00", EpisodeKey{}, false},
		{"S01E10000", EpisodeKey{}, false},
		{"E10000", EpisodeKey{}, false},
		{"EP10000", EpisodeKey{}, false},
		{"EP00", EpisodeKey{}, false},
		{"E00", EpisodeKey{}, false},
		{"花絮 2", EpisodeKey{}, false},
		{"花絮", EpisodeKey{}, false},
		{"", EpisodeKey{}, false},
	}
	for _, tc := range cases {
		got, ok := ParseEpisode(tc.name)
		if ok != tc.wantFound || (ok && got != tc.want) {
			t.Errorf("ParseEpisode(%q) = %+v, %v; want %+v, %v", tc.name, got, ok, tc.want, tc.wantFound)
		}
	}
}

func TestNaturalCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"第1集", "第2集", -1},
		{"第2集", "第10集", -1},
		{"第10集", "第2集", 1},
		{"Episode 2", "episode 10", -1},
		{"ABC", "abd", -1},
		{"abc", "ABC", 0},
		{"第2集", "第02集", 0},
		{"第02集", "第10集", -1},
		{"", "a", -1},
		{"同名", "同名", 0},
		{"花絮", "花絮 2", -1},
		{"花絮 2", "花絮 10", -1},
	}
	for _, tc := range cases {
		got := NaturalCompare(tc.a, tc.b)
		if (got < 0) != (tc.want < 0) || (got > 0) != (tc.want > 0) {
			t.Errorf("NaturalCompare(%q, %q) = %d, want sign of %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func item(name string) Entry {
	return Entry{Kind: "item", Name: name, CreatedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), ID: "id-" + name}
}

func folder(name string) Entry {
	e := item(name)
	e.Kind = "folder"
	return e
}

func sortNames(entries []Entry) []string {
	cloned := append([]Entry(nil), entries...)
	SortEntries(cloned)
	names := make([]string, len(cloned))
	for i, e := range cloned {
		names[i] = e.Name
	}
	return names
}

func TestCompareScenarios(t *testing.T) {
	cases := []struct {
		name    string
		entries []Entry
		want    []string
	}{
		{
			name: "中文集数",
			entries: []Entry{
				item("第10集"), item("第2集"), item("第1集"), item("第11集"),
			},
			want: []string{"第1集", "第2集", "第10集", "第11集"},
		},
		{
			name: "有集数在前",
			entries: []Entry{
				item("第10集"), item("花絮 10"), item("第2集"),
				item("花絮 2"), item("第1集"), item("花絮"),
			},
			want: []string{"第1集", "第2集", "第10集", "花絮", "花絮 2", "花絮 10"},
		},
		{
			name: "中文数字与话",
			entries: []Entry{
				item("第十集"), item("第二话"), item("第一集"),
			},
			want: []string{"第一集", "第二话", "第十集"},
		},
		{
			name: "季+集",
			entries: []Entry{
				item("S02E01"), item("S01E10"), item("S01E02"), item("S01E01"),
			},
			want: []string{"S01E01", "S01E02", "S01E10", "S02E01"},
		},
		{
			name: "EP/E",
			entries: []Entry{
				item("EP10"), item("ep2"), item("E01"),
			},
			want: []string{"E01", "ep2", "EP10"},
		},
		{
			name: "开头编号",
			entries: []Entry{
				item("10 曲目"), item("2 曲目"), item("01 曲目"),
			},
			want: []string{"01 曲目", "2 曲目", "10 曲目"},
		},
		{
			name: "跨模式",
			entries: []Entry{
				item("第2集"), item("EP03"), item("S01E04"), item("05 终章"),
			},
			want: []string{"第2集", "EP03", "S01E04", "05 终章"},
		},
		{
			name: "误识别排除",
			entries: []Entry{
				item("第10集"), item("第2季"), item("720p"), item("1080p"), item("2024 年度"),
			},
			want: []string{"第10集", "720p", "1080p", "2024 年度", "第2季"},
		},
		{
			name: "文件夹优先",
			entries: []Entry{
				folder("第10集"), folder("第2集"), item("第1集"),
			},
			want: []string{"第2集", "第10集", "第1集"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := sortNames(tc.entries); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("sorted = %v, want %v", got, tc.want)
			}
			// Input order must not affect the result.
			reversed := make([]Entry, len(tc.entries))
			for i := range tc.entries {
				reversed[i] = tc.entries[len(tc.entries)-1-i]
			}
			if got := sortNames(reversed); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("sorted reversed = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestCompareEpisodeTieBreakers(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	ep02 := Entry{Kind: "item", Name: "EP02", CreatedAt: base.Add(3 * time.Hour), ID: "00000000-0000-0000-0000-000000000030"}
	di2Late := Entry{Kind: "item", Name: "第2集", CreatedAt: base.Add(2 * time.Hour), ID: "00000000-0000-0000-0000-000000000010"}
	di02Early := Entry{Kind: "item", Name: "第02集", CreatedAt: base.Add(time.Hour), ID: "00000000-0000-0000-0000-000000000020"}

	got := sortNames([]Entry{di2Late, ep02, di02Early})
	want := []string{"EP02", "第02集", "第2集"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("tie-breaker sort = %v, want %v", got, want)
	}

	// Same episode and equal natural name (第2集 vs 第02集): created_at first.
	if c := Compare(di02Early, di2Late); c >= 0 {
		t.Fatalf("earlier created_at must sort first, got %d", c)
	}

	// Same episode, same natural name, same created_at: id ascending.
	sameTimeA := Entry{Kind: "item", Name: "同名", CreatedAt: base, ID: "00000000-0000-0000-0000-000000000001"}
	sameTimeB := Entry{Kind: "item", Name: "同名", CreatedAt: base, ID: "00000000-0000-0000-0000-000000000002"}
	if c := Compare(sameTimeA, sameTimeB); c >= 0 {
		t.Fatalf("id tie-breaker: Compare(A,B) = %d, want < 0", c)
	}
	if got := sortNames([]Entry{sameTimeB, sameTimeA}); !reflect.DeepEqual(got, []string{"同名", "同名"}) {
		t.Fatalf("unexpected names: %v", got)
	}

	// Folder grouping applies before episode comparison, and folders use the
	// same episode-aware ordering.
	if c := Compare(folder("第10集"), item("第1集")); c >= 0 {
		t.Fatalf("folder must sort before item, got %d", c)
	}
	if c := Compare(folder("第2集"), folder("第10集")); c >= 0 {
		t.Fatalf("folders must use episode ordering, got %d", c)
	}

	// Recognized episode always precedes unrecognized names regardless of
	// natural order.
	if c := Compare(item("第999集"), item("aaa")); c >= 0 {
		t.Fatalf("recognized episode must sort before unrecognized name, got %d", c)
	}
	if c := Compare(item("aaa"), item("第999集")); c <= 0 {
		t.Fatalf("unrecognized name must sort after recognized episode, got %d", c)
	}
}

func TestSortStableForEqualEntries(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	entry := Entry{Kind: "item", Name: "同名", CreatedAt: base, ID: "same-id"}
	type tagged struct {
		entry Entry
		seq   int
	}
	items := []tagged{
		{entry, 1},
		{entry, 2},
		{entry, 3},
	}
	Sort(items, func(t tagged) Entry { return t.entry })
	for i := range items {
		if items[i].seq != i+1 {
			t.Fatalf("stable sort broken: %+v", items)
		}
	}
}

func TestCompareAntisymmetry(t *testing.T) {
	entries := []Entry{
		folder("第10集"),
		folder("S02E01"),
		item("第2集"),
		item("EP03"),
		item("花絮"),
		item("720p"),
	}
	for _, a := range entries {
		for _, b := range entries {
			ab := Compare(a, b)
			ba := Compare(b, a)
			if ab != -ba {
				t.Fatalf("Compare(%q,%q)=%d but reverse=%d", a.Name, b.Name, ab, ba)
			}
		}
	}
}
