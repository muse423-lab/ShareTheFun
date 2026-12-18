# 部署指南（自托管）

ShareTheFun 提供两种使用方式：

1. **本机开发**：见根目录 README 的“快速开始”（Go + Vite + `deploy/docker-compose.yml` 提供 PostgreSQL/Redis/coturn）。
2. **生产自托管**：`deploy/docker-compose.prod.yml` 一条命令拉起完整栈——PostgreSQL、Redis、coturn（TURN）、Go API、Caddy（托管前端静态资源 + `/api` 反向代理 + 可选自动 HTTPS）。

## 一键部署

**前置条件**：一台可运行 Docker（含 Compose v2）的 Linux 主机；开放端口 `80/tcp`、`443/tcp`（HTTPS 时）、`3478/tcp+udp` 与 `34500-34520/udp`（TURN 中继）。

```bash
git clone <your-repo-url> ShareTheFun && cd ShareTheFun
cp deploy/.env.example deploy/.env
# 编辑 deploy/.env：至少修改 POSTGRES_PASSWORD、TURN_SECRET、SUPERADMIN_PASSWORD，以及域名相关项
./deploy/deploy.sh
```

`deploy.sh` 等价于：

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
```

Compose 会构建两个镜像：

| 服务 | 镜像/构建 | 说明 |
|---|---|---|
| `postgres` | `postgres:17-alpine` | 数据卷 `pgdata`；仅容器网络内可达，不暴露端口 |
| `redis` | `redis:7-alpine` | 会话/限流；数据卷 `redisdata` |
| `coturn` | `coturn/coturn:4.6.3-r0` | 配置 `deploy/coturn/turnserver.conf`，映射 3478 与 34500-34520/udp |
| `server` | `deploy/Dockerfile.server`（多阶段，静态二进制 + alpine，非 root） | 启动时自动执行 SQL 迁移；房间本地媒体文件持久落在命名卷 `relaydata` |
| `web` | `deploy/Dockerfile.web`（node 构建 → Caddy） | Caddy 提供 SPA 静态文件并反代 `/api/*`（含 WebSocket Upgrade） |

启动后访问 `http://<主机地址>/`（默认 `SITE_ADDRESS=:80`）。

## 启用 HTTPS 与域名

编辑 `deploy/.env`：

```dotenv
SITE_ADDRESS=share.example.com     # Caddy 自动向 Let's Encrypt 申请/续期证书
WEB_ORIGIN=https://share.example.com
COOKIE_SECURE=true
```

- DNS 将域名解析到主机公网 IP，并确认 80/443 可被外网访问（Caddy 需要 80 完成 ACME 校验并自动跳转 HTTPS）。
- 浏览器 WebSocket 同源校验以 `Origin` 的 Host 与请求 Host 匹配为准；经 Caddy 反代时 Host 保持不变，因此无需额外配置。
- 若用非标准端口，请同时调整 `HTTP_PORT` / `HTTPS_PORT` 映射以及 `WEB_ORIGIN`（包含端口）。

## TURN / NAT 配置

浏览器通过 `GET /api/v1/rtc/ice` 获取 STUN/TURN 列表，TURN 使用 coturn REST API 短期凭据（`username = 过期时间:userId`，`credential = base64(HMAC-SHA1(secret, username))`）。

生产环境需要修改三处并保持一致：

0. 若客户端通过局域网 IP / 域名访问，设置 `TURN_EXTERNAL_IP=<宿主机局域网或公网 IP>`，让 coturn 广播可达的中继地址。
1. `deploy/.env`：`TURN_SECRET=<强随机值>`，`TURN_URLS=turn:<公网IP或域名>:3478?transport=udp,turn:<公网IP或域名>:3478?transport=tcp`；如需自建 STUN 可填 `STUN_URLS=stun:<公网IP或域名>:3478`。
2. `deploy/coturn/turnserver.conf`：将 `static-auth-secret` 改成同一个值。
3. 如果主机位于 NAT 之后（云主机私有网卡绑定公网 EIP 等），在 `turnserver.conf` 增加：
   `external-ip=<公网IP>/<内网IP>`，并确认安全组放行 `3478/tcp`、`3478/udp`、`34500-34520/udp`。

仅局域网/本机体验时可以保留默认 `localhost` 配置（组网时浏览器会直接使用主机候选，不依赖 TURN）。

## 环境变量

`server` 服务主要变量（完整样例见 `deploy/.env.example` 与 `apps/server/.env.example`）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `APP_ENV` | `production`（镜像内） | `production` 启用 JSON 日志与 Gin release 模式 |
| `DATABASE_URL` | 见 compose | PostgreSQL 连接串，启动时自动迁移 |
| `REDIS_ADDR` | `redis:6379` | Redis 地址 |
| `WEB_ORIGIN` | `http://localhost` | 允许的前端 Origin（跨源 CORS / Cookie 配置） |
| `COOKIE_SECURE` | `false` | HTTPS 必须设为 `true` |
| `SESSION_TTL` | `168h` | 登录会话滑动过期时间 |
| `RELAY_DIR` / `RELAY_MAX_BYTES` | `/data/relay` / `1 GiB` | 房间本地文件持久存储目录与单文件上限（不过期，随房间删除清理） |
| `TURN_URLS` / `TURN_SECRET` / `TURN_TTL` / `STUN_URLS` | 见上文 | WebRTC ICE 配置 |
| `SUPERADMIN_USERNAME` / `SUPERADMIN_PASSWORD` / `SUPERADMIN_EMAIL` | 空 | 启动时创建超管或把同名已有用户提升为超管（不会修改已有用户的密码） |

## 数据、备份与升级

- 持久数据：`pgdata`（账号、房间、消息、表情、快照）、`redisdata`（会话，丢失只会要求重新登录）、`relaydata`（房间本地上传文件，持久保存无过期时间，仅随房间删除清理；服务重启自动恢复元数据并清理无房间孤儿文件）。
- 备份 PostgreSQL：

  ```bash
  docker compose -f deploy/docker-compose.prod.yml exec postgres \
    pg_dump -U sharethefun sharethefun > backup-$(date +%F).sql
  ```

- 升级：`git pull && ./deploy/deploy.sh`（镜像重建，数据库迁移随服务启动自动执行）。

## 运维排查

```bash
docker compose -f deploy/docker-compose.prod.yml ps
docker compose -f deploy/docker-compose.prod.yml logs -f server
docker compose -f deploy/docker-compose.prod.yml logs -f web
curl -fsS http://127.0.0.1/api/v1/health   # 经 Caddy；直连可用容器内 8080
```

常见问题：

- **登录后刷新掉线**：HTTPS 下 `COOKIE_SECURE` 未设为 `true`，或 `SITE_ADDRESS` 与实际访问地址不一致。
- **实时连接反复重连**：反向代理未转发 WebSocket Upgrade（使用自带 Caddy 不会出现）；确认浏览器 Origin 与 `WEB_ORIGIN`/域名一致。
- **外网语音/屏幕共享连不上**：检查 TURN 公网地址、密钥一致性与 UDP 端口放行；必要时在 coturn 配置 `external-ip`。
- **上传本地媒体返回 413**：调大 `RELAY_MAX_BYTES`（默认 1 GiB），并确认反代/磁盘空间充足。
- **资源建议**：2 vCPU / 4 GiB 可支撑小规模使用（媒体字节主要走 P2P 与流式代理，服务端不转码）。
