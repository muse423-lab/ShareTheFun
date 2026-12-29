package storage

import "time"

const fnosMetaTTL = 12 * time.Hour

type fnosMeta struct {
	title        string
	poster       string
	coverID      string
	fileName     string
	container    string
	size         int64
	typ          string
	seasonNumber int
}

type fnosMetaEntry struct {
	expires time.Time
	meta    fnosMeta
}

func fnosMetaKey(cfg Config, side, ns, guid string) string {
	return fnosConfigFingerprint(cfg) + ":" + side + ":" + ns + ":" + guid
}

func (s *Service) fnosLookupMeta(cfg Config, side, ns, guid string) (fnosMeta, bool) {
	if guid == "" {
		return fnosMeta{}, false
	}
	key := fnosMetaKey(cfg, side, ns, guid)
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.fnosMeta[key]
	if !ok || time.Now().After(entry.expires) {
		return fnosMeta{}, false
	}
	return entry.meta, true
}

func mergeFnosMeta(dst fnosMeta, src fnosMeta) fnosMeta {
	if src.title != "" {
		dst.title = src.title
	}
	if src.poster != "" {
		dst.poster = src.poster
	}
	if src.coverID != "" {
		dst.coverID = src.coverID
	}
	if src.fileName != "" {
		dst.fileName = src.fileName
	}
	if src.container != "" {
		dst.container = src.container
	}
	if src.size > 0 {
		dst.size = src.size
	}
	if src.typ != "" {
		dst.typ = src.typ
	}
	if src.seasonNumber > 0 {
		dst.seasonNumber = src.seasonNumber
	}
	return dst
}

func (s *Service) fnosStoreMeta(cfg Config, side, ns, guid string, meta fnosMeta) {
	if guid == "" {
		return
	}
	key := fnosMetaKey(cfg, side, ns, guid)
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fnosMeta == nil {
		s.fnosMeta = make(map[string]fnosMetaEntry)
	}
	entry, ok := s.fnosMeta[key]
	if ok && now.Before(entry.expires) {
		meta = mergeFnosMeta(entry.meta, meta)
	}
	s.fnosMeta[key] = fnosMetaEntry{expires: now.Add(fnosMetaTTL), meta: meta}
	if len(s.fnosMeta) > 20000 {
		for k, e := range s.fnosMeta {
			if now.After(e.expires) {
				delete(s.fnosMeta, k)
			}
		}
		if len(s.fnosMeta) > 20000 {
			s.fnosMeta = make(map[string]fnosMetaEntry)
		}
	}
}
