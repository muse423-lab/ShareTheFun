# ShareTheFun · 一起玩

简体中文 | [English](README.en.md)

> 和友人、爱人、家人，在同一个房间里「一起看、一起听、一起玩、一起聊」——一个可自托管的多人实时共享房间平台，浏览器打开即用。

[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)
[![Release](https://img.shields.io/badge/release-v0.0.3-c4b5fd.svg)](https://github.com/muse423-lab/ShareTheFun/releases/tag/v0.0.3)

项目地址：<https://github.com/muse423-lab/ShareTheFun>

## 快速开始

目标：5 分钟内在本机跑起来。需要 **Go 1.24+**（开发使用 1.26）、**Node.js 24+** 与 **Docker / Docker Compose**。

```bash
# 1. 克隆并进入仓库
git clone https://github.com/muse423-lab/ShareTheFun.git
cd ShareTheFun

# 2. 安装依赖并生成前端类型
npm install
npm run gen:ts

# 3. 启动 PostgreSQL + Redis + coturn
docker compose -f deploy/docker-compose.yml up -d

# 4. 启动后端服务（:8080）
cd apps/server && go run ./cmd/server

# 5. 另开一个终端，在仓库根目录启动前端（:5173）
npm run dev:web
```

预期结果：

- 后端终端显示服务已监听 `:8080`；
- 前端终端显示本地访问地址；
- 浏览器打开 <http://localhost:5173>（或局域网内 `http://<本机IP>:5173`），注册账号并创建房间即可使用。

## 功能特性

- **账号与房间**：注册登录、公开/私密房间、6 位房间码、房间广场搜索、我的房间与历史记录；房主/管理员/成员权限、成员转让、任免管理员与踢出；个人资料与密码修改；B 站 / 网易云 / QQ 音乐账号绑定、MinIO / WebDAV / OpenList 云存储连接。
- **邀请与通知**：任一成员可生成 7 天有效、可复用的房间邀请链接（复制、二维码、系统分享），通过有效邀请链接加入私密房间无需输入密码；站内通知中心覆盖收到邀请、邀请被接受、角色变化、被移出、房主转让、房间解散，支持未读角标与实时更新。
- **同步播放**：一起看与一起听由房间统一控制进度、暂停、切歌与播放模式，自动校正延迟；断线重连或刷新后恢复当前内容。
- **一起看**：支持常见视频与直播格式、B 站视频/番剧/直播解析与关键词搜索、iptv-org 等 IPTV M3U 直播列表导入；房主绑定的平台账号权益在房间内共享。
- **一起听**：黑胶唱片 + 滚动歌词舞台；支持音频链接、本地上传、云存储、网易云与 QQ 音乐歌曲/歌单解析与关键词搜索（歌单可展开挑选）；外语歌自动获取并显示中文翻译双语歌词；支持列表/单曲/随机播放与批量添加。
- **文件管理**：一起看/一起听两棵独立目录树，支持多级文件夹、重命名、删除、播放中继续添加与多文件上传；支持从已绑定的 MinIO / WebDAV / OpenList 云存储浏览、跨目录搜索并选取音视频与歌词（只读引用，不占服务器空间）；一起听单个目录最多 **500** 个文件或文件夹，添加时实时计算并提示剩余容量。
- **一起玩**：五子棋、你画我猜、中国象棋、围棋、斗地主，包含同步画布、计分轮换、选边落子与完整游戏规则。
- **语音与屏幕共享**：多人语音（默认静音、说话高亮）、屏幕共享与自动画质调节。
- **聊天与文件**：文本、表情、图片、语音与任意文件消息，表情回应、2 分钟内撤回；文件与图片点对点直传，不占服务器存储。
- **界面与主题**：响应式桌面/移动端布局，默认亮色主题并可切换暗色，支持房间主题色与多种游戏视觉样式。

### 界面预览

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

完整功能说明见 [`docs/FEATURES.md`](docs/FEATURES.md)。

## 安装与依赖

### 环境与版本

| 依赖 | 要求 | 说明 |
|---|---|---|
| Go | 1.24+（开发使用 1.26） | 编译与运行 API 服务端 |
| Node.js | 24+ | 前端构建与类型生成 |
| Docker + Compose v2 | 最新稳定版 | 启动 PostgreSQL 17、Redis 7、coturn，或运行单镜像部署 |
| PostgreSQL / Redis / coturn | 17 / 7 / 最新稳定版 | 开发时由 `deploy/docker-compose.yml` 提供，生产已内置在镜像中 |

当前版本：**v0.0.3**。

### 安装依赖

```bash
# 安装前端依赖并生成前端类型
npm ci
npm run gen:ts

# 安装 Go 模块依赖
cd apps/server && go mod download
```

常用环境变量见 `apps/server/.env.example` 与 `deploy/.env.example`；本地开发默认值可直接连接 `deploy/docker-compose.yml` 启动的服务。

### 生产部署（单 Docker 镜像）

所有服务组件打包在一个 Docker 镜像内，只需暴露 Web 端口与语音中继端口：

```bash
cp deploy/.env.example deploy/.env   # 按需修改 HTTP_PORT、TURN_EXTERNAL_IP 等
./deploy/deploy.sh                   # 构建并启动；数据持久化在 appdata 卷 /data
```

Windows（Docker Desktop）等价命令：

```bat
copy deploy\.env.example deploy\.env
deploy\deploy.bat
```

预编译发布包可从 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 下载（`ShareTheFun-v0.0.3-linux-amd64.tar.gz`、`ShareTheFun-v0.0.3-linux-arm64.tar.gz`、`ShareTheFun-v0.0.3-windows-amd64.zip`、`SHA256SUMS`）。解压后无需安装 Go 或 Node.js，直接执行包内 `deploy/deploy.sh` 或 `deploy/deploy.bat` 即可。部署、HTTPS、备份与排障详见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

## 使用方法

### Web 界面使用流程

1. **注册并登录**：打开 <http://localhost:5173>，在登录页切换到「注册」创建账号。
2. **创建或加入房间**：在大厅点击「创建房间」，设置公开/私密、人数上限、标签与主题色；通过房间码或邀请链接加入。
3. **邀请好友**：在房间顶栏点击「邀请」，复制邀请链接、分享二维码或调用系统分享；邀请链接 7 天内可复用，邀请人离开房间后自动失效。
4. **添加媒体**：进入「管理」→ 文件管理，选择「一起看」或「一起听」，点击「添加」：
   - 粘贴直链/直播流链接、上传本地文件；
   - 在 B 站 / 网易云音乐 / QQ 音乐标签中输入链接解析，或直接输入关键词搜索（结果可分页加载、展开歌单/番剧、单条添加并播放或多选添加）；
   - 在「云存储」标签中选择已绑定的 MinIO/S3、WebDAV 或 OpenList，浏览目录、跨目录搜索或导入文件夹。
5. **播放与歌词**：点击文件行的「一起看 / 一起听」开始同步播放；一起听中网易云 / QQ 音乐的外语歌会自动显示原文 + 中文翻译双语歌词。
6. **通知与个人设置**：顶栏铃铛查看邀请、角色变更、被移出或房间解散等通知；点击头像进入个人设置管理资料、密码、账号绑定与云存储连接。

## 文档

- [`docs/FEATURES.md`](docs/FEATURES.md) — 完整功能一览
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — 路线图与更新记录
- [`docs/DESIGN.md`](docs/DESIGN.md) — 产品定位、范围边界与设计决策
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — 实时通信与活动协议
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — 生产部署、HTTPS、备份升级与排障
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 分钟演示/录屏脚本
- [`docs/releases/`](docs/releases/) — 版本发布说明

## 许可证

本项目采用 [MIT License](LICENSE) 开源。
