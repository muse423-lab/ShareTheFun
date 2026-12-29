package db

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testDatabaseURL() string {
	if v := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL")); v != "" {
		return v
	}
	if v := strings.TrimSpace(os.Getenv("DATABASE_URL")); v != "" {
		return v
	}
	return "postgres://sharethefun:sharethefun@localhost:5432/sharethefun?sslmode=disable"
}

// TestHongguoRoomItemSourceConstraint verifies, against a real PostgreSQL when
// one is reachable (the test skips when no database is available, e.g. the
// unit-test-only CI job), that migrations apply cleanly from an empty schema
// and that a room_files item with source=hongguo can be created. This guards
// against the room_files_source_check constraint drifting from the API layer.
func TestHongguoRoomItemSourceConstraint(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	rawURL := testDatabaseURL()
	adminCfg, err := pgxpool.ParseConfig(rawURL)
	if err != nil {
		t.Skipf("PostgreSQL not configured (%v)", err)
	}
	adminCfg.ConnConfig.ConnectTimeout = 3 * time.Second
	adminPool, err := pgxpool.NewWithConfig(ctx, adminCfg)
	if err != nil {
		t.Skipf("PostgreSQL unavailable: %v", err)
	}
	defer adminPool.Close()
	if err := adminPool.Ping(ctx); err != nil {
		t.Skipf("PostgreSQL unavailable: %v", err)
	}

	schema := "stf_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA %s`, schema)); err != nil {
		t.Fatalf("create isolated schema: %v", err)
	}
	defer func() {
		dropCtx, dropCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer dropCancel()
		if _, err := adminPool.Exec(dropCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS %s CASCADE`, schema)); err != nil {
			t.Logf("drop isolated schema %s: %v", schema, err)
		}
	}()

	cfg, err := pgxpool.ParseConfig(rawURL)
	if err != nil {
		t.Fatalf("parse database url: %v", err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("connect isolated schema: %v", err)
	}
	defer pool.Close()

	// Apply all migrations from an empty schema, then verify re-running is a no-op.
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("Migrate from empty schema: %v", err)
	}
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("second Migrate: %v", err)
	}

	ownerID := uuid.New()
	roomID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, username, password_hash, display_name) VALUES ($1, $2, 'hash', 'owner')`,
		ownerID, "owner_"+strings.TrimPrefix(schema, "stf_test_")[:8]); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	roomCode := strings.ToUpper(strings.ReplaceAll(uuid.NewString(), "-", ""))[:8]
	if _, err := pool.Exec(ctx,
		`INSERT INTO rooms (id, code, name, owner_id) VALUES ($1, $2, 'test room', $3)`,
		roomID, roomCode, ownerID); err != nil {
		t.Fatalf("insert room: %v", err)
	}

	q := New(pool)
	mediaType := "vod"
	pageURL := "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-1"
	dramaID := "hg-1001"
	episodeID := "hg-1001-ep-1"
	createdBy := ownerID
	row, err := q.CreateRoomItem(ctx, CreateRoomItemParams{
		ID:               uuid.New(),
		RoomID:           roomID,
		Name:             "重生之都市神医 第1集",
		Category:         "watch",
		MediaType:        &mediaType,
		Url:              &pageURL,
		Duration:         150,
		Direct:           false,
		Source:           "hongguo",
		HongguoDramaID:   &dramaID,
		HongguoEpisodeID: &episodeID,
		CreatedBy:        &createdBy,
	})
	if err != nil {
		t.Fatalf("CreateRoomItem source=hongguo: %v", err)
	}
	if row.Source != "hongguo" || row.HongguoDramaID == nil || *row.HongguoDramaID != dramaID ||
		row.HongguoEpisodeID == nil || *row.HongguoEpisodeID != episodeID {
		t.Fatalf("created row = %+v", row)
	}
	stored, err := q.GetRoomFile(ctx, GetRoomFileParams{ID: row.ID, RoomID: roomID})
	if err != nil {
		t.Fatalf("GetRoomFile: %v", err)
	}
	if stored.HongguoDramaID == nil || *stored.HongguoDramaID != dramaID ||
		stored.HongguoEpisodeID == nil || *stored.HongguoEpisodeID != episodeID ||
		stored.Url == nil || *stored.Url != pageURL || stored.Direct {
		t.Fatalf("stored row = %+v", stored)
	}

	// Migration 0024 allows the hongguo binding platform.
	binding, err := q.UpsertUserBinding(ctx, UpsertUserBindingParams{
		UserID:      ownerID,
		Platform:    "hongguo",
		PlatformUid: "douyin-uid-1",
		DisplayName: "红果账号",
		Credential:  "sealed-cookie",
	})
	if err != nil {
		t.Fatalf("UpsertUserBinding hongguo: %v", err)
	}
	if binding.Platform != "hongguo" || binding.PlatformUid != "douyin-uid-1" {
		t.Fatalf("binding = %+v", binding)
	}
	if _, err := q.UpsertUserBinding(ctx, UpsertUserBindingParams{
		UserID: ownerID, Platform: "bogus", PlatformUid: "uid-x", DisplayName: "x", Credential: "x",
	}); err == nil {
		t.Fatal("unknown binding platform should be rejected")
	}

	// Migration 0026 allows kind=fnos while still rejecting unknown kinds.
	fnosStorageID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO cloud_storages (id, user_id, name, kind, endpoint, credential)
		 VALUES ($1, $2, 'fnos test', 'fnos', 'http://fnos.example:5666', 'sealed-cred')`,
		fnosStorageID, ownerID); err != nil {
		t.Fatalf("insert cloud_storages kind=fnos: %v", err)
	}
	_, err = pool.Exec(ctx,
		`INSERT INTO cloud_storages (id, user_id, name, kind, endpoint, credential)
		 VALUES ($1, $2, 'bogus', 'bogus', 'http://fnos.example:5666', 'sealed-cred')`,
		uuid.New(), ownerID)
	var kindErr *pgconn.PgError
	if !errors.As(err, &kindErr) || kindErr.Code != "23514" {
		t.Fatalf("unknown storage kind err = %v, want SQLSTATE 23514", err)
	}

	// Unknown sources must still violate room_files_source_check (SQLSTATE 23514).
	badDrama := "hg-1001"
	badEpisode := "hg-1001-ep-1"
	_, err = q.CreateRoomItem(ctx, CreateRoomItemParams{
		ID:               uuid.New(),
		RoomID:           roomID,
		Name:             "bad source",
		Category:         "watch",
		MediaType:        &mediaType,
		Url:              &pageURL,
		Duration:         1,
		Source:           "bogus",
		HongguoDramaID:   &badDrama,
		HongguoEpisodeID: &badEpisode,
		CreatedBy:        &createdBy,
	})
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
		t.Fatalf("unknown source err = %v, want SQLSTATE 23514", err)
	}
}
