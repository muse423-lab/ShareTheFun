#!/bin/sh
# All-in-one container entrypoint: prepares PostgreSQL data directory, creates
# the application role/database on first boot, auto-generates/persists secrets
# under /data/secrets and renders the coturn config, then hands off to
# supervisord which runs postgres, redis, coturn and the ShareTheFun Go server
# (static web + API) together.
set -eu

export PGDATA=/data/pgdata
TURN_EXTERNAL_IP="${TURN_EXTERNAL_IP:-}"
TURN_LISTEN_PORT="${TURN_LISTEN_PORT:-3478}"
TURN_MIN_PORT="${TURN_MIN_PORT:-34500}"
TURN_MAX_PORT="${TURN_MAX_PORT:-34520}"
SECRET_DIR=/data/secrets

mkdir -p "$PGDATA" /data/redis /data/relay /var/run/postgresql /run /etc/coturn "$SECRET_DIR"
chown -R postgres:postgres "$PGDATA" /var/run/postgresql
chown -R app:app /data/relay
chmod 700 "$PGDATA" "$SECRET_DIR"

# Generate a random hex secret if needed and persist it under /data/secrets so
# it stays stable across container restarts. Explicit non-placeholder values
# passed via the environment take precedence (and are persisted as well).
generate_secret() {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

resolve_secret() {
  name="$1"
  raw="$2"
  file="${SECRET_DIR}/${name}"
  case "$raw" in
    ""|change-me*|sharethefun-dev-*)
      if [ -s "$file" ]; then
        value="$(cat "$file")"
      else
        value="$(generate_secret)"
        (umask 077; printf '%s\n' "$value" > "$file")
        echo "[entrypoint] generated random secret: ${file}" >&2
      fi
      ;;
    *)
      value="$raw"
      (umask 077; printf '%s\n' "$value" > "$file")
      ;;
  esac
  chmod 600 "$file" 2>/dev/null || true
  printf '%s' "$value"
}

BINDING_SECRET="$(resolve_secret binding_secret "${BINDING_SECRET:-}")"
TURN_SECRET="$(resolve_secret turn_secret "${TURN_SECRET:-}")"
JWT_SECRET="$(resolve_secret jwt_secret "${JWT_SECRET:-}")"
export BINDING_SECRET TURN_SECRET JWT_SECRET

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "[entrypoint] initializing PostgreSQL cluster in $PGDATA"
  gosu postgres initdb -D "$PGDATA" -U postgres --auth=trust >/dev/null
  {
    echo ""
    echo "listen_addresses = '127.0.0.1'"
    echo "unix_socket_directories = '/var/run/postgresql'"
    echo "port = 5432"
  } >> "$PGDATA/postgresql.conf"
  gosu postgres pg_ctl -D "$PGDATA" -w -l /tmp/pg-init.log \
    -o "-c listen_addresses=127.0.0.1" start >/dev/null
  gosu postgres psql -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE USER sharethefun;" >/dev/null
  gosu postgres createdb -h 127.0.0.1 -U postgres -O sharethefun sharethefun
  gosu postgres pg_ctl -D "$PGDATA" -m fast stop >/dev/null
fi

{
  echo "listening-port=${TURN_LISTEN_PORT}"
  echo "min-port=${TURN_MIN_PORT}"
  echo "max-port=${TURN_MAX_PORT}"
  echo "fingerprint"
  echo "lt-cred-mech"
  echo "use-auth-secret"
  echo "static-auth-secret=${TURN_SECRET}"
  echo "realm=sharethefun"
  echo "no-cli"
  echo "no-multicast-peers"
  echo "no-loopback-peers"
  echo "no-tls"
  echo "no-dtls"
  echo "simple-log"
  echo "log-file=stdout"
  if [ -n "$TURN_EXTERNAL_IP" ]; then
    echo "external-ip=${TURN_EXTERNAL_IP}"
  fi
} > /etc/coturn/turnserver.conf

echo "[entrypoint] starting postgres, redis, coturn and ShareTheFun server"
exec /usr/bin/supervisord -c /etc/supervisord.conf
