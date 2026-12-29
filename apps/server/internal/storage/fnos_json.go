package storage

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// fnosNormKey normalizes an upstream JSON field name so camelCase, snake_case
// and case differences all match the same alias.
func fnosNormKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if r == '_' || r == '-' || r == ' ' {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func fnosGet(m map[string]any, aliases ...string) (any, bool) {
	if len(m) == 0 {
		return nil, false
	}
	for _, alias := range aliases {
		if v, ok := m[alias]; ok {
			return v, true
		}
	}
	wanted := make(map[string]bool, len(aliases))
	for _, alias := range aliases {
		wanted[fnosNormKey(alias)] = true
	}
	for k, v := range m {
		if wanted[fnosNormKey(k)] {
			return v, true
		}
	}
	return nil, false
}

func fnosRawGet(m map[string]json.RawMessage, aliases ...string) (json.RawMessage, bool) {
	if len(m) == 0 {
		return nil, false
	}
	for _, alias := range aliases {
		if v, ok := m[alias]; ok {
			return v, true
		}
	}
	wanted := make(map[string]bool, len(aliases))
	for _, alias := range aliases {
		wanted[fnosNormKey(alias)] = true
	}
	for k, v := range m {
		if wanted[fnosNormKey(k)] {
			return v, true
		}
	}
	return nil, false
}

func fnosDecodeAny(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func fnosDecodeMap(raw []byte) (map[string]any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return map[string]any{}, nil
	}
	v, err := fnosDecodeAny(trimmed)
	if err != nil {
		return nil, err
	}
	switch x := v.(type) {
	case map[string]any:
		return x, nil
	case []any:
		for _, item := range x {
			if m, ok := item.(map[string]any); ok {
				return m, nil
			}
		}
		return map[string]any{}, nil
	default:
		return map[string]any{}, nil
	}
}

func fnosAnyString(v any) string {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case json.Number:
		return strings.TrimSpace(x.String())
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case float32:
		return strconv.FormatFloat(float64(x), 'f', -1, 32)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		if x {
			return "true"
		}
		return "false"
	default:
		return ""
	}
}

func fnosStr(m map[string]any, aliases ...string) string {
	if v, ok := fnosGet(m, aliases...); ok {
		return fnosAnyString(v)
	}
	return ""
}

func fnosGetMap(m map[string]any, aliases ...string) (map[string]any, bool) {
	v, ok := fnosGet(m, aliases...)
	if !ok {
		return nil, false
	}
	mm, ok := v.(map[string]any)
	return mm, ok
}

func fnosAnyFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case float64:
		return x, true
	case float32:
		return float64(x), true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0, false
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return f, true
		}
		return 0, false
	default:
		return 0, false
	}
}

func fnosFirstIntInString(s string) (int, bool) {
	var b strings.Builder
	started := false
	for _, r := range s {
		if r >= '0' && r <= '9' {
			started = true
			b.WriteRune(r)
			continue
		}
		if started {
			break
		}
	}
	if b.Len() == 0 {
		return 0, false
	}
	n, err := strconv.Atoi(b.String())
	if err != nil {
		return 0, false
	}
	return n, true
}

func fnosAnyInt(v any) (int, bool) {
	if f, ok := fnosAnyFloat(v); ok {
		return int(f), true
	}
	if s, ok := v.(string); ok {
		if n, ok := fnosFirstIntInString(s); ok {
			return n, true
		}
	}
	return 0, false
}

func fnosNum(m map[string]any, aliases ...string) (float64, bool) {
	if v, ok := fnosGet(m, aliases...); ok {
		return fnosAnyFloat(v)
	}
	return 0, false
}

func fnosInt(m map[string]any, aliases ...string) (int, bool) {
	if v, ok := fnosGet(m, aliases...); ok {
		return fnosAnyInt(v)
	}
	return 0, false
}

func fnosAnyBool(v any) (bool, bool) {
	switch x := v.(type) {
	case bool:
		return x, true
	case json.Number:
		f, err := x.Float64()
		if err != nil {
			return false, false
		}
		return f != 0, true
	case float64:
		return x != 0, true
	case string:
		switch strings.ToLower(strings.TrimSpace(x)) {
		case "true", "1", "yes", "y":
			return true, true
		case "false", "0", "no", "n":
			return false, true
		}
	}
	return false, false
}

func fnosBool(m map[string]any, aliases ...string) (bool, bool) {
	if v, ok := fnosGet(m, aliases...); ok {
		return fnosAnyBool(v)
	}
	return false, false
}

