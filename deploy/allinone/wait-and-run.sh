#!/bin/sh
# Wait for the in-container PostgreSQL and Redis before starting the API server.
set -eu

export APP_ENV="${APP_ENV:-production}"
export PORT="${PORT:-8080}"
export WEB_DIR="${WEB_DIR:-/srv/web}"
export RELAY_DIR="${RELAY_DIR:-/data/relay}"
export DATABASE_URL="${DATABASE_URL:-postgres://sharethefun@127.0.0.1:5432/sharethefun?sslmode=disable}"
export REDIS_ADDR="${REDIS_ADDR:-127.0.0.1:6379}"

i=0
while [ "$i" -lt 90 ]; do
  if pg_isready -h 127.0.0.1 -p 5432 -U sharethefun -q && redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 1
done

exec gosu app /usr/local/bin/sharethefun-server
