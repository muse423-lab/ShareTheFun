# 部署指南（自托管）

ShareTheFun 提供两种使用方式：

1. **本机开发**：见根目录 README 的“快速开始”（Go + Vite + `deploy/docker-compose.yml` 提供 PostgreSQL/Redis/coturn）。
2. **生产自托管**：单个 all-in-one Docker 镜像内置 **PostgreSQL 17 + Redis 7 + coturn + Go API 服务端 + 构建好的前端 SPA**（无需 Caddy/反向代理），只向外暴露 **Web 端口** 与 **coturn 端口**。

## 一键部署

**前置条件**：一台可运行 Docker（含 Compose v2）的 Linux 主机；开放端口 `HTTP_PORT`（默认 `80/tcp`，Web + API + WebSocket）、`3478/tcp+udp` 与 `34500-34520/udp`（TURN 信令与连续中继端口段）。

```bash
git clone <your-repo-url> ShareTheFun && cd ShareTheFun
cp deploy/.env.example deploy/.env
# 编辑 deploy/.env：修改 WEB_ORIGIN、TURN_EXTERNAL_IP 等（密钥留空会自动生成）
./deploy/deploy.sh
```

`deploy.sh` 等价于：

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
```

Compose 只包含一个服务 `sharethefun`：

| 项目 | 说明 |
|---|---|
| 镜像 | `deploy/Dockerfile`（多阶段：node 构建前端 → Go 静态编译 → PostgreSQL 17 Alpine 运行时 + `redis`/`coturn`/`supervisor`）或发布包里的 `deploy/Dockerfile.release`（直接使用预编译产物） |
| 进程 | `supervisord` 管理 `postgres`、`redis`、`coturn`、`sharethefun-server`；Go 服务端同端口提供 SPA 静态文件、REST API 与 WebSocket |
| 端口 | `HTTP_PORT`（默认 80）→ 容器 `8080/tcp`；`3478/tcp` + `3478/udp`；`34500-34520/udp`（连续中继端口段） |
| 数据卷 | 命名卷 `appdata` 挂载 `/data`：`/data/pgdata`（PostgreSQL）、`/data/redis`（AOF）、`/data/relay`（房间本地上传文件） |

启动后访问 `http://<主机地址>/`（默认容器内 `8080` 映射到宿主机 `80`，可用 `HTTP_PORT` 调整）。

### 使用预编译发布包部署（无需源码构建）

从 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 下载对应平台的发布包并解压（以 `linux-amd64` 为例）：

```bash
tar -xzf ShareTheFun-v0.0.1-linux-amd64.tar.gz
cd ShareTheFun-v0.0.1-linux-amd64
cp deploy/.env.example deploy/.env   # 修改 WEB_ORIGIN / HTTP_PORT / TURN_EXTERNAL_IP 等（密钥留空自动生成）
sudo bash ./deploy/deploy.sh         # 自动识别发布包，使用 Dockerfile.release（内含预编译二进制与 web/）
```

发布包内已包含编译好的 `sharethefun-server` 与构建好的 `web/`，`deploy.sh` 会自动附加 `deploy/docker-compose.release.yml` 使用 `deploy/Dockerfile.release`，无需编译 Go 或前端。Windows 包内为 `sharethefun-server.exe` 与 `web/`，可在 Windows 直接运行服务端（`WEB_DIR` 指向 `web/`）并使用任意静态服务器托管。

## 启用 HTTPS 与域名

镜像内不再包含 Caddy；如需 HTTPS，请将域名解析到主机并在前方放置你自己的反向代理（Nginx / Cloudflare / 云厂商负载均衡等）转发到宿主机 `HTTP_PORT`（默认 80），并转发 WebSocket Upgrade。此时 `deploy/.env` 设置：

```dotenv
WEB_ORIGIN=https://share.example.com
COOKIE_SECURE=true
```

浏览器 WebSocket 同源校验以 `Origin` 的 Host 与请求 Host 匹配为准；反向代理需保持 Host 并转发 WebSocket Upgrade。若使用非标准端口，请同时调整 `HTTP_PORT` 映射以及 `WEB_ORIGIN`（包含端口）。

## TURN / NAT 配置

浏览器通过 `GET /api/v1/rtc/ice` 获取 STUN/TURN 列表，TURN 使用 coturn REST API 短期凭据（`username = 过期时间:userId`，`credential = base64(HMAC-SHA1(secret, username))`）。容器启动时自动生成 coturn 配置，`TURN_SECRET` 自动生成并同时作用于 coturn 与服务端。

首次启动会自动生成并持久化 `TURN_SECRET`（保存在 `/data/secrets/turn_secret`），无需手工配置，也无需同步服务端与 coturn。生产环境建议：