func fnosAnyStringList(v any, nameKeys ...string) []string {
	if len(nameKeys) == 0 {
		nameKeys = []string{"name", "title", "nickname"}
	}
	out := make([]string, 0)
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s != "" {
			out = append(out, s)
		}
	}
	switch x := v.(type) {
	case string:
		add(x)
	case []any:
		for _, item := range x {
			switch it := item.(type) {
			case string:
				add(it)
			case map[string]any:
				if s := fnosStr(it, nameKeys...); s != "" {
					add(s)
				}
			default:
				if s := fnosAnyString(it); s != "" {
					add(s)
				}
			}
		}
	case map[string]any:
		if s := fnosStr(x, nameKeys...); s != "" {
			add(s)
		}
	default:
		if s := fnosAnyString(x); s != "" && !isJSONNumber(v) {
			add(s)
		}
	}
	return out
}

func isJSONNumber(v any) bool {
	switch v.(type) {
	case json.Number, float64, float32, int, int64:
		return true
	default:
		return false
	}
}

func fnosContainsAny(s string, needles ...string) bool {
	for _, n := range needles {
		if n != "" && strings.Contains(s, n) {
			return true
		}
	}
	return false
}

func fnosBizError(code int, msg string) error {
	lower := strings.ToLower(msg)
	if code == 401 || code == 403 || fnosContainsAny(lower,
		"token", "login", "auth", "unauthor", "forbidden", "permission",
		"session", "expired", "password", "username", "credential", "invalid user",
		"登录", "鉴权", "令牌", "失效", "过期", "未授权", "无权限", "密码", "账号", "认证",
	) {
		return fmt.Errorf("%w: fnOS 鉴权失败", ErrPermission)
	}
	if code == 404 || code == 410 || fnosContainsAny(lower,
		"not found", "not exist", "no such", "不存在", "找不到",
	) {
		return fmt.Errorf("%w: fnOS 资源不存在", ErrNotFound)
	}
	return fmt.Errorf("%w: fnOS 上游错误码 %d", ErrUpstream, code)
}

// fnosParseEnvelope unwraps the standard {code, data, msg} upstream response.
// A non-zero business code is mapped to ErrPermission/ErrNotFound/ErrUpstream;
// raw upstream messages are never embedded in returned errors.
func fnosParseEnvelope(raw []byte) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("%w: fnOS 上游返回空响应", ErrUpstream)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &top); err != nil {
		if trimmed[0] == '[' || trimmed[0] == '"' {
			return json.RawMessage(append([]byte(nil), trimmed...)), nil
		}
		return nil, fmt.Errorf("%w: fnOS 上游响应无法解析", ErrUpstream)
	}
	if codeRaw, ok := fnosRawGet(top, "code", "errcode", "error_code", "errorCode"); ok {
		if codeStr := strings.TrimSpace(string(codeRaw)); codeStr != "" && codeStr != "null" {
			var codeAny any
			if err := json.Unmarshal(codeRaw, &codeAny); err == nil {
				if code, okNum := fnosAnyInt(codeAny); okNum && code != 0 {
					msg := ""
					if msgRaw, okMsg := fnosRawGet(top, "msg", "message", "error", "errMsg", "errmsg", "error_message"); okMsg {
						var msgAny any
						if err := json.Unmarshal(msgRaw, &msgAny); err == nil {
							if mm, okMap := msgAny.(map[string]any); okMap {
								msg = fnosStr(mm, "message", "msg", "error")
							}
							if msg == "" {
								msg = fnosAnyString(msgAny)
							}
						}
					}
					return nil, fnosBizError(code, msg)
				}
			}
		}
	}
	if dataRaw, ok := fnosRawGet(top, "data", "result"); ok {
		return dataRaw, nil
	}
	if _, hasCode := fnosRawGet(top, "code", "errcode", "error_code", "errorCode"); hasCode {
		return json.RawMessage("null"), nil
	}
	return json.RawMessage(append([]byte(nil), trimmed...)), nil
}

type fnosPageInfo struct {
	Total      int
	HasTotal   bool
	HasMore    bool
	HasMoreSet bool
}

func fnosCollectPageInfo(m map[string]any, info *fnosPageInfo) {
	if info == nil || len(m) == 0 {
		return
	}
	if !info.HasTotal {
		if v, ok := fnosGet(m, "total", "totalCount", "total_count", "totalNum", "total_num"); ok {
			if n, okInt := fnosAnyInt(v); okInt && n >= 0 {
				info.Total = n
				info.HasTotal = true
			}
		}
	}
	if !info.HasMoreSet {
		if v, ok := fnosGet(m, "hasMore", "has_more", "hasNext", "has_next"); ok {
			if b, okBool := fnosAnyBool(v); okBool {
				info.HasMore = b
				info.HasMoreSet = true
			}
		}
	}
	if p, ok := fnosGetMap(m, "pagination", "pageInfo", "page_info", "pager"); ok {
		fnosCollectPageInfo(p, info)
	}
}

