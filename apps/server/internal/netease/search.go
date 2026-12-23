package netease

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

const searchPageSize = 20

// SearchPlaylist is one playlist result row.
type SearchPlaylist struct {
	ID         int64
	Name       string
	Cover      string
	Creator    string
	TrackCount int
}

// SearchItem is one normalized NetEase search row.
type SearchItem struct {
	Kind     string // song | playlist
	Song     *Song
	Playlist *SearchPlaylist
}

type searchResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Result  struct {
		Songs         []struct {
			ID int64 `json:"id"`
		} `json:"songs"`
		SongCount int `json:"songCount"`
		Playlists []struct {
			ID          int64  `json:"id"`
			Name        string `json:"name"`
			CoverImgURL string `json:"coverImgUrl"`
			TrackCount  int    `json:"trackCount"`
			Creator     struct {
				Nickname string `json:"nickname"`
			} `json:"creator"`
		} `json:"playlists"`
		PlaylistCount int `json:"playlistCount"`
	} `json:"result"`
}

// Search searches songs (type "song") or playlists (type "playlist").
func (c *Client) Search(ctx context.Context, keyword, kind string, page int) ([]SearchItem, bool, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return nil, false, fmt.Errorf("%w: 请输入搜索关键词", ErrInvalidInput)
	}
	if page < 1 {
		page = 1
	}
	if kind == "" {
		kind = "song"
	}
	searchType := "1"
	switch kind {
	case "song":
		searchType = "1"
	case "playlist":
		searchType = "1000"
	default:
		return nil, false, fmt.Errorf("%w: 搜索类型只能是 song 或 playlist", ErrInvalidInput)
	}
	offset := (page - 1) * searchPageSize
	path := "/api/search/get/web?s=" + url.QueryEscape(keyword) +
		"&type=" + searchType + "&offset=" + strconv.Itoa(offset) + "&limit=" + strconv.Itoa(searchPageSize)
	var resp searchResponse
	if err := c.apiGet(ctx, path, &resp); err != nil {
		return nil, false, err
	}
	if resp.Code != 200 && resp.Code != 0 {
		return nil, false, fmt.Errorf("%w: 搜索接口返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	if kind == "song" {
		ids := make([]int64, 0, len(resp.Result.Songs))
		for _, s := range resp.Result.Songs {
			if s.ID > 0 {
				ids = append(ids, s.ID)
			}
		}
		songs, err := c.fetchSongDetails(ctx, ids)
		if err != nil {
			return nil, false, err
		}
		byID := make(map[int64]Song, len(songs))
		for _, s := range songs {
			byID[s.ID] = s
		}
		items := make([]SearchItem, 0, len(ids))
		for _, id := range ids {
			if s, ok := byID[id]; ok {
				song := s
				items = append(items, SearchItem{Kind: "song", Song: &song})
			}
		}
		hasMore := offset+len(ids) < resp.Result.SongCount
		return items, hasMore, nil
	}
	items := make([]SearchItem, 0, len(resp.Result.Playlists))
	for _, p := range resp.Result.Playlists {
		if p.ID <= 0 {
			continue
		}
		items = append(items, SearchItem{
			Kind: "playlist",
			Playlist: &SearchPlaylist{
				ID:         p.ID,
				Name:       strings.TrimSpace(p.Name),
				Cover:      httpsURL(strings.TrimSpace(p.CoverImgURL)),
				Creator:    strings.TrimSpace(p.Creator.Nickname),
				TrackCount: p.TrackCount,
			},
		})
	}
	hasMore := offset+len(resp.Result.Playlists) < resp.Result.PlaylistCount
	return items, hasMore, nil
}
