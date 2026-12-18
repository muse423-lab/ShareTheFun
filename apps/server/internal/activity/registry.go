package activity

import (
	"net/url"
	"strings"
)

// Registry holds all compiled-in activities keyed by kind.
type Registry struct {
	byKind map[string]Activity
}

func NewRegistry() *Registry {
	r := &Registry{byKind: make(map[string]Activity)}
	r.Register(WatchActivity{})
	r.Register(ListenActivity{})
	r.Register(ScreenActivity{})
	r.Register(GomokuActivity{})
	r.Register(DrawActivity{})
	r.Register(XiangqiActivity{})
	r.Register(WeiqiActivity{})
	r.Register(DoudizhuActivity{})
	return r
}

func (r *Registry) Register(a Activity) {
	r.byKind[a.Kind()] = a
}

func (r *Registry) Get(kind string) (Activity, bool) {
	a, ok := r.byKind[kind]
	return a, ok
}

// validateMediaURL only accepts http(s) URLs or server-relay paths.
func validateMediaURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 {
		return "", userErr("invalid_url", "链接格式不正确")
	}
	if strings.HasPrefix(raw, "/api/v1/relay/") {
		return raw, nil
	}
	u, err := url.ParseRequestURI(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", userErr("invalid_url", "只支持 http/https 链接")
	}
	return raw, nil
}