0. 若客户端通过局域网 IP / 域名访问，设置 `TURN_EXTERNAL_IP=<宿主机局域网或公网 IP>`，让 coturn 广播可达的中继地址。
1. `deploy/.env`：`TURN_URLS=turn:<公网IP或域名>:3478?transport=udp,turn:<公网IP或域名>:3478?transport=tcp`；如需自建 STUN 可填 `STUN_URLS=stun:<公网IP或域名>:3478`。
2. 若主机位于 NAT 之后（云主机私有网卡绑定公网 EIP 等），给 `TURN_EXTERNAL_IP` 填入 `公网IP/内网IP` 形式（例如 `1.2.3.4/172.17.0.2`），并确认安全组放行 `3478/tcp`、`3478/udp`、`34500-34520/udp`。

仅局域网/本机体验时可以保留默认 `localhost` 配置（组网时浏览器会直接使用主机候选，不依赖 TURN）。

## 环境变量

`deploy/.env`（完整样例见 `deploy/.env.example`）与容器内服务端主要变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `HTTP_PORT` | `80` | 宿主机 Web 端口，映射到容器内 `8080`（SPA + API + WebSocket） |
| `WEB_ORIGIN` | `http://localhost` | 允许的前端 Origin（跨源 CORS / WebSocket 校验 / Cookie） |
| `COOKIE_SECURE` | `false` | HTTPS 必须设为 `true` |
| `BINDING_SECRET` | 自动生成（不在 `.env` 中配置） | 加密存储 B 站 / 网易云绑定凭据；首次启动自动生成并持久化到 `/data/secrets/binding_secret` |
| `TURN_SECRET` / `TURN_URLS` / `TURN_TTL` / `STUN_URLS` / `TURN_EXTERNAL_IP` | TURN_SECRET 自动生成（不在 `.env` 中配置） | WebRTC ICE 与内置 coturn 配置；TURN_SECRET 自动持久化到 `/data/secrets/turn_secret` 并同时用于服务端与 coturn |
| `RELAY_DIR` / `RELAY_MAX_BYTES` | `/data/relay` / `1 GiB` | 房间本地文件持久存储目录与单文件上限（不过期，随房间删除清理） |
| `SUPERADMIN_USERNAME` / `SUPERADMIN_PASSWORD` / `SUPERADMIN_EMAIL` | 用户名默认 admin；密码需手动填写 | 启动时创建超管或把同名已有用户提升为超管（不会修改已有用户的密码）；密码留空则不创建/提升超管 |
| `PORT` / `WEB_DIR` / `DATABASE_URL` / `REDIS_ADDR` | 镜像内已配置 | 容器内部服务监听与连接串（一般无需修改） |

## 数据、备份与升级

- 持久数据均位于命名卷 `appdata`（容器内 `/data`）：`/data/secrets`（自动生成/持久化的 `binding_secret`、`turn_secret`，权限 600）、`/data/pgdata`（账号、房间、消息、表情、快照）、`/data/redis`（会话，丢失只会要求重新登录）、`/data/relay`（房间本地上传文件，持久保存无过期时间，仅随房间删除清理）。
- 备份 PostgreSQL（容器内自带 `pg_dump`）：

  ```bash
  docker compose -f deploy/docker-compose.prod.yml exec sharethefun \
    pg_dump -U sharethefun sharethefun > backup-$(date +%F).sql
  ```

- 升级：`git pull && ./deploy/deploy.sh`（或替换发布包后重新 `./deploy/deploy.sh`），数据库迁移随服务启动自动执行。

## 运维排查

```bash
docker compose -f deploy/docker-compose.prod.yml ps
docker compose -f deploy/docker-compose.prod.yml logs -f sharethefun
curl -fsS http://127.0.0.1/api/v1/health
```

常见问题：

- **登录后刷新掉线**：HTTPS 下 `COOKIE_SECURE` 未设为 `true`，或 `WEB_ORIGIN` 与实际访问地址不一致。
- **实时连接反复重连**：外部反向代理未转发 WebSocket Upgrade；确认浏览器 Origin 与 `WEB_ORIGIN`/域名一致。
- **外网语音/屏幕共享连不上**：检查 `TURN_EXTERNAL_IP` 与安全组 UDP 端口（`3478`、`34500-34520`）放行（`TURN_SECRET` 由容器自动生成并持久化，无需手动配置）。
- **上传本地媒体返回 413**：调大 `RELAY_MAX_BYTES`（默认 1 GiB），并确认磁盘空间充足。
- **资源建议**：2 vCPU / 4 GiB 可支撑小规模使用（媒体字节主要走 P2P 与流式代理，服务端不转码）。
