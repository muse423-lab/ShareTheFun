package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"

	"github.com/google/uuid"

	"sharethefun/server/internal/db"
	"sharethefun/server/internal/hongguo"
)

const (
	hongguoProfileBackfillBackoff    = 5 * time.Minute
	hongguoProfileBackfillMaxEntries = 1024
)

func (s *Server) hongguoProfileProvider() (hongguo.ProfileProvider, bool) {
	if s == nil || s.hongguo == nil {
		return nil, false
	}
	provider, ok := s.hongguo.(hongguo.ProfileProvider)
	return provider, ok
}

func hongguoAvatarMissing(binding *db.UserBinding) bool {
	if binding == nil {
		return false
	}
	if binding.AvatarUrl == nil {
		return true
	}
	return strings.TrimSpace(*binding.AvatarUrl) == ""
}

func hongguoProfileBackfillKey(userID uuid.UUID, credential string) string {
	sum := sha256.Sum256([]byte(credential))
	return userID.String() + ":" + hex.EncodeToString(sum[:16])
}

func (s *Server) hongguoProfileBackfillSuppressed(userID uuid.UUID, credential string) bool {
	if s == nil {
		return false
	}
	key := hongguoProfileBackfillKey(userID, credential)
	s.hongguoProfileBackfillMu.Lock()
	defer s.hongguoProfileBackfillMu.Unlock()
	if s.hongguoProfileBackfillNext == nil {
		return false
	}
	next, ok := s.hongguoProfileBackfillNext[key]
	if !ok {
		return false
	}
	if time.Now().Before(next) {
		return true
	}
	delete(s.hongguoProfileBackfillNext, key)
	return false
}

func (s *Server) markHongguoProfileBackfillRetry(userID uuid.UUID, credential string) {
	if s == nil {
		return
	}
	key := hongguoProfileBackfillKey(userID, credential)
	s.hongguoProfileBackfillMu.Lock()
	defer s.hongguoProfileBackfillMu.Unlock()
	if s.hongguoProfileBackfillNext == nil {
		s.hongguoProfileBackfillNext = make(map[string]time.Time)
	}
	if len(s.hongguoProfileBackfillNext) >= hongguoProfileBackfillMaxEntries {
		s.hongguoProfileBackfillNext = make(map[string]time.Time)
	}
	s.hongguoProfileBackfillNext[key] = time.Now().Add(hongguoProfileBackfillBackoff)
}

func (s *Server) clearHongguoProfileBackfill(userID uuid.UUID, credential string) {
	if s == nil {
		return
	}
	key := hongguoProfileBackfillKey(userID, credential)
	s.hongguoProfileBackfillMu.Lock()
	defer s.hongguoProfileBackfillMu.Unlock()
	delete(s.hongguoProfileBackfillNext, key)
}

// backfillHongguoBinding fills a missing Hongguo avatar (and default/empty
// display name) from the stored encrypted credential. Failures are silent and
// never overwrite a concurrently refreshed avatar or credential.
func (s *Server) backfillHongguoBinding(ctx context.Context, row db.UserBinding) db.UserBinding {
	if s == nil || row.Platform != "hongguo" || !hongguoAvatarMissing(&row) {
		return row
	}
	provider, ok := s.hongguoProfileProvider()
	if !ok || s.bindingBox == nil || s.queries == nil {
		return row
	}
	if s.hongguoProfileBackfillSuppressed(row.UserID, row.Credential) {
		return row
	}
	raw, err := s.bindingBox.Open(row.Credential)
	if err != nil {
		if s.log != nil {
			s.log.Warn("hongguo profile backfill credential", "errorClass", "credential_open")
		}
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	cookie, token := hongguo.ParseCredential(string(raw))
	cookie = strings.TrimSpace(cookie)
	token = strings.TrimSpace(token)
	if cookie == "" && token == "" {
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	profile, err := provider.HongguoProfile(ctx, cookie, token)
	if err != nil {
		if s.log != nil {
			s.log.Warn("hongguo profile backfill", "platform", "hongguo", "errorClass", hongguoSMSUpstreamErrorClass(err))
		}
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	if profile == nil {
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	avatar := hongguo.NormalizeAvatarURL(profile.Avatar)
	profileName := cleanHongguoSMSText(profile.UserName, 200)
	if avatar == "" && profileName == "" {
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	current, err := s.queries.GetUserBinding(ctx, db.GetUserBindingParams{
		UserID:   row.UserID,
		Platform: "hongguo",
	})
	if err != nil {
		if s.log != nil {
			s.log.Warn("hongguo profile backfill recheck", "errorClass", "database")
		}
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return row
	}
	if current.Credential != row.Credential {
		return current
	}
	if !hongguoAvatarMissing(&current) {
		s.clearHongguoProfileBackfill(row.UserID, row.Credential)
		return current
	}
	displayName := current.DisplayName
	updateName := false
	trimmedName := strings.TrimSpace(current.DisplayName)
	if profileName != "" && (trimmedName == "" || trimmedName == "红果账号") && profileName != trimmedName {
		displayName = profileName
		updateName = true
	}
	if avatar == "" && !updateName {
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return current
	}
	var avatarPtr *string
	if avatar != "" {
		a := avatar
		avatarPtr = &a
	} else if current.AvatarUrl != nil {
		if existing := strings.TrimSpace(*current.AvatarUrl); existing != "" {
			avatarPtr = &existing
		}
	}
	updated, err := s.queries.UpsertUserBinding(ctx, db.UpsertUserBindingParams{
		UserID:      current.UserID,
		Platform:    current.Platform,
		PlatformUid: current.PlatformUid,
		DisplayName: displayName,
		AvatarUrl:   avatarPtr,
		Credential:  current.Credential,
	})
	if err != nil {
		if s.log != nil {
			s.log.Warn("hongguo profile backfill update", "errorClass", "database")
		}
		s.markHongguoProfileBackfillRetry(row.UserID, row.Credential)
		return current
	}
	s.clearHongguoProfileBackfill(row.UserID, row.Credential)
	return updated
}
