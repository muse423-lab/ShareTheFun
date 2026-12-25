# All-in-one ShareTheFun image: PostgreSQL 17 + Redis + coturn + Go API server
# (serving the built SPA static files on the same web port).
#
# Build (repository root):  docker build -f deploy/Dockerfile -t sharethefun .
# Runtime data (PostgreSQL, Redis, room relay uploads) persists under /data.
#
# Build the frontend.
FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w apps/web

# Build the API server.
FROM golang:1.26-alpine AS server
WORKDIR /src
RUN apk add --no-cache ca-certificates
COPY apps/server/go.mod apps/server/go.sum ./
ARG GOPROXY=https://goproxy.cn,https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/server/ ./
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/server ./cmd/server

# Runtime: postgres base provides the PostgreSQL 17 binaries and `gosu`.
FROM postgres:17-alpine
# Chromium backs the real Hongguo short-drama website provider (headless
# browser); without it the Hongguo feature stays disabled at runtime.
RUN apk add --no-cache ca-certificates tzdata redis coturn supervisor chromium \
    && addgroup -S app && adduser -S -G app app

COPY --from=server /out/server /usr/local/bin/sharethefun-server
COPY --from=web /src/apps/web/dist /srv/web
COPY deploy/allinone/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY deploy/allinone/wait-and-run.sh /usr/local/bin/wait-and-run.sh
COPY deploy/allinone/supervisord.conf /etc/supervisord.conf
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh /usr/local/bin/wait-and-run.sh /etc/supervisord.conf \
    && chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/wait-and-run.sh /usr/local/bin/sharethefun-server

ENV PGDATA=/data/pgdata \
    APP_ENV=production \
    PORT=8080 \
    WEB_DIR=/srv/web \
    RELAY_DIR=/data/relay \
    DATABASE_URL=postgres://sharethefun@127.0.0.1:5432/sharethefun?sslmode=disable \
    REDIS_ADDR=127.0.0.1:6379

EXPOSE 8080 3478/tcp 3478/udp 34500-34520/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/api/v1/health || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
