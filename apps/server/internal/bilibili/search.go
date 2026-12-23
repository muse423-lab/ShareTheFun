package bilibili

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const searchPageSize = 20

var (
	wbiMixinKeyEncTab = []int{
		46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
		27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
		37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
		22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
	}
	htmlTagRe      = regexp.MustCompile(`<[^>]*>`)
	searchDuration = regexp.MustCompile(`^(\d+):(\d+)$`)
	searchDurationH = regexp.MustCompile(`^(\d+):(\d+):(\d+)$`)
)

// SearchItem is one normalized Bilibili search result row.
type SearchItem struct {
	Kind      string // video | bangumi | live
	Title     string
	Cover     string
	Author    string
	Bvid      string
	SeasonID  int64
	LiveRoom  int64
	Duration  float64
	Online    int
	IndexShow string
}

type wbiNavResponse struct {
	Code int `json:"code"`
	Data struct {
		WbiImg struct {
			ImgURL string `json:"img_url"`
			SubURL string `json:"sub_url"`
		} `json:"wbi_img"`
	} `json:"data"`
}

func (c *Client) wbiSearchKey(ctx context.Context) (string, error) {
	c.wbiMu.Lock()
	if c.wbiKey != "" && time.Now().Before(c.wbiExpires) {
		key := c.wbiKey
		c.wbiMu.Unlock()
		return key, nil
	}
	c.wbiMu.Unlock()

	var nav wbiNavResponse
	if err := c.apiGet(ctx, "/x/web-interface/nav", &nav, refererBase); err != nil {
		return "", err
	}
	img := strings.TrimSuffix(path.Base(nav.Data.WbiImg.ImgURL), path.Ext(nav.Data.WbiImg.ImgURL))
	sub := strings.TrimSuffix(path.Base(nav.Data.WbiImg.SubURL), path.Ext(nav.Data.WbiImg.SubURL))
	if img == "" || sub == "" {
		return "", fmt.Errorf("%w: 无法获取 B 站搜索签名密钥", ErrUpstream)
	}
	raw := img + sub
	var b strings.Builder
	for _, idx := range wbiMixinKeyEncTab {
		if idx >= 0 && idx < len(raw) && b.Len() < 32 {
			b.WriteByte(raw[idx])
		}
	}
	key := b.String()
	c.wbiMu.Lock()
	c.wbiKey = key
	c.wbiExpires = time.Now().Add(30 * time.Minute)
	c.wbiMu.Unlock()
	return key, nil
}

func (c *Client) wbiSignedQuery(ctx context.Context, params url.Values) (string, error) {
	key, err := c.wbiSearchKey(ctx)
	if err != nil {
		return "", err
	}
	clean := url.Values{}
	for k, vals := range params {
		if len(vals) == 0 {
			continue
		}
		v := vals[0]
		v = strings.NewReplacer("!", "", "'", "", "(", "", ")", "", "*", "").Replace(v)
		clean.Set(k, v)
	}
	clean.Set("wts", strconv.FormatInt(time.Now().Unix(), 10))
	query := clean.Encode()
	sum := md5.Sum([]byte(query + key))
	clean.Set("w_rid", hex.EncodeToString(sum[:]))
	return clean.Encode(), nil
}

func parseSearchDuration(raw string) float64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if m := searchDurationH.FindStringSubmatch(raw); len(m) == 4 {
		h, _ := strconv.Atoi(m[1])
		mi, _ := strconv.Atoi(m[2])
		s, _ := strconv.Atoi(m[3])
		return float64(h*3600 + mi*60 + s)
	}
	if m := searchDuration.FindStringSubmatch(raw); len(m) == 3 {
		mi, _ := strconv.Atoi(m[1])
		s, _ := strconv.Atoi(m[2])
		return float64(mi*60 + s)
	}
	if n, err := strconv.ParseFloat(raw, 64); err == nil {
		return n
	}
	return 0
}

func cleanSearchText(s string) string {
	return strings.TrimSpace(html.UnescapeString(htmlTagRe.ReplaceAllString(s, "")))
}

func httpsCover(raw string) string {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "//") {
		return "https:" + raw
	}
	return strings.Replace(raw, "http://", "https://", 1)
}

func parseSearchDurationJSON(raw json.RawMessage) float64 {
	raw = rawTrim(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return 0
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return parseSearchDuration(s)
	}
	var n float64
	if err := json.Unmarshal(raw, &n); err == nil {
		return n
	}
	return 0
}

func rawTrim(raw json.RawMessage) json.RawMessage {
	return json.RawMessage(strings.TrimSpace(string(raw)))
}

