package hongguo

import (
	"context"
	"fmt"
	"strings"
)

// mockDrama extends Drama with its deterministic episode table.
type mockDrama struct {
	drama       Drama
	freeCount   int
	episodeSecs float64
}

// mockBroadCount is the number of broad-keyword dramas ("霸总"); it is larger
// than PageSize so pagination/load-more can be verified.
const mockBroadCount = 25

var mockCatalog = buildMockCatalog()

func buildMockCatalog() []mockDrama {
	out := make([]mockDrama, 0, mockBroadCount+3)
	for i := 1; i <= mockBroadCount; i++ {
		title := fmt.Sprintf("霸总追妻：第%d部", i)
		id := fmt.Sprintf("hg-2%03d", i)
		out = append(out, mockDrama{
			drama: Drama{
				ID:            id,
				Title:         title,
				Cover:         "https://img.hongguo.mock/" + id + ".jpg",
				Description:   fmt.Sprintf("豪门契约婚姻，她步步为营，他追妻火葬场（第%d部）。", i),
				Tags:          []string{"霸总", "甜宠", "短剧"},
				TotalEpisodes: 8,
			},
			freeCount:   8,
			episodeSecs: 120 + float64((i%5)*15),
		})
	}
	out = append(out,
		mockDrama{
			drama: Drama{
				ID:            "hg-1001",
				Title:         "重生之都市神医",
				Cover:         "https://img.hongguo.mock/hg-1001.jpg",
				Description:   "一根银针起死回生，重返都市守护所爱。",
				Tags:          []string{"重生", "都市", "神医"},
				TotalEpisodes: 10,
			},
			freeCount:   2,
			episodeSecs: 150,
		},
		mockDrama{
			drama: Drama{
				ID:            "hg-1002",
				Title:         "替嫁新娘的逆袭",
				Cover:         "https://img.hongguo.mock/hg-1002.jpg",
				Description:   "代姐出嫁却意外收获真心，小娇妻强势逆袭。",
				Tags:          []string{"先婚后爱", "逆袭", "短剧"},
				TotalEpisodes: 6,
			},
			freeCount:   6,
			episodeSecs: 180,
		},
		mockDrama{
			drama: Drama{
				ID:            "hg-1003",
				Title:         "凤临天下",
				Cover:         "https://img.hongguo.mock/hg-1003.jpg",
				Description:   "深宫权谋，冷宫弃女一步步登上后位。",
				Tags:          []string{"古装", "宫斗", "权谋"},
				TotalEpisodes: 12,
			},
			freeCount:   4,
			episodeSecs: 200,
		},
	)
	return out
}

// MockProvider serves a deterministic built-in catalog for development and
// tests when no upstream base URL is configured.
type MockProvider struct{}

// NewMockProvider returns the built-in mock provider.
func NewMockProvider() *MockProvider { return &MockProvider{} }

func (m *MockProvider) findDrama(dramaID string) *mockDrama {
	for i := range mockCatalog {
		if mockCatalog[i].drama.ID == dramaID {
			return &mockCatalog[i]
		}
	}
	return nil
}

func (m *MockProvider) episodeAt(d *mockDrama, number int) Episode {
	id := fmt.Sprintf("%s-ep-%d", d.drama.ID, number)
	return Episode{
		ID:       id,
		Number:   number,
		Title:    fmt.Sprintf("第%d集", number),
		Duration: d.episodeSecs,
		Cover:    d.drama.Cover,
		Locked:   number > d.freeCount,
	}
}

func (m *MockProvider) Search(_ context.Context, q string, page int, _ string) ([]Drama, bool, error) {
	q, err := ValidateSearchQuery(q, page)
	if err != nil {
		return nil, false, err
	}
	needle := strings.ToLower(q)
	matches := make([]Drama, 0, len(mockCatalog))
	for _, d := range mockCatalog {
		if mockDramaMatches(&d, needle) {
			drama := d.drama
			drama.Tags = append([]string(nil), d.drama.Tags...)
			matches = append(matches, drama)
		}
	}
	start := (page - 1) * PageSize
	if start >= len(matches) {
		return []Drama{}, false, nil
	}
	end := start + PageSize
	if end > len(matches) {
		end = len(matches)
	}
	items := append([]Drama(nil), matches[start:end]...)
	return items, end < len(matches), nil
}

func mockDramaMatches(d *mockDrama, needle string) bool {
	if strings.Contains(strings.ToLower(d.drama.Title), needle) ||
		strings.Contains(strings.ToLower(d.drama.Description), needle) {
		return true
	}
	for _, tag := range d.drama.Tags {
		if strings.Contains(strings.ToLower(tag), needle) {
			return true
		}
	}
	return false
}

func (m *MockProvider) Episodes(_ context.Context, dramaID string, _ string) (*EpisodesResult, error) {
	dramaID = strings.TrimSpace(dramaID)
	if !ValidID(dramaID) {
		return nil, fmt.Errorf("%w: 短剧 ID 不正确", ErrInvalidInput)
	}
	d := m.findDrama(dramaID)
	if d == nil {
		return nil, fmt.Errorf("%w: 短剧不存在", ErrNotFound)
	}
	episodes := make([]Episode, 0, d.drama.TotalEpisodes)
	for n := 1; n <= d.drama.TotalEpisodes; n++ {
		episodes = append(episodes, m.episodeAt(d, n))
	}
	return &EpisodesResult{
		DramaID:     d.drama.ID,
		Title:       d.drama.Title,
		Cover:       d.drama.Cover,
		Description: d.drama.Description,
		Episodes:    episodes,
	}, nil
}

func (m *MockProvider) Play(_ context.Context, dramaID, episodeID, _ string) (*PlayInfo, error) {
	dramaID = strings.TrimSpace(dramaID)
	episodeID = strings.TrimSpace(episodeID)
	if !ValidID(dramaID) || !ValidID(episodeID) {
		return nil, fmt.Errorf("%w: 短剧或剧集 ID 不正确", ErrInvalidInput)
	}
	d := m.findDrama(dramaID)
	if d == nil {
		return nil, fmt.Errorf("%w: 短剧不存在", ErrNotFound)
	}
	var found *Episode
	for n := 1; n <= d.drama.TotalEpisodes; n++ {
		ep := m.episodeAt(d, n)
		if ep.ID == episodeID {
			found = &ep
			break
		}
	}
	if found == nil {
		return nil, fmt.Errorf("%w: 剧集不存在", ErrNotFound)
	}
	if found.Locked {
		return nil, fmt.Errorf("%w: 该剧集为受限剧集，暂不可播放", ErrLocked)
	}
	return &PlayInfo{
		URL:      "https://media.hongguo.mock/drama/" + d.drama.ID + "/" + found.ID + ".m3u8",
		Duration: found.Duration,
	}, nil
}