func fnosLooksLikeSingleEntity(m map[string]any) bool {
	if len(m) == 0 {
		return false
	}
	if fnosMapGUID(m) != "" {
		return true
	}
	if fnosStr(m, "type", "title", "name", "media_guid", "mediaGuid") != "" {
		return true
	}
	return false
}

var fnosListKeys = []string{
	"list", "items", "records", "rows", "tracks", "albums", "playlists",
	"episodes", "seasons", "results", "songs", "videos", "data",
}

func fnosObjectsFromMap(m map[string]any, info *fnosPageInfo, depth int) ([]map[string]any, bool) {
	if depth > 4 || len(m) == 0 {
		return nil, false
	}
	fnosCollectPageInfo(m, info)
	for _, k := range fnosListKeys {
		val, ok := fnosGet(m, k)
		if !ok {
			continue
		}
		switch x := val.(type) {
		case []any:
			out := make([]map[string]any, 0, len(x))
			for _, item := range x {
				if mm, ok := item.(map[string]any); ok {
					out = append(out, mm)
				}
			}
			return out, true
		case map[string]any:
			if nested, found := fnosObjectsFromMap(x, info, depth+1); found {
				return nested, true
			}
		}
	}
	if fnosLooksLikeSingleEntity(m) {
		return []map[string]any{m}, true
	}
	return nil, false
}

func fnosExtractObjects(raw json.RawMessage) ([]map[string]any, fnosPageInfo, error) {
	info := fnosPageInfo{}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return []map[string]any{}, info, nil
	}
	v, err := fnosDecodeAny(trimmed)
	if err != nil {
		return nil, info, fmt.Errorf("%w: fnOS 上游响应无法解析", ErrUpstream)
	}
	switch x := v.(type) {
	case []any:
		out := make([]map[string]any, 0, len(x))
		for _, item := range x {
			if mm, ok := item.(map[string]any); ok {
				out = append(out, mm)
			}
		}
		return out, info, nil
	case map[string]any:
		if out, found := fnosObjectsFromMap(x, &info, 0); found {
			return out, info, nil
		}
		return []map[string]any{}, info, nil
	default:
		return []map[string]any{}, info, nil
	}
}

func fnosMapGUID(m map[string]any) string {
	return fnosStr(m, "guid", "id", "uuid", "itemGuid", "item_guid",
		"seriesGuid", "series_guid", "seasonGuid", "season_guid",
		"episodeGuid", "episode_guid", "trackGuid", "track_guid",
		"albumGuid", "album_guid", "playlistGuid", "playlist_guid")
}

func fnosMapTitle(m map[string]any) string {
	return fnosStr(m, "title", "name", "itemName", "item_name",
		"displayName", "display_name", "trackName", "track_name",
		"albumName", "album_name", "playlistName", "playlist_name",
		"seasonName", "season_name", "seasonTitle", "season_title")
}

// fnosUnwrapEntity returns the nested entity object when the outer object is a
// wrapper without its own guid/title (e.g. {"track": {...}}).
func fnosUnwrapEntity(m map[string]any, nestedKeys ...string) map[string]any {
	if m == nil {
		return nil
	}
	if fnosMapGUID(m) != "" || fnosMapTitle(m) != "" {
		return m
	}
	for _, k := range nestedKeys {
		if inner, ok := fnosGetMap(m, k); ok {
			if inner2 := fnosUnwrapEntity(inner, nestedKeys...); inner2 != nil {
				return inner2
			}
		}
	}
	return m
}

// fnosUnwrapMusicEntity tolerates list wrappers such as
// {"id":"rel-1","track":{...}}: when the outer object only carries wrapper
// metadata, the nested music entity is preferred.
func fnosUnwrapMusicEntity(m map[string]any, nestedKeys ...string) map[string]any {
	if m == nil {
		return nil
	}
	for _, k := range nestedKeys {
		if inner, ok := fnosGetMap(m, k); ok {
			if (fnosMapGUID(inner) != "" || fnosMapTitle(inner) != "") &&
				(fnosMapTitle(m) == "" || fnosMapGUID(m) == "") {
				return fnosUnwrapMusicEntity(inner, nestedKeys...)
			}
		}
	}
	if fnosMapGUID(m) != "" || fnosMapTitle(m) != "" {
		return m
	}
	for _, k := range nestedKeys {
		if inner, ok := fnosGetMap(m, k); ok {
			return fnosUnwrapMusicEntity(inner, nestedKeys...)
		}
	}
	return m
}

func fnosRawItemKey(item map[string]any) string {
	m := fnosUnwrapMusicEntity(item, "track", "song", "music", "media", "album", "playlist", "item")
	if g := fnosMapGUID(m); g != "" {
		return "g:" + g
	}
	b, err := json.Marshal(item)
	if err != nil {
		return fmt.Sprintf("j:%p", item)
	}
	return "j:" + string(b)
}
