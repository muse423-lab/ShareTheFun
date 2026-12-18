#!/usr/bin/env bash
# One-command production deploy/update for ShareTheFun (single all-in-one
# container: PostgreSQL + Redis + coturn + Go API server + built SPA).
# Exposed ports: web HTTP port + coturn (3478 tcp/udp, 34500-34520/udp).
# Usage: ./deploy/deploy.sh
# In prebuilt release bundles (no `apps/` source, but `sharethefun-server` +
# `web/` present) it automatically uses deploy/Dockerfile.release.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f deploy/.env ]; then
  cp deploy/.env.example deploy/.env
  echo "[deploy] Created deploy/.env from the example."
  echo "[deploy] Edit secrets / WEB_ORIGIN / TURN_EXTERNAL_IP / HTTP_PORT in deploy/.env, then re-run."
  exit 1
fi

compose=(docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env)
if [ -f sharethefun-server ] && [ -d web ] && [ ! -d apps ]; then
  compose+=(-f deploy/docker-compose.release.yml)
  echo "[deploy] Detected prebuilt release bundle; using prebuilt server binary and web assets."
fi

"${compose[@]}" up -d --build
"${compose[@]}" ps
echo "[deploy] Done. Check logs with: docker compose -f deploy/docker-compose.prod.yml logs -f sharethefun"