func decodeRawString(raw json.RawMessage, fallback string) string {
	raw = rawTrim(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return fallback
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	return fallback
}

func decodeRawInt64(raw json.RawMessage) int64 {
	raw = rawTrim(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return 0
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		n, _ := strconv.ParseInt(s, 10, 64)
		return n
	}
	var n int64
	if err := json.Unmarshal(raw, &n); err == nil {
		return n
	}
	return 0
}

type wbiSearchResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Page      int             `json:"page"`
		NumPages  int             `json:"numPages"`
		NumResults int            `json:"numResults"`
		Result    json.RawMessage `json:"result"`
	} `json:"data"`
}

func (c *Client) searchType(ctx context.Context, keyword, searchType string, page int) ([]SearchItem, bool, error) {
	params := url.Values{}
	params.Set("search_type", searchType)
	params.Set("keyword", keyword)
	params.Set("page", strconv.Itoa(page))
	params.Set("page_size", strconv.Itoa(searchPageSize))
	if searchType == "video" {
		params.Set("order", "totalrank")
	}
	query, err := c.wbiSignedQuery(ctx, params)
	if err != nil {
		return nil, false, err
	}
	var resp wbiSearchResponse
	if err := c.apiGet(ctx, "/x/web-interface/wbi/search/type?"+query, &resp, "https://search.bilibili.com/"); err != nil {
		return nil, false, err
	}
	if resp.Code != 0 {
		return nil, false, fmt.Errorf("%w: B 站搜索返回错误（%d %s）", ErrUpstream, resp.Code, strings.TrimSpace(resp.Message))
	}
	var rows []map[string]json.RawMessage
	if len(resp.Data.Result) > 0 && string(rawTrim(resp.Data.Result)) != "null" {
		_ = json.Unmarshal(resp.Data.Result, &rows)
	}
	items := make([]SearchItem, 0, len(rows))
	switch searchType {
	case "video":
		for _, row := range rows {
			bvid := decodeRawString(row["bvid"], "")
			if !ValidBvid(bvid) {
				continue
			}
			items = append(items, SearchItem{
				Kind:     "video",
				Title:    cleanSearchText(decodeRawString(row["title"], "")),
				Cover:    httpsCover(decodeRawString(row["pic"], "")),
				Author:   cleanSearchText(decodeRawString(row["author"], "")),
				Bvid:     bvid,
				Duration: parseSearchDurationJSON(row["duration"]),
			})
		}
	case "media_bangumi":
		for _, row := range rows {
			seasonID := decodeRawInt64(row["season_id"])
			if seasonID <= 0 {
				seasonID = decodeRawInt64(row["media_id"])
			}
			title := cleanSearchText(decodeRawString(row["title"], ""))
			if seasonID <= 0 || title == "" {
				continue
			}
			items = append(items, SearchItem{
				Kind:      "bangumi",
				Title:     title,
				Cover:     httpsCover(decodeRawString(row["cover"], "")),
				Author:    cleanSearchText(decodeRawString(row["areas"], "")),
				SeasonID:  seasonID,
				IndexShow: cleanSearchText(decodeRawString(row["index_show"], "")),
			})
		}
	case "live_room":
		for _, row := range rows {
			roomID := decodeRawInt64(row["roomid"])
			title := cleanSearchText(decodeRawString(row["title"], ""))
			if roomID <= 0 || title == "" {
				continue
			}
			items = append(items, SearchItem{
				Kind:     "live",
				Title:    title,
				Cover:    httpsCover(decodeRawString(row["cover"], "")),
				Author:   cleanSearchText(decodeRawString(row["uname"], "")),
				LiveRoom: roomID,
				Online:   int(decodeRawInt64(row["online"])),
			})
		}
	}
	hasMore := resp.Data.NumPages > page || (resp.Data.NumPages == 0 && len(items) >= searchPageSize)
	return items, hasMore, nil
}

// Search returns normalized videos/bangumi/live rooms for a keyword. kind is
// "all", "video", "bangumi" or "live".
func (c *Client) Search(ctx context.Context, keyword, kind string, page int) ([]SearchItem, bool, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return nil, false, fmt.Errorf("%w: 请输入搜索关键词", ErrInvalidInput)
	}
	if page < 1 {
		page = 1
	}
	switch kind {
	case "video", "bangumi", "live":
		searchType := map[string]string{
			"video":   "video",
			"bangumi": "media_bangumi",
			"live":    "live_room",
		}[kind]
		return c.searchType(ctx, keyword, searchType, page)
	case "", "all":
		var all []SearchItem
		hasMore := false
		// Sequential calls keep upstream load predictable and preserve the
		// stable video -> bangumi -> live ordering in the combined list.
		for _, searchType := range []string{"video", "media_bangumi", "live_room"} {
			items, more, err := c.searchType(ctx, keyword, searchType, page)
			if err != nil {
				if len(all) > 0 {
					// Partial aggregate result is still useful; surface a
					// successful partial page.
					continue
				}
				return nil, false, err
			}
			all = append(all, items...)
			hasMore = hasMore || more
		}
		return all, hasMore, nil
	default:
		return nil, false, fmt.Errorf("%w: 搜索类型不正确", ErrInvalidInput)
	}
}
