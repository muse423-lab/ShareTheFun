package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"sharethefun/server/internal/activity"
	"sharethefun/server/internal/auth"
	"sharethefun/server/internal/config"
	"sharethefun/server/internal/db"
	"sharethefun/server/internal/httpapi"
	"sharethefun/server/internal/realtime"
	"sharethefun/server/internal/relay"
	"sharethefun/server/internal/session"
)

func main() {
	if err := run(); err != nil {
		slog.Error("server exited with error", "error", err)
		os.Exit(1)
	}
}

func run() error {
	cfg := config.Load()
	log := newLogger(cfg)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		return err
	}
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	log.Info("database ready")

	rdb := redis.NewClient(&redis.Options{
		Addr:     cfg.RedisAddr,
		Password: cfg.RedisPassword,
		DB:       cfg.RedisDB,
	})
	defer rdb.Close()
	if err := rdb.Ping(pingCtx).Err(); err != nil {
		return err
	}
	log.Info("redis ready")

	queries := db.New(pool)
	if err := seedSuperadmin(ctx, log, queries, cfg); err != nil {
		return err
	}

	sessions := session.NewManager(rdb, cfg.SessionTTL, cfg.JWTSecret)
	hub := realtime.NewHub(log)
	activitySvc := activity.NewService(hub, httpapi.NewSnapshotStore(queries), log)
	relaySvc, err := relay.NewService(cfg.RelayDir, cfg.RelayMaxBytes)
	if err != nil {
		return err
	}
	removedOrphans := relaySvc.PruneOrphans(func(roomID uuid.UUID) bool {
		_, err := queries.GetRoomByID(ctx, roomID)
		return err == nil
	})
	log.Info("media relay ready", "dir", relaySvc.Dir(), "maxBytes", cfg.RelayMaxBytes, "prunedOrphans", removedOrphans)
	apiServer := httpapi.NewServer(cfg, log, pool, queries, sessions, rdb, hub, activitySvc, relaySvc)
	defer apiServer.Close()
	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           apiServer.Router(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Info("http server listening", "addr", srv.Addr, "env", cfg.Env)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}

	log.Info("shutting down")
	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelShutdown()
	return srv.Shutdown(shutdownCtx)
}

func newLogger(cfg config.Config) *slog.Logger {
	var level slog.Level
	switch strings.ToLower(cfg.LogLevel) {
	case "debug":
		level = slog.LevelDebug
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	if cfg.IsProduction() {
		return slog.New(slog.NewJSONHandler(os.Stdout, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stdout, opts))
}

// seedSuperadmin creates (or promotes) the platform superadmin from env vars.
func seedSuperadmin(ctx context.Context, log *slog.Logger, q *db.Queries, cfg config.Config) error {
	if cfg.SuperadminUsername == "" || cfg.SuperadminPassword == "" {
		return nil
	}
	username := auth.NormalizeUsername(cfg.SuperadminUsername)
	if err := auth.ValidateUsername(username); err != nil {
		return errors.New("SUPERADMIN_USERNAME: " + err.Error())
	}
	if err := auth.ValidatePassword(cfg.SuperadminPassword); err != nil {
		return errors.New("SUPERADMIN_PASSWORD: " + err.Error())
	}

	existing, err := q.GetUserByUsername(ctx, username)
	if err == nil {
		if !existing.IsSuperadmin {
			if err := q.PromoteToSuperadmin(ctx, existing.ID); err != nil {
				return err
			}
			log.Info("promoted existing user to superadmin", "username", username)
		}
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	hash, err := auth.HashPassword(cfg.SuperadminPassword)
	if err != nil {
		return err
	}
	var email *string
	if e := auth.NormalizeEmail(cfg.SuperadminEmail); e != "" {
		email = &e
	}
	if _, err := q.CreateSuperadmin(ctx, db.CreateSuperadminParams{
		Username:     username,
		Email:        email,
		PasswordHash: hash,
		DisplayName:  username,
	}); err != nil {
		return err
	}
	log.Info("seeded superadmin", "username", username)
	return nil
}
