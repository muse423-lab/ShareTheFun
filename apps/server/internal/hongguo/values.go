package hongguo

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

// Flexible JSON helpers used by the real website/QR response mappers, which
// have to tolerate numeric fields encoded either as numbers or as strings.

func decodeObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, false
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return nil, false
	}
	return m, true
}

// decodeStringifiedObject accepts either a JSON object or a JSON string that
// itself contains a JSON object (some endpoint fields arrive stringified).
func decodeStringifiedObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	if m, ok := decodeObject(raw); ok {
		return m, true
	}
	if s, ok := rawString(raw); ok {
		s = strings.TrimSpace(s)
		if strings.HasPrefix(s, "{") {
			return decodeObject(json.RawMessage(s))
		}
	}
	return nil, false
}

func rawString(raw json.RawMessage) (string, bool) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return "", false
	}
	if t[0] == '"' {
		var s string
		if err := json.Unmarshal(t, &s); err == nil {
			return s, true
		}
		return "", false
	}
	var num json.Number
	dec := json.NewDecoder(bytes.NewReader(t))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return "", false
	}
	switch x := v.(type) {
	case json.Number:
		return x.String(), true
	case bool:
		return strconv.FormatBool(x), true
	default:
		_ = num
		return "", false
	}
}

func rawInt(raw json.RawMessage) (int, bool) {
	f, ok := rawFloat(raw)
	if !ok {
		return 0, false
	}
	return int(f), true
}

func rawFloat(raw json.RawMessage) (float64, bool) {
	s, ok := rawString(raw)
	if !ok {
		return 0, false
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return f, true
	}
	return 0, false
}

func rawBool(raw json.RawMessage) (bool, bool) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return false, false
	}
	var b bool
	if err := json.Unmarshal(t, &b); err == nil {
		return b, true
	}
	s, ok := rawString(t)
	if !ok {
		return false, false
	}
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "true", "1", "yes":
		return true, true
	case "false", "0", "no":
		return false, true
	}
	return false, false
}

func mapString(m map[string]json.RawMessage, keys ...string) string {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			if s, ok := rawString(raw); ok {
				if s = strings.TrimSpace(s); s != "" {
					return s
				}
			}
		}
	}
	return ""
}

func mapInt(m map[string]json.RawMessage, keys ...string) (int, bool) {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			if n, ok := rawInt(raw); ok {
				return n, true
			}
		}
	}
	return 0, false
}

func mapFloat(m map[string]json.RawMessage, keys ...string) (float64, bool) {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			if f, ok := rawFloat(raw); ok {
				return f, true
			}
		}
	}
	return 0, false
}

func mapBool(m map[string]json.RawMessage, keys ...string) (bool, bool) {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			if b, ok := rawBool(raw); ok {
				return b, true
			}
		}
	}
	return false, false
}

func mapObject(m map[string]json.RawMessage, keys ...string) (map[string]json.RawMessage, bool) {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			if obj, ok := decodeStringifiedObject(raw); ok {
				return obj, true
			}
		}
	}
	return nil, false
}

func mapSlice(m map[string]json.RawMessage, keys ...string) ([]json.RawMessage, bool) {
	for _, k := range keys {
		if raw, ok := m[k]; ok {
			t := bytes.TrimSpace(raw)
			if len(t) == 0 || bytes.Equal(t, []byte("null")) {
				continue
			}
			var arr []json.RawMessage
			if err := json.Unmarshal(t, &arr); err == nil {
				return arr, true
			}
		}
	}
	return nil, false
}

// mapNames extracts string names from an array whose entries are either
// strings or objects with a name/title field.
func mapNames(raw json.RawMessage) []string {
	var arr []json.RawMessage
	if err := json.Unmarshal(raw, &arr); err != nil {
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, el := range arr {
		if s, ok := rawString(el); ok {
			if s = strings.TrimSpace(s); s != "" {
				out = append(out, s)
			}
			continue
		}
		if obj, ok := decodeObject(el); ok {
			if s := mapString(obj, "name", "title", "text", "value"); s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}
