# ShareTheFun · 一起玩

简体中文 | [English](README.en.md)

> 和友人、爱人、家人，在同一个房间里「一起看」、「一起听」、「一起玩」、「一起聊」。

ShareTheFun 是一个可自托管的多人实时共享房间平台：无论相隔多远，都能像待在同一间客厅里一样，同步看电影/直播、听歌、玩小游戏，开语音、共享屏幕、聊天。支持 Docker Compose 一键部署。

项目源于一个简单的想法：想和异地的朋友、伴侣、家人一起追番、听歌、下一盘棋，或者只是开着语音聊聊天。于是把「一起做任何事」都装进了同一个房间。

项目地址：<https://github.com/muse423-lab/ShareTheFun>

![License](https://img.shields.io/badge/license-MIT-green.svg)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)
[![Release](https://img.shields.io/badge/release-v0.0.3-c4b5fd.svg)](https://github.com/muse423-lab/ShareTheFun/releases/tag/v0.0.3)

## 界面预览

| 登录 | 注册 |
|---|---|
| ![登录页](docs/screenshots/auth.png) | ![注册](docs/screenshots/register.png) |

| 房间大厅 | 房间管理 |
|---|---|
| ![房间大厅](docs/screenshots/lobby.png) | ![房间管理](docs/screenshots/room-manage.png) |

| 一起听 | 添加到文件管理 |
|---|---|
| ![一起听](docs/screenshots/listen-stage.png) | ![添加到文件管理](docs/screenshots/listen-dialog.png) |

| 一起看 | 添加到文件管理 |
|---|---|
| ![一起看](docs/screenshots/watch-stage.png) | ![添加到文件管理](docs/screenshots/watch-dialog.png) |

## 核心特性

- **账号与房间**：注册登录、公开/私密房间、6 位房间码、广场搜索、我的房间与历史记录；房主/管理员/成员权限、成员转让/管理/踢出；个人资料、B 站/网易云/QQ 音乐账号绑定、MinIO/WebDAV/OpenList 云存储连接、房间邀请链接与站内通知中心，以及超管后台。
- **同步播放**：一起看与一起听由房间统一控制播放进度、暂停与切歌，自动校正延迟；断线重连后可恢复当前内容。
- **一起看**：支持常见视频与直播格式，可解析 B 站视频/直播与网易云歌曲/歌单链接，支持导入 iptv-org 等 IPTV M3U 直播列表；房主绑定的平台账号权益在房间内共享。
- **一起听**：黑胶唱片 + 滚动歌词舞台；当前行放大高亮，点击歌词跳转，拖动进度条实时高亮对应歌词；支持音频链接/本地上传、网易云与 QQ 音乐歌曲/歌单解析（外语歌自动显示中文翻译双语歌词）、`.lrc` 歌词匹配、列表/单曲/随机播放及多首歌曲批量添加。
- **文件管理**：按「一起看 / 一起听」分为两个独立文件夹树，支持多级文件夹、重命名、删除与播放中继续添加；视频、音频、歌词均支持一次多选上传；一起听的播放列表直接使用当前文件夹，文件夹可直接播放并随文件变化自动更新；支持从已绑定的 MinIO/S3、WebDAV、OpenList 云存储浏览并选取音频、视频与歌词（只读引用，不占用服务器空间，最多 200 项）；一起听单个目录最多 500 个文件或文件夹，添加时实时计算剩余容量；支持站内跨平台关键词搜索（B 站视频/番剧/直播、网易云与 QQ 音乐歌曲/歌单）及云存储跨目录搜索；本地上传文件持久保存，不过期。
- **一起玩**：五子棋、你画我猜、象棋、围棋、斗地主；支持画布同步、计分轮换、选边落子与完整游戏规则。
- **语音与屏幕共享**：多人语音（默认静音、说话高亮）、屏幕共享与自动画质调节。
- **聊天与文件**：文本、表情、图片、语音与任意文件消息，表情回应、2 分钟内撤回；文件与图片点对点直传，不占服务器存储。
- **界面与主题**：默认亮色主题，可切换暗色；支持房间主题色、桌面与移动端布局、成员管理菜单与多种游戏主题样式。

完整功能说明见 [`docs/FEATURES.md`](docs/FEATURES.md)。

## 快速开始（本机开发）

**环境要求**：Go 1.24+（开发使用 1.26）、Node.js 24+、Docker Desktop（或任意 Docker + Compose）。

```bash
# 0. 克隆仓库
git clone https://github.com/muse423-lab/ShareTheFun.git
cd ShareTheFun

# 1. 安装依赖并生成 TypeScript 类型
npm install
npm run gen:ts

# 2. 启动 PostgreSQL + Redis + coturn
docker compose -f deploy/docker-compose.yml up -d

# 3. 启动 Go API（:8080，首次启动自动建表与迁移）
cd apps/server && go run ./cmd/server

# 4. 另开终端启动前端（监听 0.0.0.0:5173，已代理 /api 与 WebSocket 到 :8080）
npm run dev:web
```

打开 <http://localhost:5173>，或通过 <http://本机局域网IP:5173> 在同一局域网的其他设备访问，注册账号即可使用。常用环境变量见 `apps/server/.env.example`。

## 生产部署（单 Docker 镜像）

所有组件打包在**一个** Docker 镜像内：数据库、缓存、语音中继、服务端与前端 SPA，无需额外组件或反向代理即可运行。对外只需暴露 Web 端口与语音中继端口。

```bash
cp deploy/.env.example deploy/.env   # 按需修改 TURN_EXTERNAL_IP 等
./deploy/deploy.sh                   # 构建并启动单个容器（数据持久化在 appdata 卷 /data）
```

Windows（Docker Desktop）下等价命令：

```bat
copy deploy\.env.example deploy\.env
deploy\deploy.bat
```

首次启动会自动生成并持久化所需密钥；`SUPERADMIN_PASSWORD` 仍由你在 `.env` 中手动配置，留空则不创建/提升超管。HTTP 场景可直接访问 `http://<主机地址>/`；如需 HTTPS，在前方加 Nginx / Cloudflare 等反向代理并转发 WebSocket Upgrade 即可。数据卷、备份升级、语音中继与排障见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

### 使用预编译发布包部署（无需源码构建）

从 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 下载对应平台的发布包并解压（以 `linux-amd64` 为例）：

```bash
tar -xzf ShareTheFun-v0.0.3-linux-amd64.tar.gz
cd ShareTheFun-v0.0.3-linux-amd64
cp deploy/.env.example deploy/.env
sudo bash ./deploy/deploy.sh         # 使用发布包内预编译程序直接构建并启动
```

发布包内已包含预编译好的服务端程序、构建好的前端资源与部署脚本，无需安装 Go 或 Node.js 编译。Windows 包内为 `sharethefun-server.exe`、`web/` 与 `deploy/`（含 `deploy.bat`），可在 Windows 直接运行服务端并使用任意静态服务器托管前端。

## 文档

- [`docs/FEATURES.md`](docs/FEATURES.md) — 完整功能一览
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — 路线图、更新记录与后续方向
- [`docs/DESIGN.md`](docs/DESIGN.md) — 产品定位、范围边界与设计决策
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — 实时通信与活动协议
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — 生产部署、HTTPS、备份升级与排障
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 分钟演示/录屏脚本

## 版本

当前版本 **v0.0.3**：在 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 提供预编译发布包：

- `ShareTheFun-v0.0.3-linux-amd64.tar.gz` / `ShareTheFun-v0.0.3-linux-arm64.tar.gz`
- `ShareTheFun-v0.0.3-windows-amd64.zip`
- `SHA256SUMS` 校验文件

每个发布包内包含服务端程序、前端构建产物与部署脚本；同时 GitHub 自动提供源代码归档（Source code zip / tar.gz）。

## 开源协议

[MIT](LICENSE)
