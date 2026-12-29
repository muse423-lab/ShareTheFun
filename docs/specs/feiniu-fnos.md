# ShareTheFun 需求规格：接入飞牛音乐与飞牛影视（fnOS）

> 文档类型：需求规格与验收标准（PRD）
> 目标版本：v0.0.4
> 状态：已实现并随 v0.0.4（2026-12-29）发布
> 日期：2026-12-28
> 关联模块：`apps/server`、`apps/web`、`packages/shared`、`tests/e2e`
> 相关文档：`docs/FEATURES.md`、`docs/PROTOCOL.md`、`docs/DESIGN.md`、`docs/ROADMAP.md`、`docs/specs/add-flow-and-sorting.md`

> 说明：
> 1. 本规格面向下一迭代，不修改任何已发布版本的历史发布说明。
> 2. **实施顺序**：先完成本规格的飞牛接入与验收，再实施已确认的「添加流程重构 + 集数排序」（`docs/specs/add-flow-and-sorting.md`）。本规格只做飞牛接入所需的最小前端改动，不顺手重构其他来源或现有添加弹窗结构。
> 3. 文中的上游接口路径、请求字段与签名约束仅用于说明服务端对接所需的协议事实；所有上游凭据、令牌、Cookie、签名客户端 key 等由服务端保管，不得进入仓库。**风险接受例外**：用户明确选择飞牛影视直连时，飞牛影视会话令牌会按 5.7 节以 `authorization` 查询参数出现在 302 `Location` 与浏览器媒体 URL 中；除此之外令牌不得进入浏览器、日志或其他响应。文档与示例不使用任何真实测试地址、账号、密码、IP 或令牌。

## 1. 背景与目标

### 1.1 背景

ShareTheFun 已支持个人云存储连接（MinIO/S3 兼容、WebDAV、OpenList）与 Emby/Jellyfin 媒体服务器连接；用户可以在「添加媒体」弹窗的「云存储」标签页中浏览/搜索云端媒体，添加为房间文件，并由服务端代理播放。

飞牛 fnOS（飞牛 NAS）用户通常同时拥有**飞牛影视**与**飞牛音乐**两个媒体子系统。用户希望用一个连接把两者接入 ShareTheFun：

- 在「一起看」添加内容时浏览/搜索飞牛影视中的电影、剧集（季/集）与视频，选中的条目可以播放并同步给房间成员；
- 在「一起听」添加内容时搜索或浏览飞牛音乐中的歌曲、专辑、歌单，选中的歌曲加入房间文件并可一起听；
- 连接配置一次即可同时服务一起看与一起听，不需要分别配置两个连接，也不新增独立的添加标签页；
- 凭据只保存在服务端；默认播放与封面经服务端代理；用户明确选择飞牛影视直连时，服务端通过 302 将浏览器重定向到飞牛上游直连地址（会话令牌仅出现在该 302 Location 与浏览器媒体 URL 中，风险接受与缓解见第 7 章）。

飞牛的上游接口使用独立的客户端签名头（`authx`）与登录令牌，媒体流/封面的地址、鉴权方式与 Emby/Jellyfin 不同；因此需要在现有云存储抽象内新增 `fnos` 连接类型及对应适配，同时保持既有存储类型与接口契约不变。

### 1.2 用户故事

- 作为房主/用户，我在个人设置 → 云存储中添加一个「飞牛 fnOS」连接，只填写服务地址、用户名与密码；保存后连接状态显示有效，并且我知道它会同时接入飞牛影视与飞牛音乐。
- 作为用户，如果我的飞牛服务地址写错、账号密码错误，或者飞牛影视/飞牛音乐只有一侧不可用，连接测试会告诉我具体是哪一侧有问题，而不是笼统地失败。
- 作为房间控制者，我在「一起看」的添加弹窗 →「云存储」→ 选择我的飞牛连接，看到的是飞牛影视的媒体库；我可以按媒体库浏览电影、剧集 → 季 → 单集，也可以输入关键词搜索电影/剧集/视频，勾选单条/多条添加，或对目录使用「导入文件夹」。
- 作为房间控制者，我在「一起听」的添加弹窗 →「云存储」→ 同一个飞牛连接，看到的是飞牛音乐的内容；我可以浏览曲库歌曲、专辑、歌单，进入专辑/歌单查看歌曲，也可以搜索歌曲并添加为一起听条目。
- 作为使用飞牛影视的房间控制者，我可以在云存储选择器中按来源选择「代理 / 直连」（默认代理）：选择直连时由服务端 302 跳转到飞牛上游媒体地址以便浏览器直连取流；为飞牛音乐选择直连时自动回退服务端代理，不影响播放。
- 作为房间成员，播放添加自飞牛影视的视频或飞牛音乐的歌曲时，默认经服务端代理取流并支持拖动进度条（Range 请求）、暂停/继续、刷新页面；一起听队列能看到歌曲的歌手、专辑与封面；代理模式下浏览器全程看不到飞牛的账号、令牌或 Cookie，飞牛音乐即使选择直连也自动回退服务端代理。
- 作为用户，飞牛连接删除或失效后，房间中已添加的条目仍保留并明确提示连接已失效；连接对我自己的账号隔离；房间其他成员播放我添加的媒体时默认由服务端代理，非连接所有者的直连请求自动回退代理，不向他们暴露我的飞牛凭据或直连令牌。
- 作为维护者与测试人员，我可以使用本地 Mock 飞牛服务完整验证上述流程，不依赖真实飞牛服务器，仓库里也不出现任何真实测试地址/账号/密码/令牌。

### 1.3 成功标准

- 个人设置可用单一 `fnos` 连接完成配置、编辑、测试与删除；凭据加密保存且任何接口/日志不回显密码、令牌、Cookie。
- 连接测试必须同时验证飞牛影视与飞牛音乐（登录并访问），任一不可用即判 `invalid` 并给出可读错误。
- 飞牛影视（watch）与飞牛音乐（listen）均支持浏览、关键词搜索、单条/批量添加、文件夹导入扫描（按分类收集 vod/audio）与服务端代理播放（GET/HEAD + Range）；飞牛影视支持按来源选择直连（服务端 302 到上游直连 URL，上游支持 Range/206），飞牛音乐选择直连时自动回退服务端代理。
- 单一连接按添加弹窗当前分类（一起看 `watch` / 一起听 `listen`）自动切换内容；`entries` 新增可选 `category` 查询参数并保持其他存储类型与旧客户端兼容。
- 房间文件 `source=storage`、`storage_kind=fnos`、`direct` 按选择保存（默认 false）；影视条目名称兼容现有统一文件排序规则；音乐条目保留歌手/专辑/时长/封面代理。
- 首版明确不提供歌词（歌词接口返回空）、不写回播放进度/收藏、不新增添加标签页；支持飞牛影视直连选项（飞牛音乐直连回退代理）；红果短剧保持全部服务端代理/解密、不提供直连选项；后续「添加流程重构 + 集数排序」按既定规格另行实施。
- 全部自动化测试使用本地 Mock 服务并通过；既有存储类型与既有端到端测试回归通过。

## 2. 范围与排除项

### 2.1 本次包含

| 编号 | 范围 |
|---|---|
| S1 | 新增云存储连接类型 `fnos`（数据库 CHECK 约束迁移、OpenAPI 枚举、生成类型、后端配置校验与存储适配） |
| S2 | 个人设置 → 云存储新增「飞牛 fnOS」配置表单：服务地址、用户名、密码；加密保存、编辑保留凭据、删除与引用计数沿用现有语义 |
| S3 | 服务端飞牛上游客户端：`authx` 签名头、飞牛影视登录、飞牛音乐登录、内存会话缓存、失效自动重新登录一次；连接测试同时验证两侧 |
| S4 | 飞牛影视（watch）：媒体库 → 电影/剧集 → 季 → 单集/视频的目录浏览、关键词搜索、文件夹导入扫描 |
| S5 | 飞牛音乐（listen）：曲库歌曲/专辑/歌单虚拟目录、专辑/歌单内歌曲浏览、关键词搜索、文件夹导入扫描 |
| S6 | `GET /api/v1/auth/me/storages/{storageId}/entries` 新增可选 `category=watch|listen` 查询参数（fnos 必用、其他存储类型忽略、向后兼容）与 fnos 面包屑 |
| S7 | 飞牛条目的房间文件创建：`source=storage`、`storage_kind=fnos`、`direct` 按选择保存（默认 false）、名称/集数命名、音乐元数据（artist/album/duration）与封面代理 |
| S8 | 播放与代理：房间文件视频/音频流 GET/HEAD + Range 透传；飞牛影视 `direct=true` 服务端 302 重定向到上游直连 URL；飞牛音乐 `direct=true` 自动回退服务端代理；封面代理（存储图片接口与房间封面接口）、fnos 歌词接口返回空 |
| S9 | 前端最小改动：设置页 fnos 表单与类型展示、云存储选择器识别 fnos 并传递 category、按来源提供代理/直连选择（默认代理）与提示、类型标签与 i18n |
| S10 | 错误语义与凭据安全、本地 Mock 飞牛服务与自动化测试、相关文档更新 |

### 2.2 明确不包含（排除项）

- **歌词**：首版不接入飞牛歌词接口、不导入 `.lrc` 为飞牛条目；`GET /api/v1/rooms/{code}/files/{fileId}/lyric` 对 fnos 条目返回 `{ "lyric": "" }`；为 fnos 提交 `mediaType=lyric` 视为不支持（400 `invalid_media_type`）。后续可作为可选能力扩展。
- **写入与同步**：不向飞牛写回播放进度、已播标记、收藏、删除、重命名、歌单编辑、用户管理等；所有访问对上游只读（登录与读取/播放解析除外）。
- **直连范围与回退**：飞牛影视支持用户选择直连（`direct=true` 时服务端 302 到上游直连 URL，见 5.7/7 章）；飞牛音乐上游不支持 URL 令牌直连，选择直连时自动回退服务端代理（不报错）；**红果短剧保持现状全部经服务端代理/本地解密，不新增直连选项**（`direct=false` 不变）；Emby/Jellyfin 仍始终服务端代理；MinIO/WebDAV/OpenList 既有直连行为不变。飞牛影视直连的令牌暴露风险与缓解见第 7 章，且非连接所有者的房间成员请求自动回退服务端代理。
- **独立添加标签页与添加流程重构**：不新增「飞牛」标签页、不改变添加弹窗现有标签顺序/结构/`data-stf-*` 钩子；飞牛通过现有「云存储」标签页接入；批量添加的通用重构、文件夹复用规则、部分失败重试与统一排序等功能按 `docs/specs/add-flow-and-sorting.md` 在后续阶段实施（本规格只保证 fnos 在现有添加流程下可用，并在后续规格生效后沿用其统一约定）。
- **转码 / HLS / 字幕**：不新增飞牛转码、HLS 重写、字幕、画质切换；代理模式只转发上游原始文件流（Range/HEAD），直连模式由浏览器访问上游媒体 Range 地址。浏览器不兼容的格式沿用现有兼容性提示。
- **飞牛影视/音乐写操作与附加接口**：不做直播/电视、播放历史、推荐、歌词、用户切换；不做库分类以外的自定义浏览视图。
- **其他存储类型行为变更**：MinIO/WebDAV/OpenList/Emby/Jellyfin 的配置、浏览、搜索、扫描、播放、封面、歌词、直连行为不变；`entries` 对它们忽略 `category`。红果短剧不新增直连选项，保持全部服务端代理/本地解密。
- **活动协议 storageType 扩展**：`watch`/`listen` 活动协议中的 `storageType` 仍只保留既有 `emby`/`jellyfin` 语义；fnos 房间文件不向活动源透传 `storageType`（播放使用同源房间流 URL，一起看活动源既有 `direct` 字段沿用房间文件 `direct`；封面使用房间文件 `cover` 字段），不修改 WebSocket 协议结构。
- **真实服务器自动化测试**：自动化测试不访问真实飞牛服务器；真实环境仅用于手工验收或临时环境变量验收，仓库/文档/测试代码不得记录真实测试地址、账号、密码、IP、令牌或 Cookie。
- **发布说明**：由发布阶段按 `docs/releases/TEMPLATE.md` 整理进 `docs/releases/v0.0.4.md`（本版本统一以 v0.0.4 于 2026-12-29 发布），不单独创建其他版本说明。

## 3. 角色与术语

| 术语 | 说明 |
|---|---|
| fnos | 新增云存储连接类型 `kind="fnos"`；一个连接同时提供飞牛影视与飞牛音乐能力 |
| 飞牛影视（media / watch） | fnOS 的影视子系统，上游基址路径 `/v`（API `/v/api/v1`，登录 `/v/api/v2`），对应一起看分类 `watch` |
| 飞牛音乐（music / listen） | fnOS 的音乐子系统，上游基址路径 `/music`（API `/music/api/v1`），对应一起听分类 `listen` |
| 单一连接 | 用户只配置一个 fnOS 连接（服务地址 + 用户名 + 密码）；不需要分别配置影视/音乐连接 |
| 虚拟路径 / remotePath | 服务端为 fnos 条目生成的稳定、不透明路径（含类别与上游 guid）；客户端只原样回传，不解析、不拼接 |
| 分类（category） | `watch`（一起看）或 `listen`（一起听）；用于 `entries`/`search`/`scan` 选择 fnos 子系统以及房间文件归属 |
| 直连（`direct=true`） | 房间文件保存的播放方式选择：默认 `false`（服务端代理）；飞牛影视 `true` 时服务端 `/stream` 302 到上游直连 URL；飞牛音乐 `true` 时自动回退服务端代理；红果短剧恒为 `false`（无直连选项） |
| 统一排序 | `docs/specs/add-flow-and-sorting.md` 定义的房间文件排序规则（文件夹在前、识别集数升序、自然名称、创建时间、ID）；本规格的影视集命名必须与之兼容 |
| 会话令牌 | 飞牛影视 `token` 与飞牛音乐 `userToken` 的统称；默认仅在服务端内存缓存与使用，不落库、不返回浏览器；唯一例外是飞牛影视 `direct=true` 时按 5.7 节将影视令牌作为 `authorization` 查询参数放入 302 Location/浏览器媒体 URL（风险接受与缓解见第 7 章） |
| 连接指纹 | 由类型、服务地址与凭据派生的缓存键；凭据变更后自然不复用旧会话（不得把明文凭据作为键或写入日志） |
| Mock 飞牛服务 | 测试时在本地回环启动、模拟飞牛影视与飞牛音乐上游协议的服务端；不依赖真实飞牛服务器 |
| 房间封面代理 | `GET /api/v1/rooms/{code}/files/{fileId}/cover` |
| 存储图片接口 | `GET /api/v1/auth/me/storages/{storageId}/image?path=`（可携带 `token` 查询参数供 `<img>` 使用） |

## 4. 功能需求 A：单一飞牛连接配置、校验与会话

### 4.1 连接类型与字段

- 新增存储类型 `fnos`（标签「飞牛 fnOS」，描述体现「飞牛影视与飞牛音乐」）。
- 个人设置 →「云存储」新增连接时选择「飞牛 fnOS」，表单字段：
  - 连接名称：沿用现有校验（去首尾空白 1–80 字符，不含换行/制表符）。
  - 服务地址 `endpoint`：用户填写 fnOS 基础地址（形如 `http://<host>:5666` 或 `https://<host>`，可含反向代理路径前缀）；仅接受 `http`/`https` 且含主机，不能包含 userinfo、查询参数或片段；保存时去首尾空白并去除末尾 `/`；最大 2048 字节。服务端在此基础地址后拼接上游 `/v/...` 与 `/music/...` 路径。
  - 用户名 `username`、密码 `password`：创建时必须同时提供；密码输入框为 password 类型；编辑时留空用户名/密码表示保留已存储值（与现有云存储更新规则一致）。
  - 不提供也不使用 Token/API Key、Bucket、根目录 `rootPath`、公开访问 URL `publicBaseUrl`；这些字段对 fnos 保存为空/忽略（编辑时按空清理），前端表单不展示对应输入项。
- 连接返回字段沿用 `CloudStorage` 结构：`type="fnos"`，`endpoint` 归一化后的基础地址，`bucket=""`、`rootPath=""`、`publicBaseUrl=""`，`status`/`statusMessage`/`referenceCount`/`lastCheckedAt` 等语义不变。
- fnos 允许用户配置局域网/内网地址（与现有自托管云存储/媒体服务器一致）；浏览器只访问 ShareTheFun 同源接口。

### 4.2 保存校验

- 创建/更新请求沿用 `POST /api/v1/auth/me/storages` 与 `PATCH /api/v1/auth/me/storages/{storageId}` 及 `CloudStorageCreateRequest`（`type: fnos`）。
- 服务端校验失败返回 400 `invalid_storage`，消息为可读中文，包括但不限于：
  - 服务地址为空/格式不正确/包含查询参数、片段或 userinfo；
  - 创建时缺少用户名或密码；
  - 连接名称非法；
  - 更新时既没有已存储用户名/密码也没有提供新的用户名/密码（凭据损坏/缺失场景）。
- 保存成功后沿用现有行为：创建/更新自动执行连接测试并持久化 `status`、`statusMessage`、`lastCheckedAt`，响应返回测试后的连接信息；不返回任何凭据字段。
- 更新连接地址或凭据后，后续请求必须使用新配置；旧连接指纹对应的内存会话不得被复用为有效缓存（凭据/地址变化后自然改用新键，旧键可按 TTL 到期清理）。

### 4.3 连接测试（必须同时验证两侧）

`POST /api/v1/auth/me/storages/{storageId}/test` 与保存后的自动测试共用同一逻辑，总超时沿用现有 15 秒连接测试超时。测试必须逐侧验证（顺序不限）：

1. **飞牛影视**：使用服务地址与账号密码登录飞牛影视成功，并调用至少一个只读接口确认可访问（例如获取媒体库列表）；
2. **飞牛音乐**：使用同一账号密码登录飞牛音乐成功，并调用至少一个只读接口确认可访问（例如获取曲库列表/第一页歌曲）。

判定与消息要求：

- 两侧均成功 → `status="valid"`、`statusMessage="连接成功"`。
- 任一侧失败（包括登录失败、账号无权限、接口不可访问、上游返回错误码、超时）→ `status="invalid"`，`statusMessage` 为可读中文并**明确指出失败的一侧**：
  - 仅影视不可用：消息必须包含「飞牛影视」（例如「飞牛影视登录失败或无法访问媒体库」）；
  - 仅音乐不可用：消息必须包含「飞牛音乐」；
  - 两侧均因账号/密码被拒：消息体现「账号或密码不正确」；
  - 地址不可达/网络错误：消息体现「无法连接飞牛服务」；
  - 超时：消息体现「连接飞牛服务超时」。
- 状态消息不得包含密码、上游令牌、Cookie、签名值、上游原始错误体；日志记录失败时同样只记录脱敏后的类别与连接 ID/类型，不记录凭据。
- 连接状态落库语义同现有云存储：`status`、`statusMessage`、`lastCheckedAt` 更新；前端列表/测试结果能展示失败原因。

### 4.4 会话令牌缓存与自动重登

- 服务端分别在内存中缓存**飞牛影视会话令牌**与**飞牛音乐会话令牌**，按连接指纹（类型 + 服务地址 + 凭据派生哈希）隔离；缓存不持久化到数据库/磁盘，默认不返回给浏览器（唯一例外：飞牛影视 `direct=true` 时按 5.7 节作为 302 `Location` 的 `authorization` 查询参数提供给连接所有者播放）。
- 同一连接的连续请求复用已缓存会话，不重复登录；影视与音乐两侧令牌相互独立，一侧失效/重新登录不影响另一侧会话。
- 当上游请求返回 HTTP 401/403 或业务鉴权失效码时：
  - 清除对应子系统的缓存会话；
  - **自动重新登录一次**并重试原请求；
  - 重试成功则正常返回结果；
  - 重新登录失败或重试仍鉴权失败则返回鉴权错误（见第 6 章错误语义），不得无限重试。
- 登录请求所需密码哈希（SHA-256 hex）与设备标识由服务端生成/维护；设备标识不包含用户敏感性信息，且不得把密码明文发送上游或写入日志。
- 上游请求统一由服务端发送并携带必需的 `authx` 签名头与鉴权头/Cookie；**除 5.7 节明确规定的飞牛影视直连 302 `Location` 查询参数（`authorization=<token>`）外**，这些头与令牌不得出现在任何 HTTP 响应头、JSON 响应正文、错误消息、房间文件字段、活动状态、房间快照、文档或日志中。
- 并发请求下会话缓存的读写必须线程安全；同一连接同侧登录应避免明显的并发风暴（例如缓存锁/单飞），但不要求新增外部依赖或分布式缓存。

### 4.5 连接管理与引用

- 列表/编辑/测试/删除接口语义沿用现有云存储；列表返回 `type: fnos` 且不包含凭据。
- 删除连接：引用该连接的房间文件保留；`referenceCount` 统计沿用现有逻辑；删除后房间内 fnos 条目的播放/封面/歌词按既有「连接已失效」返回 `410 cloud_storage_gone`（歌词接口沿用现有连接检查）。
- 每个用户只能管理、浏览、搜索、测试自己的连接；房间成员播放他人连接添加的 fnos 条目时，由服务端通过房间文件快照中的 `storageId` 解析凭据并代理，不要求成员拥有该连接；非连接所有者的飞牛影视直连请求也自动回退服务端代理，不返回含令牌的 302。

## 5. 功能需求 B：分类浏览、搜索、扫描、添加与播放

### 5.1 分类（category）与单一连接切换

- 单一 `fnos` 连接在「云存储」选择器中根据当前添加弹窗的分类自动展示对应内容：
  - 一起看（`watch`）：展示飞牛影视（媒体库 → 电影/剧集/季/集/视频、搜索、导入扫描）；
  - 一起听（`listen`）：展示飞牛音乐（歌曲/专辑/歌单虚拟目录、搜索、导入扫描）。
- `GET /api/v1/auth/me/storages/{storageId}/entries` 新增可选查询参数 `category=watch|listen`：
  - `fnos`：`category` 省略时按 `watch` 处理；不同分类的 `path` 互不兼容，路径与分类不匹配视为非法路径（400 `invalid_path`）；
  - 其他存储类型：接受并忽略该参数，返回与不带参数一致的结果；前端可以统一携带当前 category；
  - `category` 传入非 `watch`/`listen` 的值：400 `invalid_category`（消息与现有 scan/search 一致：「分类只能是 watch 或 listen」）。
- 前端云存储选择器请求 `entries` 时携带当前 category，并把 category 纳入请求缓存键；同一选择器实例切换分类时，必须重新加载对应根目录，并清空上一分类的路径、选择、搜索、文件夹预览与本地错误，避免把影视条目误加到一起听（或反之）。
- `search`、`scan` 已有 `category` 参数，fnos 按其切换影视/音乐；非法值返回 400 `invalid_category`。

### 5.2 虚拟路径约定（remotePath / entries path / image path）

fnos 路径由服务端生成、客户端原样回传（不解析、不自行拼接）；路径仅包含 URL 安全字符，归一化规则沿用 `storage.NormalizePath`（拒绝 `..`、NUL 等）。建议采用以下稳定形式：

| 分类 | 路径形式 | 说明 |
|---|---|---|
| watch | `vlib/<libraryGuid>` | 飞牛影视媒体库根目录 |
| watch | `vdir/<libraryGuid>/<itemGuid>`（可继续以 `/` 追加父级容器 guid） | 媒体库下的容器目录：目录/Directory、剧集（TV/Series）、季（Season）；最后一段为当前容器 guid，之前的容器段用于面包屑与上下文 |
| watch | `vplay/<itemGuid>` | 可播放视频条目（电影/单集/视频） |
| listen | `mroot/songs` | 曲库歌曲虚拟目录 |
| listen | `mroot/albums` | 专辑列表虚拟目录 |
| listen | `mroot/playlists` | 歌单列表虚拟目录 |
| listen | `malbum/<albumGuid>` | 专辑目录（进入查看歌曲） |
| listen | `mplaylist/<playlistGuid>` | 歌单目录（进入查看歌曲） |
| listen | `mtrack/<trackGuid>` | 可播放音频条目 |

要求：

- guid 段需为 URL 安全字符串（建议 `[A-Za-z0-9_-]{1,128}`；若上游 guid 含其他字符，由服务端转义/编码为不透明段，不直接把令牌或凭据放入路径）。
- 同一上游条目在不同接口（entries/search/scan/房间条目/封面）返回/使用的 path 必须一致且稳定，便于 `remotePath` 复用与封面解析。
- 路径前缀决定媒体类型：`vplay/` 仅允许 `vod`，`mtrack/` 仅允许 `audio`；目录路径（`vlib/`、`vdir/`、`mroot/`、`malbum/`、`mplaylist/`）不是可添加的文件。
- 面包屑：fnos 对非根目录返回 `breadcrumbs`（与 Emby/Jellyfin 响应一致），每项 `{name, path}`，`name` 为用户可读的上游标题，`path` 为可再次请求 `entries` 的有效路径；根路径不返回或返回空数组。音乐虚拟目录根的面包屑名称为「歌曲」「专辑」「歌单」。

### 5.3 飞牛影视（watch）浏览

- 根目录（`path=""`，`category=watch` 或省略）：列出全部飞牛影视媒体库目录，条目 `isDir=true`、`itemType="library"`、`name` 为媒体库标题（空则回退如「媒体库」）、`path=vlib/<libraryGuid>`；媒体库分类 Movie/TV/Mix/Others 均可列出；媒体库数量/计数获取失败不得导致整个根目录失败（计数仅可选用）。
- 媒体库根目录：列出该库的电影/剧集/目录，映射为：
  - 电影（Movie）→ 可播放条目 `mediaType="vod"`、`itemType="movie"`；
  - 剧集（TV/Series）→ 目录 `isDir=true`、`itemType="series"`；
  - 目录（Directory）→ 目录 `isDir=true`、`itemType="folder"`；
  - 视频（Video）→ 可播放条目 `mediaType="vod"`、`itemType="video"`；
  - 单独出现的单集（Episode）→ 可播放条目 `mediaType="vod"`、`itemType="episode"`。
- 进入剧集目录：通过季列表接口返回季目录（`isDir=true`、`itemType="season"`，`name` 为季标题/可读季名，路径在剧集路径下追加季 guid）。
- 进入季目录：通过单集列表接口返回单集（可播放 `mediaType="vod"`、`itemType="episode"`），名称遵循 5.6 节集数命名规则。
- 进入 Directory 目录：列出其子目录与可播放视频，可继续逐级浏览；非视频/非目录条目忽略，不作为可播放条目返回。
- 条目字段：
  - `mediaType`: 视频可播放条目为 `vod`，目录/媒体库为空；
  - `duration`: 秒（上游时长/runtime 按实际单位换算为秒，未知为 0）；
  - `hasThumbnail`: 上游返回 poster 时为 true（媒体库可选）；
  - `displayPath`: 可选的上下文（如剧名 · 季名），不得包含凭据；
  - `size`: 上游提供时透传，否则 0；
  - `container`: 可选（上游扩展名/容器）。
- 大媒体库：服务端应聚合上游分页直到返回足够条目；单次 `entries` 返回条目数沿用现有 `cloudStorageMaxEntries`（2000）上限，按现有规则排序（文件夹在前、名称忽略大小写）。无分页查询参数新增。

### 5.4 飞牛影视搜索与文件夹导入扫描

- 关键词搜索 `GET /api/v1/auth/me/storages/{storageId}/search?q=&category=watch&limit=&offset=`：
  - `q` 去首尾空白后 1–80 字符，否则 400 `invalid_input`；`limit` 沿用默认 50、最大 50；`offset` 沿用 0–199、总上限 200；返回 `CloudStorageSearchResponse` 结构不变。
  - 调用飞牛影视搜索接口；对外结果必须只包含**可播放视频条目**（电影、剧集单集、视频，`mediaType="vod"`、路径 `vplay/<guid>`），名称/元数据/封面/时长与浏览一致；若上游搜索结果返回剧集/季容器，服务端需在结果上限内展开到单集，或保证上游本身能返回单集；不得把目录/容器作为可添加结果返回。
  - 搜索必须能命中电影、剧集单集与视频三类内容；空结果返回 200 `items=[]`、`hasMore=false`；`offset/nextOffset/hasMore` 正确。
  - 搜索错误映射见第 6 章（鉴权失败 502 `cloud_storage_auth`、上游/超时 502 `cloud_storage_upstream` 等）。
- 文件夹导入扫描 `GET /api/v1/auth/me/storages/{storageId}/scan?path=&category=watch&limit=`：
  - 仅接受与 `category` 匹配的目录路径（媒体库/剧集/季/目录）；空路径、文件路径、跨分类或非法路径返回 400 `invalid_path`。
  - 递归遍历可见容器，仅收集可播放视频条目（`mediaType="vod"`），跳过目录、非视频与其他类型；条目字段/命名与浏览一致。
  - 沿用现有扫描限制：默认/最大 `limit=200`、最多访问 500 个目录、总超时 60 秒；达到条目上限、目录上限或队列仍有未访问目录时 `truncated=true`；响应结构 `{ path, category, items, truncated }` 不变。
  - 选择器对目录显示「导入文件夹」按钮，点击后调用该 scan 接口并把结果作为 `kind="folder"` 选择提交；文件夹名称取被扫描目录的显示名（去首尾空白、≤80 字符）。

### 5.5 飞牛音乐（listen）浏览、搜索与文件夹导入扫描

- 根目录（`path=""`，`category=listen`）：返回三个虚拟目录，`isDir=true`、`itemType="folder"`：
  - `mroot/songs`：名称「歌曲」；
  - `mroot/albums`：名称「专辑」；
  - `mroot/playlists`：名称「歌单」。
- 歌曲目录（`mroot/songs`）：分页聚合飞牛音乐曲库歌曲，映射为音频条目：
  - `isDir=false`、`mediaType="audio"`、`itemType="audio"`、`path=mtrack/<trackGuid>`；
  - `name`：歌曲标题（去首尾空白，≤80 字符；空则回退「未命名歌曲」）；
  - `artist`：艺人名（多个艺人用「 / 」拼接；取上游 artist(s) 字段并兼容字符串/数组）；
  - `album`：专辑名；
  - `duration`：秒 = 上游毫秒 / 1000（未知为 0）；
  - `hasThumbnail`：上游存在 coverId 时为 true；
  - `displayPath`：如「艺人 · 专辑」（空项省略）；
  - `size`：上游未提供时为 0；`container`：上游/路径扩展名可用时提供。
  - 聚合分页至多返回现有 entries 上限 2000 项；排序沿用现有文件夹优先、名称忽略大小写排序（具体前端展示不再二次排序）。
- 专辑目录（`mroot/albums`）：列出专辑目录（`isDir=true`、`itemType="musicAlbum"`、`name` 为专辑名、`path=malbum/<albumGuid>`、有封面则 `hasThumbnail=true`）。进入专辑（`malbum/<guid>`）：通过专辑详情与专辑歌曲列表接口列出该专辑歌曲（字段同歌曲条目，`path=mtrack/<guid>`）；无歌曲时返回空列表。
- 歌单目录（`mroot/playlists`）：列出歌单目录（`isDir=true`、`itemType="musicPlaylist"`、`name` 为歌单名、`path=mplaylist/<playlistGuid>`，有封面则 `hasThumbnail=true`）。进入歌单（`mplaylist/<guid>`）：列出该歌单歌曲（字段同歌曲条目）；无歌曲时返回空列表。具体歌单详情/歌曲列表的上游接口由后端核实并对接（见第 9 章待确认项），对外行为必须满足「可进入歌单查看并添加歌曲」。
- 音乐搜索 `GET /api/v1/auth/me/storages/{storageId}/search?q=&category=listen&limit=&offset=`：
  - `q`/分页/上限校验同影视搜索；调用飞牛音乐搜索歌曲接口，返回音频条目（字段同 5.5 歌曲条目）；不返回目录/视频；空结果 200 空数组；分页 `offset/nextOffset/hasMore` 正确。
- 音乐文件夹导入扫描 `GET /api/v1/auth/me/storages/{storageId}/scan?path=&category=listen&limit=`：
  - 目录路径包括 `mroot/songs`、`mroot/albums`、`mroot/playlists`、`malbum/<guid>`、`mplaylist/<guid>`；空路径/文件路径/跨分类/非法路径返回 400 `invalid_path`。
  - 递归遍历容器，只收集音频条目（`mediaType="audio"`），不返回目录/歌词/非音频；同一歌曲在单次扫描结果中按 path 去重（例如同一歌曲同时出现在专辑与歌单中时只保留一条）。
  - 沿用现有扫描限制与 `truncated` 语义（limit 默认/最大 200、最多 500 目录、60 秒超时）；响应结构不变。
- 音乐只读：浏览/搜索/扫描/播放不调用任何写接口。

### 5.6 房间文件创建、命名与元数据

- 添加方式沿用现有「云存储」选择器与添加流程：
  - 选择单个/多个文件：直接添加到当前分类当前目录（`kind="files"`）；
  - 选择目录「导入文件夹」：按现有云存储文件夹导入流程创建/使用子文件夹（后续 `add-flow-and-sorting` 规格生效后改为创建或复用同名子文件夹）；
  - 单条选择与批量选择均通过现有 `POST /api/v1/rooms/{code}/files/items` 逐条创建；不新增批量接口。
- fnos 条目创建的房间文件约定：
  - 请求：`source="storage"`、`storageId=<fnos 连接 id>`、`remotePath=<fnos 路径>`、`mediaType`（`vod`/`audio`）、`name`、`duration`、`direct`（可选，默认 false；按用户选择保存）、可选的 `artist`/`album`、`cover:null`（由服务端设置音乐封面）。
  - 服务端字段：`source="storage"`；`storage_kind`（API `storageType`）快照 `"fnos"`；`storage_id`、`storage_name`、`remote_path` 快照写入；`url` 为服务端生成的同源流地址 `/api/v1/rooms/{code}/files/{id}/stream`；`category` 由媒体类型决定（`vod`→`watch`，`audio`→`listen`）；`direct` 按请求保存（缺省/未提供为 `false`；不再强制为 `false`；飞牛音乐 `direct=true` 也保存 `true`，播放时自动回退服务端代理）。
  - 路径校验：fnos `remotePath` 必须是合法的可播放路径（`vplay/<guid>` 对应 `vod`，`mtrack/<guid>` 对应 `audio`）；格式非法/目录路径/不匹配 → 400 `invalid_storage_path` 或 `invalid_media_type`；fnos 不支持 `lyric`（400 `invalid_media_type`）。创建时不强制联网访问上游（沿用现有云存储创建语义），播放/封面时再解析。
  - 直连选择粒度：云存储选择器按当前 fnos 来源提供「代理 / 直连」选择（复用现有文件存储的「默认播放方式」交互，默认代理），同一次选择或文件夹导入提交的条目均保存该 `direct` 值；Emby/Jellyfin 不受此选择影响（保持 `direct=false`）；红果短剧不提供直连选项。选择器交互/提示见 5.8 节。
- 视频条目命名（必须兼容现有统一排序规则）：
  - 电影（Movie）/ 视频（Video）：使用上游标题（去首尾空白、去除控制空白），≤80 个 Unicode 字符；空则回退「未命名」。
  - 单集（Episode）：读取剧名（上游 `tv_title`，缺失时取 `parent_title`/遍历上下文中的剧集标题，仍缺失回退「剧集」）、季号（`season_number`，缺失或 ≤0 视为 1）、集号（`episode_number`）。
    - 季号为 1（或缺失）且集号 >0：名称 = `<剧名> 第<集号>集`；
    - 季号 ≥2 且集号 >0：名称 = `<剧名> S<两位季号>E<两位集号>`（如 `示例剧 S02E01`）；
    - 集号缺失或 ≤0：使用上游单集标题（≤80），空则回退「未命名」；
    - 名称总长 ≤80 字符；剧名过长时优先截断剧名部分，**保留季/集标记**（如 `第2集`、`S02E01`）以便排序正确。
  - 这样既符合统一排序对 `第N集` 与 `SxxEyy` 的识别（单季默认 season=1、多季按季+集），也避免「第10集」排在「第2集」前。
- 音乐条目命名与元数据：
  - `name` = 歌曲标题（≤80 字符；空回退「未命名歌曲」），不拼接艺人；
  - `artist` / `album` 保存上游元数据（去首尾空白，≤200 字符，空则不设置）；`duration` 保存秒数（0–24 小时既有校验）；
  - `cover` 设置为同源房间封面代理地址 `/api/v1/rooms/{code}/files/{fileId}/cover`（服务端生成，覆盖请求中的空/其他值），用于一起听队列与播放器显示封面；
  - 一起听目录与播放队列不设数量上限（已取消 500 项容量限制、截断提示与 `409 directory_full`；`queue_full` 同步移除）；允许重复添加同一歌曲。
- 选择器条目元数据映射汇总：

| fnos 条目 | isDir | itemType | mediaType | 关键元数据 |
|---|---|---|---|---|
| 影视媒体库 | true | library | — | name=库标题 |
| 影视剧集/季/目录 | true | series / season / folder | — | name=标题；面包屑可读 |
| 影视电影 | false | movie | vod | name=电影标题；hasThumbnail=poster；duration 秒 |
| 影视单集 | false | episode | vod | name=剧名 第N集 / SxxEyy；duration 秒；hasThumbnail |
| 影视视频 | false | video | vod | name=视频标题；duration 秒 |
| 音乐虚拟目录 | true | folder | — | 名称：歌曲 / 专辑 / 歌单 |
| 音乐专辑 | true | musicAlbum | — | name=专辑名；hasThumbnail=封面 |
| 音乐歌单 | true | musicPlaylist | — | name=歌单名；hasThumbnail=封面（如有） |
| 音乐歌曲 | false | audio | audio | name=标题；artist/album/duration（秒）/hasThumbnail |

### 5.7 播放方式（代理/直连）、封面与歌词

- **播放方式选择（房间文件 `direct` 字段）**：
  - 添加飞牛条目时由云存储选择器按来源选择「代理 / 直连」，默认代理；房间文件保存 `direct`（`false`=代理，`true`=直连）；创建条目时不再强制 `direct=false`（Emby/Jellyfin 房间文件仍保持 `direct=false`）。
  - 飞牛影视（`mediaType=vod`）`direct=false`（默认）：所有 GET/HEAD/Range 经服务端代理流，不返回 302，不暴露令牌/Cookie。
  - 飞牛影视 `direct=true`：仅当播放请求者为**房间成员且为该房间文件所引用 fnos 连接的所有者**时，`GET` / `HEAD /api/v1/rooms/{code}/files/{fileId}/stream` 返回 `302 Found`，`Location` 为飞牛上游直连绝对 URL：`GET <endpoint>/v/api/v1/media/range/<media_guid>?authorization=<url-encoded token>`（由服务端先通过 `play/info {item_guid}` 解析 `media_guid` 并取当前有效的影视会话令牌；上游该直连 URL 支持 Range/206，不要求 `authx` 或额外 Header，由浏览器直接访问）。302 响应体为空、带 `Cache-Control: no-store`；若请求者不是该连接所有者（即使同为房间成员），不发 302、不暴露令牌，自动回退服务端代理流（不报错，仍支持 Range/HEAD）。
  - 飞牛音乐（`mediaType=audio`）`direct=true`：上游不支持 URL 令牌直连，统一自动回退服务端代理流（不报错、不返回 302、不暴露令牌），Range/HEAD 语义与代理模式一致；房间文件仍保存 `direct=true`。
  - 红果短剧不使用本节的 fnos 直连能力，保持全部服务端代理/本地解密（`direct=false`，无直连选项）。
  - 非 fnos 存储类型保持各自既有直连/代理行为不变。
- **飞牛影视代理流与直连解析的错误**（`GET` / `HEAD /api/v1/rooms/{code}/files/{fileId}/stream`）：
  - 仅房间成员可访问（沿用现有认证，媒体元素可通过查询参数携带令牌）；连接删除 410 `cloud_storage_gone`；路径/配置非法 400 `invalid_cloud_file`；上游文件不存在 404 `cloud_file_not_found`；上游鉴权失败（服务端自动重新登录一次后仍失败）502 `cloud_storage_auth`；其他上游/超时 502 `cloud_storage_upstream`；非成员/未登录 403/401。直连模式下解析 `media_guid`/获取令牌失败同样按上述错误映射（不发 302）。
  - 代理模式（`direct=false` 或直连自动回退）下：
    - 解析流程由服务端完成：由 `remotePath` 提取影视 item guid → 调用上游播放信息接口取得 `media_guid` → 携带鉴权头请求上游媒体 Range 接口；上游返回的文件/流信息不落库、不返回浏览器。
    - 必须支持完整 GET 与 Range：无 Range 返回 200 完整流；`Range` 透传上游并返回 206、正确的 `Content-Range`、`Content-Length`、`Accept-Ranges: bytes` 与对应字节；上游 416 时透传 416 与 `Content-Range`；HEAD 不返回响应体且返回可用的 `Content-Type`、`Accept-Ranges` 与长度/范围头，不得因 HEAD 下载完整文件。
    - **Content-Type**：上游媒体接口返回 `application/octet-stream` 时，服务端必须按上游条目文件路径/文件名（或房间文件名）扩展名补全正确的视频类型（如 `.mp4`→`video/mp4`、`.webm`→`video/webm`、`.mkv`→`video/x-matroska`、`.flv`→`video/x-flv` 等）；确实无法判断时才保留 `application/octet-stream`；任何情况下不得把 HTML 响应当作媒体返回。
    - 响应头沿用云存储流约定：`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`；流式转发、不缓存/不落盘；长视频不设置整体超时，沿用连接/响应头超时。
  - 直连模式（302）下浏览器直接访问上游媒体 Range 地址，后续 Range 由浏览器发往上游（不再经过 ShareTheFun）；直连 URL 不落库、不进入活动状态/房间快照；若令牌在播放期间失效导致直连失败，用户重新播放（服务端重新取有效令牌）或以代理方式重新添加后可恢复，不自动改写已保存的 `direct`。
  - 不提供 fnos 的 HLS 转码回退与 `?hls=1`/`?transcode=1` 能力；`watch` 前端不会对 fnos 发起这些参数（`storageType` 不设为 emby/jellyfin）。
- **音频流代理与直连回退**（同一房间流接口 GET/HEAD；无论 fnos 音乐条目的 `direct` 为 false 还是 true 均回退为服务端代理）：
  - 由 `remotePath` 提取 track guid → 携带鉴权头请求上游 `track/stream?guid=`，Range/HEAD 语义、状态码、字节范围与响应头要求同影视代理流；
  - 上游返回 octet-stream 时同样按文件名/扩展名推断音频类型（如 `.mp3`→`audio/mpeg`、`.flac`→`audio/flac`、`.m4a`→`audio/mp4`、`.wav`→`audio/wav`、`.ogg`→`audio/ogg`），不得返回 HTML；
  - 自动重登、错误映射（401/403→重登后 502 `cloud_storage_auth`、404 `cloud_file_not_found`、连接删除 410、其他 502）同影视流；不返回 302、不暴露令牌/Cookie。
- **封面代理**：
  - 存储图片接口 `GET /api/v1/auth/me/storages/{storageId}/image?path=<fnos 路径>` 支持 fnos 的媒体库/电影/剧集/季/单集/视频/专辑/歌单/歌曲条目：服务端按路径解析上游 poster 路径/coverId 并带鉴权头拉取图片，仅接受图片响应（如 `image/*`；上限沿用 5 MiB），返回 `image/*` 字节，`Cache-Control: private, max-age=3600`、`X-Content-Type-Options: nosniff`；不重定向到上游、不返回上游 URI 中的鉴权参数；无封面返回 404 `image_not_found`。
  - 房间封面接口 `GET /api/v1/rooms/{code}/files/{fileId}/cover` 支持 fnos 音频（以及如设置了的 fnos 视频）房间文件，返回图片字节，响应头同存储图片接口；无封面返回 404 `cover_not_found`；连接已删除 410 `cloud_storage_gone`；非成员 401/403；上游错误按既有流错误映射。
  - 封面始终由服务端代理，不受房间文件 `direct` 值影响；`hasThumbnail` 只有在能解析到封面标识时为 true；图片获取失败不导致列表/搜索/添加失败。
- **歌词**：`GET /api/v1/rooms/{code}/files/{fileId}/lyric` 对 fnos 条目不做上游请求，返回 200 `{ "lyric": "" }`（与现有非媒体服务器存储的降级行为一致）；首版不支持歌词导入/匹配飞牛歌词，后续可选扩展。

### 5.8 前端最小改动（不重构添加流程）

- **个人设置 → 云存储（`StorageSettingsPanel`）**：
  - 类型列表新增「飞牛 fnOS」；类型卡片包含名称与描述（例如「飞牛影视与飞牛音乐」）；列表展示连接类型标签/徽章与 `type=fnos` 状态。
  - 选择 fnos 时表单展示：连接名称、服务地址（标签/占位提示说明填写 fnOS 基础地址，如 `http://<fnos-host>:5666`）、用户名、密码；隐藏 Token/API Key、Bucket、根目录、公开访问 URL 字段，不提交这些字段。
  - 创建时必填校验（名称、地址、用户名、密码）与错误提示沿用主题化表单错误/Toast；编辑时留空用户名/密码显示「留空保留原值」语义；保存/测试/删除沿用现有流程与状态展示。
  - 新增对应中/文 i18n key（类型名称/描述、fnos 服务地址标签/占位/提示），保持现有 zh-CN 风格。
- **云存储选择器（`CloudStoragePicker`）与 API 封装**：
  - 对 `fnos` 按来源提供「代理 / 直连」播放方式选择（复用现有文件存储的「默认播放方式」样式），默认「代理」；显示提示说明：代理模式全部经服务端代理且不暴露令牌；飞牛影视直连会由服务端 302 跳转到飞牛上游直连地址（浏览器 URL 将携带临时授权参数，仅连接所有者播放时生效，其他成员自动回退代理）；飞牛音乐直连自动回退服务端代理；封面始终经服务端代理。Emby/Jellyfin 仍隐藏该切换且固定服务端代理；不显示「未配置公开访问 URL 时直连回退」提示。
  - `api.storage.entries(storageId, path, category)` 增加可选 `category` 参数查询字符串；选择器用当前 `category` 调用 `entries`，查询键包含 category；分类变化时重置路径/选择/搜索/预览错误并加载对应根目录（或在父组件按 category 重新挂载）。
  - 类型标签补充「歌单」（`musicPlaylist`），继续使用现有媒体库/电影/剧集/季/单集/视频/音频/专辑标签；封面缩略图走现有存储图片接口；`toPickerFile` 对 fnos 条目使用结构化元数据分支并保留 `artist`/`album`/`duration`/`container`，`direct` 取当前选择的代理/直连模式（默认 false；Emby/Jellyfin 仍固定 false）；文件夹导入的条目同样应用当前选择。
  - 搜索结果与目录条目均可勾选单条/多条添加；目录显示「导入文件夹」并携带 category 调用 scan；底部已选计数、错误提示沿用现有逻辑；一起听不再显示目录容量提示或截断，云存储选择器自身 200 项选择/扫描上限保持现状。
- **添加弹窗与播放**：
  - 不新增独立「飞牛」标签页；「云存储」标签页对一起看/一起听均列出 fnos 连接；不改变现有标签页顺序、DOM 结构、`data-stf-*` 测试钩子与可访问性标签；红果短剧不新增直连选项。
  - 添加 fnos 条目（视频/音频）通过现有 `api.rooms.createItem` 提交 `source:"storage"`、`storageId`、`remotePath`、`artist`、`album`、`duration`、`direct:<当前选择值，默认 false>`、`cover:null`；服务端保存 `direct` 并设置音乐封面。
  - 播放仍使用房间文件 URL；一起看/一起听现有加载器与同步引擎无需针对 fnos 特殊分支（浏览器自动跟随影视直连 302；音乐/非所有者由服务端透明代理回退）；一起听封面使用 `file.cover`；无歌词时沿用现有空歌词/演示回退行为。
  - 本规格不重构其他来源的添加逻辑、不修改批量部分失败重试/文件夹复用等（后续规格统一处理）；现有「云存储」添加流程的行为除上述必要改动外保持不变。

## 6. 接口与数据契约

### 6.1 复用的现有接口

| 接口 | 变更 | 契约 |
|---|---|---|
| `GET/POST /api/v1/auth/me/storages` | 类型枚举新增 `fnos` | 请求/响应字段结构不变；fnos 使用 `endpoint`、`username`、`password`，`bucket/rootPath/publicBaseUrl` 为空；响应无凭据 |
| `PATCH/DELETE /api/v1/auth/me/storages/{storageId}` | 支持 `fnos` | 语义同现有；更新时空用户名/密码保留旧值；删除保留房间条目 |
| `POST /api/v1/auth/me/storages/{storageId}/test` | 支持 `fnos` 双侧验证 | 返回更新后的 `CloudStorage`（含 status/statusMessage/lastCheckedAt） |
| `GET /api/v1/auth/me/storages/{storageId}/entries` | **新增可选 `category` 查询参数** | 响应结构不变 `{path, breadcrumbs?, items}`；fnos 按分类返回目录；其他存储类型忽略参数 |
| `GET /api/v1/auth/me/storages/{storageId}/search` | fnos 分支 | 参数/响应结构不变（`q`, `category`, `limit`, `offset`；`CloudStorageSearchResponse`） |
| `GET /api/v1/auth/me/storages/{storageId}/scan` | fnos 分支 | 参数/响应结构不变（`path`, `category`, `limit`；`CloudStorageScanResponse`） |
| `GET /api/v1/auth/me/storages/{storageId}/image` | 支持 fnos 条目 | 图片字节响应 + 查询 `path`/可选 `token`；无封面 404 |
| `POST /api/v1/rooms/{code}/files/items` | 支持 fnos `remotePath` 校验与元数据 | 请求/响应结构不变；fnos 保存请求中的 `direct`（默认 false），音乐设置封面代理 |
| `GET/HEAD /api/v1/rooms/{code}/files/{fileId}/stream` | 支持 fnos 代理与影视直连 302 | `direct=false`/音乐/非所有者代理（Range/HEAD）；所有者飞牛影视 `direct=true` 返回 302 到上游直连 URL；响应头与错误语义见 5.7/6.4 |
| `GET /api/v1/rooms/{code}/files/{fileId}/cover` | 支持 fnos | 图片字节；响应头见 5.7 |
| `GET /api/v1/rooms/{code}/files/{fileId}/lyric` | fnos 降级 | 200 `{ "lyric": "" }` |

不新增飞牛专用 REST 接口；不修改 WebSocket 活动协议；不新增批量创建/get-or-create 文件夹接口。

### 6.2 `entries` 的 `category` 扩展契约

`GET /api/v1/auth/me/storages/{storageId}/entries?path=<路径>&category=<watch|listen>`

- 查询参数：
  - `path`（可选，默认空）：相对连接根的目录路径；fnos 使用 5.2 节虚拟路径。
  - `category`（可选）：`watch` 或 `listen`；省略时对 fnos 默认 `watch`；非空且非这两个值 → 400 `invalid_category`（`{error:{code:"invalid_category", message:"分类只能是 watch 或 listen"}}`）。
- 响应（200，结构不变）：`CloudStorageEntryListResponse { path, breadcrumbs?, items }`。
  - `path` 回显归一化后的请求路径；
  - `breadcrumbs`：fnos 非根路径返回（其他存储类型保持现状——仅 Emby/Jellyfin 返回）；每项 `{name, path}`；
  - `items`：`CloudStorageEntry[]`，沿用字段 `name/path/isDir/size/modifiedAt?/mediaType?/itemType?/hasThumbnail?/displayPath?/artist?/album?/duration?/container?`；fnos 的 `itemType` 取值包括 `library`、`movie`、`series`、`season`、`episode`、`video`、`folder`、`musicAlbum`、`musicPlaylist`、`audio`。
- 兼容性：
  - 不带 `category` 的旧调用对 fnos 等价于 `watch`；
  - 对其他存储类型（minio/webdav/openlist/emby/jellyfin），携带合法 `category` 与不携带的行为完全一致（忽略）；非法 `category` 仍按参数校验返回 400；
  - 旧客户端调用其他接口不变；
  - OpenAPI 中的 `entries` 增加可选 `category` 查询参数定义（enum: `watch`, `listen`），`CloudStorageEntry.itemType` 描述补充 `musicPlaylist` 等新值；前端生成类型同步。

### 6.3 飞牛上游协议映射（服务端实现契约）

> 以下为后端对接所需的上游协议约束；客户端不得直接调用上游。上游签名 key、客户端标识、令牌、Cookie 等由服务端实现与保管，不在文档、响应、日志中出现。所有上游请求携带 `authx` 头（`nonce=...&timestamp=...&sign=<md5>` 形式，签名基于上游客户端固定 key、客户端 API key、请求路径、nonce、毫秒时间戳、GET 参数排序后 `decodeURIComponent` 哈希或 POST JSON body 的 MD5）；具体签名实现细节由后端负责并需用 Mock 验证请求含完整 `authx`。

**通用**

| 项目 | 约束 |
|---|---|
| 基础地址 | 用户配置的 `http://<host>:<port>`（可含路径前缀）；影视 API 位于 `<endpoint>/v/api/v1`（登录 `/v/api/v2`），音乐 API 位于 `<endpoint>/music/api/v1` |
| 登录密码 | 请求体中的密码为明文密码的 SHA-256 十六进制字符串；不得把明文密码发给上游或写入日志 |
| 业务响应 | 上游常以 `{code:0,data:...}` 返回；`code != 0` 视为上游错误，需按语义映射为鉴权/不存在/上游错误（鉴权失效触发一次自动重登） |
| 超时/限制 | 列表/搜索/扫描沿用连接/扫描超时（15s/60s）；流式响应不设整体超时但限制连接与响应头时间；JSON 响应体读取设置上限；分页循环设置最大页数/条目上限避免死循环 |
| 只读 | 不调用任何写接口（播放进度、收藏、删除、编辑等） |

**飞牛影视**

| 能力 | 上游接口 | 说明 |
|---|---|---|
| 登录 | `POST /v/api/v2/user/loginByPassword` | JSON `{username, password:<SHA-256 hex>, app_name:"trimemedia-web"}`；响应 `{code:0,data:{token}}`；后续请求头 `Authorization: <token>` |
| 媒体库列表 | `GET /v/api/v1/mediadb/list` | 返回媒体库 guid/title/category（Movie/TV/Mix/Others）；`GET /v/api/v1/mediadb/sum` 可用于计数（可选） |
| 媒体库根/目录浏览 | `POST /v/api/v1/item/list` | 媒体库根：`ancestor_guid=<库 guid>` + `tags:{type:["Movie","TV","Directory","Video"]}` + `page/page_size`，返回分组后的电影/剧集（TV）或目录；目录子项：`parent_guid=<目录 guid>`（可带分页）；条目字段含 guid/type/title/tv_title/parent_title/season_number/episode_number/duration/runtime/poster/path 等；后端需兼容返回结构字段差异并分页聚合 |
| 季/集 | `GET /v/api/v1/season/list/<剧集 guid>`；`GET /v/api/v1/episode/list/<季 guid>` | 分别获得季列表与单集列表；条目详情可用 `GET /v/api/v1/item/<guid>` |
| 搜索 | `GET /v/api/v1/search/list?q=<关键词>` | 后端验证实际返回结构并映射为可播放视频结果；保证电影/剧集单集/视频可被搜到 |
| 封面 | `GET /v/api/v1/sys/img<poster 路径>?w=400` | 需鉴权；返回图片（如 `image/webp`）；服务端代理图片字节，不暴露上游地址/鉴权头 |
| 播放信息 | `POST /v/api/v1/play/info` | JSON `{item_guid}`；响应含 `media_guid` 等信息 |
| 媒体流 | `GET /v/api/v1/media/range/<media_guid>` | 代理模式：需鉴权头，支持 Range/206；上游可能返回 `application/octet-stream`，服务端需按文件名/扩展名补正确 `Content-Type`；不依赖上游临时直链。直连模式：同一路径带查询参数 `authorization=<token>` 且不需要 `authx`/额外 Header，支持 Range/206，由浏览器直连（仅飞牛影视 `direct=true` 且连接所有者的房间成员；见 5.7/7 章）。 |

**飞牛音乐**

| 能力 | 上游接口 | 说明 |
|---|---|---|
| 登录 | `POST /music/api/v1/user/password-login` | JSON `{username, password:<SHA-256 hex>, deviceId}`；响应 `{code:0,data:{userToken,user}}`；后续请求 `Authorization: <userToken>`（或 Cookie `music-token=<token>`） |
| 歌曲搜索 | `GET /music/api/v1/search/track?q=<关键词>` | `data.list` 含 guid/title/artist(s)/album/coverId/duration(ms)/trackNo 等；时长毫秒换算为秒 |
| 曲库歌曲 | `GET /music/api/v1/track/list?page=&size=` | `data.list`/`data.total`；分页聚合至 entries 上限 |
| 专辑列表/详情/歌曲 | `GET /music/api/v1/album/list?page=&size=`；`GET /music/api/v1/album/detail?guid=<guid>`；`GET /music/api/v1/track/album-detail/list?albumGUID=<guid>&page=&size=` | 专辑目录与专辑内歌曲 |
| 歌单列表/歌曲 | `GET /music/api/v1/playlist/list?page=&size=` 及歌单详情/歌曲列表接口 | 歌单详情/歌曲列表上游端点由后端核实对接（见第 9 章），外部行为须支持进入歌单查看/添加歌曲 |
| 音频流 | `GET /music/api/v1/track/stream?guid=<track guid>` | 需鉴权头；支持 Range/206；服务端代理 Range/HEAD；不支持 URL 令牌直连，`direct=true` 时服务端自动回退代理（不向浏览器下发 302） |
| 封面 | `GET /music/api/v1/static/cover?coverId=<coverId>&size=<px>` | 需鉴权；返回图片字节；服务端代理，不暴露 coverId 鉴权参数 |

### 6.4 错误语义（fnos 相关）

统一错误 envelope：`{ "error": { "code": string, "message": string } }`。沿用既有错误码，不新增飞牛专用错误码；新增/明确的语义如下：

| 场景 | HTTP | error.code | 说明 |
|---|---|---|---|
| 连接保存校验失败（地址/凭据缺失/名称） | 400 | `invalid_storage` | 消息为可读中文，不含凭据 |
| 连接不存在/非本人 | 404 | `storage_not_found` | 沿用现有 |
| 凭据解密失败（连接接口） | 500 | `storage_credential_error` | 提示重新编辑连接 |
| 凭据解密失败（流/封面） | 502 | `cloud_storage_unavailable` | 沿用现有 |
| `entries` 非法 category | 400 | `invalid_category` | 「分类只能是 watch 或 listen」 |
| `entries`/`scan` 路径非法、类型不匹配、跨分类、空路径（fnos scan） | 400 | `invalid_path` | 「目录路径不正确」/说明原因 |
| `entries` 上游路径不存在 | 404 | `cloud_path_not_found` | 「云端路径不存在」 |
| `search` 非法 q / 非法 offset / 非法 category | 400 | `invalid_input` / `invalid_offset` / `invalid_category` | 沿用现有 |
| 上游鉴权失败（自动重登后仍失败） | 502 | `cloud_storage_auth` | 列表/搜索/扫描/流/封面统一；直连 302 解析阶段同样适用（不发 302） |
| 上游文件/条目不存在（流/封面） | 404 | `cloud_file_not_found` / `cover_not_found` / `image_not_found` | 沿用现有封面错误码语义 |
| 上游超时、非鉴权 HTTP 错误、响应无法解析 | 502 | `cloud_storage_upstream` | 日志脱敏；直连 302 解析阶段同样适用 |
| 房间文件连接已删除 | 410 | `cloud_storage_gone` | 沿用现有 |
| 流路径非法/配置非法 | 400 | `invalid_cloud_file` | 沿用现有 |
| 创建 fnos 条目路径非法/类型不匹配/歌词不支持 | 400 | `invalid_storage_path` / `invalid_media_type` | 沿用现有；歌词明确不支持 |
| 一起听目录满 | — | `directory_full`（已取消） | 一起听目录无数量上限，不再返回 409 `directory_full` |
| 非成员/未登录 | 403/401 | `not_member`/`unauthenticated` | 沿用现有；直连模式下同样不返回 302 |
| 飞牛音乐 `direct=true` 播放 | 200/206/… | — | 不视为错误：自动回退服务端代理流，不返回 302/不报错 |
| 飞牛影视 `direct=true` 成功 | 302 | — | 不是错误；仅连接所有者且房间成员返回含 `authorization` 查询参数的 Location；非所有者自动回退代理流 |

- 上游返回的原始错误体可能包含敏感信息，不得原样作为 API `message` 返回；映射为固定可读中文消息，日志中只记录脱敏后的错误类别/状态码（不记录 302 Location 查询串/令牌）。
- 连接测试的 `statusMessage` 按 4.3 节要求可读且区分影视/音乐/账号密码/网络/超时。
- 红果短剧不提供直连选项，`direct=false` 及既有代理/解密错误语义保持不变。

### 6.5 数据库迁移与 OpenAPI

- 新增数据库迁移（建议 `0026_cloud_storage_fnos.sql`，编号以实施时仓库最新迁移顺序为准）：
  - 仅扩展 `cloud_storages.kind` 的 CHECK 约束，允许值加入 `'fnos'`（重建约束：`CHECK (kind IN ('minio','webdav','openlist','emby','jellyfin','fnos'))`）；
  - 不新增/修改字段、索引或其他表；不修改/回填已有数据。
- OpenAPI（`packages/shared/openapi.yaml`）：
  - `CloudStorage.type` 与 `CloudStorageCreateRequest.type` 枚举加入 `fnos`；
  - `GET /api/v1/auth/me/storages/{storageId}/entries` 新增可选查询参数 `category`（`watch`/`listen`）；
  - `CloudStorageEntry.itemType` 描述补充 `musicPlaylist` 等 fnos 取值；
  - `RoomFile.storageType` 描述补充 `fnos`；
  - `RoomFile.direct` / `RoomItemCreateRequest.direct` 描述补充：fnos 支持按来源选择代理/直连（默认 false）；飞牛影视直连经 `/stream` 302 到上游，飞牛音乐直连自动回退代理；红果短剧恒为 false（无直连选项）；
  - 相关接口描述补充 fnos（不改变请求/响应字段结构与既有枚举值）。
- 重新生成 TypeScript/Go 类型并保证编译通过；前端 `api.storage.entries` 透传 `category`。

## 7. 凭据与安全要求

- **加密存储**：飞牛用户名/密码沿用现有云存储凭据加密机制（`BINDING_SECRET`/bindingbox，AES-GCM）保存在 `cloud_storages.credential`；数据库不保存明文密码。
- **凭据不回显**：任何接口（列表、创建、更新、测试、entries、search、scan、image、cover、lyric、错误响应）的响应正文/头/URL 与日志都不得包含密码、上游令牌、Cookie、`authx` 签名值或客户端 key；连接响应不含任何凭据字段。**唯一例外**是飞牛影视 `direct=true` 时 `/stream` 的 302 `Location` 查询参数 `authorization=<token>`（见下）。
- **日志脱敏**：服务端日志不得打印密码、请求体中的密码哈希、上游令牌/Cookie、`authx`、上游原始鉴权错误体、302 Location 的查询参数（含 `authorization`）；失败日志只记录连接 ID、类型、错误类别（鉴权/网络/超时/上游状态码等）；若访问日志/调试日志记录 URL，必须剥离查询字符串或对 `authorization` 脱敏。
- **默认同源代理**：除飞牛影视直连（5.7 节）外，浏览器只访问 ShareTheFun 同源接口；封面、飞牛音乐、飞牛影视代理模式、Emby/Jellyfin、红果短剧均不把上游媒体流、封面、直链、令牌、Cookie 交给浏览器；封面/流响应不重定向到上游。
- **飞牛影视直连风险接受与缓解**：用户明确选择飞牛影视 `direct=true` 时，飞牛影视会话令牌会出现在 302 `Location` 与浏览器媒体 URL 的 `authorization` 查询参数中，并随浏览器直连请求发送到飞牛上游（上游该 URL 不需要 `authx`/额外 Header，支持 Range/206）。这是已接受的风险，边界与缓解如下：
  - **触发条件**：仅在房间文件 `mediaType=vod`、`storage_kind=fnos`、`direct=true`，且请求者为房间成员并是该房间文件引用 fnos 连接的拥有者时返回 302；`direct=false`、非连接所有者的房间成员、未登录/非房间成员均不返回 302；其中非连接所有者的房间成员自动回退服务端代理（不报错、不发令牌）。
  - **不跨用户**：令牌仅用于该连接对应的上游直连 URL，不与其他连接或其他用户配置混用；不向任何管理/列表 API、房间文件字段、活动状态、房间快照、错误消息、响应体或其他 Location 暴露；其他用户不能通过任何接口获取该连接令牌；同房间非连接所有者播放直连条目时自动回退代理。
  - **不写入日志/响应体**：302 响应体为空并带 `Cache-Control: no-store`；直连 URL 不落库、不进入房间快照/活动状态；日志不记录 Location 查询串或令牌。
  - **令牌生命周期**：重定向前服务端取当前有效会话令牌（必要时按 4.4 节自动重登一次）；连接所有者通过已鉴权的房间流请求获取一次 302，后续 Range 由浏览器直接发往上游；若令牌在播放期间过期导致失败，用户重新播放（服务端重新取有效令牌）或切换代理模式即可恢复。
  - 飞牛音乐 `direct=true` 始终自动回退服务端代理，不产生含令牌的 URL；红果短剧始终服务端代理/本地解密，不提供直连选项。
- **租户隔离**：连接管理/浏览/搜索/测试只允许连接所有者；房间成员播放他人添加的 fnos 条目时，服务端通过房间文件快照的 `storageId` 解析凭据并按上述规则代理（非所有者不返回直连 302），不能借此访问其他连接或读取凭据。
- **红果短剧代理边界**：红果短剧保持现状全部经服务端代理或本地解密转码（`/api/v1/hongguo/media/<token>`、`/api/v1/proxy/media`），`direct=false` 且不新增直连选项/不向浏览器提供上游直连地址；本次不改变其安全约束。
- **测试数据隔离**：自动化测试只访问本地回环 Mock 服务；仓库/文档/测试代码不含真实测试地址、账号、密码、IP、令牌或 Cookie；文档示例地址使用 `<fnos-host>` 等占位符；手工真实环境验收结果需脱敏，不写入仓库。
- **上游地址模型**：与现有自托管云存储/媒体服务器一致，允许用户配置内网/局域网地址；不把 fnos 连接地址暴露给非所有者（房间文件仅返回 `storageId`/`storageName`/`storageType` 等非敏感字段）。

## 8. 可测试验收标准

> 编号供测试用例与验收报告引用。自动化测试必须使用本地 Mock 服务（第 10 章）覆盖；真实飞牛服务器仅用于手工或临时环境变量验收，不提交任何测试地址/账号/密码/令牌。

### 8.1 连接配置与测试（CFG）

- [ ] **CFG-01** 个人设置 → 云存储类型列表出现「飞牛 fnOS」；创建 `type=fnos` 连接填写服务地址/用户名/密码后返回 `CloudStorage`：`type="fnos"`、`bucket=""`、`rootPath=""`、`publicBaseUrl=""`，响应不含密码、token 等凭据字段。
- [ ] **CFG-02** 服务地址校验：非 http/https、缺少主机、包含 userinfo/query/fragment、超长返回 400 `invalid_storage` 与可读中文错误；保存时去除末尾 `/`；局域网地址（Mock 回环地址）可正常保存与测试。
- [ ] **CFG-03** 创建时缺少用户名或密码返回 400 `invalid_storage`；编辑时留空用户名/密码保留原已存储值可正常测试；修改密码后旧密码不再能登录（Mock 校验新密码哈希）；不同用户的 fnos 连接列表/编辑/测试/删除互不可见或越权 404。
- [ ] **CFG-04** 保存（创建/更新）自动测试并返回 `status`/`statusMessage`/`lastCheckedAt`；手动 `POST .../test` 重新测试并更新状态；两侧都成功时 `status="valid"` 且消息为「连接成功」。
- [ ] **CFG-05** 连接测试必须验证两侧：Mock 仅影视成功、音乐失败时 `status="invalid"` 且 `statusMessage` 包含「飞牛音乐」；仅音乐成功、影视失败时 `status="invalid"` 且包含「飞牛影视」；两侧都成功才 `valid`；一侧匿名可访问但它们确实需要登录鉴权时按登录结果判定。
- [ ] **CFG-06** 账号/密码错误时 `status="invalid"` 且消息体现账号密码不正确；服务地址不可达/连接被拒时消息体现无法连接；超时（Mock 延迟超过 15 秒或模拟超时）时消息体现超时；消息均不含上游原始错误体/令牌/Cookie。
- [ ] **CFG-07** 删除 fnos 连接后房间文件保留、引用计数正确；删除后访问该连接条目的 stream/cover/lyric 返回 410 `cloud_storage_gone`；连接列表不再包含该连接。

### 8.2 会话缓存与自动重登（SES）

- [ ] **SES-01** 同一连接的连续 `entries`/`search`/`scan`/`stream`/`cover` 请求复用内存缓存的影视/音乐令牌：Mock 统计到每侧只登录一次（首请求后不再登录），不随每次请求重复登录；缓存不写入数据库。
- [ ] **SES-02** 上游令牌过期（Mock 返回 401/403 或鉴权失效业务码）时，服务端自动重新登录一次并重试原请求成功；影视与音乐两侧分别覆盖；另一侧缓存会话不受影响。
- [ ] **SES-03** 自动重登后仍鉴权失败返回 502 `cloud_storage_auth`，不无限重试（Mock 收到最多 1 次重登/2 次业务请求）；列表/搜索/扫描/流/封面均适用。
- [ ] **SES-04** 修改连接地址或账号密码后，后续请求使用新凭据、不复用旧会话；更新前的旧令牌失效或不再被使用（Mock 断言使用新登录令牌）。
- [ ] **SES-05** 上游请求均带有 `authx` 头与登录后的鉴权头/Cookie（Mock 校验缺失时拒绝请求；影视与音乐请求各自携带对应令牌）；并发请求下无竞态/无数据竞争。

### 8.3 category 参数与兼容性（CAT）

- [ ] **CAT-01** `GET .../entries` 支持可选 `category=watch|listen`，响应结构仍为 `{path, breadcrumbs?, items}`；`category` 非法值返回 400 `invalid_category`。
- [ ] **CAT-02** fnos 省略 `category` 等价于 `watch`；`category=watch` 返回影视根（媒体库列表）；`category=listen` 返回音乐根（歌曲/专辑/歌单虚拟目录）；用 watch 路径请求 listen 或反之返回 400 `invalid_path`。
- [ ] **CAT-03** 其他存储类型（minio/webdav/openlist/emby/jellyfin）携带 `category=watch|listen` 时忽略该参数，浏览结果与不带参数一致；不带 category 的旧客户端调用仍兼容。
- [ ] **CAT-04** fnos 非根目录返回可读 `breadcrumbs`（每项 `{name,path}`、path 可再次请求 entries），根路径返回省略或空数组；`items` 受现有上限（2000）约束并按文件夹优先/名称忽略大小写排序。
- [ ] **CAT-05** 前端 `entries` 请求携带当前 category 且查询键包含；同一选择器实例切换一起看/一起听时重新加载对应根目录并清空旧分类的路径/选择/搜索/文件夹预览/错误状态。

### 8.4 飞牛影视（W）

- [ ] **W-01** watch 根列出全部影视媒体库目录：`isDir=true`、`itemType="library"`、名称可读、路径稳定；Movie/TV/Mix/Others 类型库均可浏览；空库可返回空目录不报错。
- [ ] **W-02** 库根列出电影（`mediaType="vod"`、`itemType="movie"`）、剧集目录（`isDir=true`、`itemType="series"`）、目录（`itemType="folder"`）与视频；进入剧集显示季目录（`itemType="season"`）；进入季显示单集（`itemType="episode"`、`mediaType="vod"`）；进入目录可逐级浏览；非视频/未知类型被忽略。
- [ ] **W-03** 影视条目标题与元数据：电影/视频名称=标题（≤80）；单集名称符合集数规则——默认季/单季为 `剧名 第N集`，季号 ≥2 为 `剧名 SxxEyy`；剧名过长截断但保留季/集标记；`duration` 为秒（未知 0）；有 poster 时 `hasThumbnail=true`；名称符合统一排序可识别规则（`第2集` 在 `第10集` 前）。
- [ ] **W-04** 影视路径错误映射：路径格式非法/类型不匹配/跨分类 400 `invalid_path`；上游路径不存在 404 `cloud_path_not_found`；凭据损坏 500 `storage_credential_error`；上游鉴权失败（重登后）502 `cloud_storage_auth`；上游超时/其他错误 502 `cloud_storage_upstream`。
- [ ] **W-05** watch 关键词搜索：`q` 空或 >80 字符 400 `invalid_input`；结果只包含可播放视频条目（电影/剧集单集/视频），无目录/不可播放条目；名称/元数据/封面/路径可用于添加与播放；分页 `limit`（默认50/最大50）、`offset`（0–199）、总上限 200、`hasMore`/`nextOffset` 正确；无结果 200 空数组；搜索错误映射正确。
- [ ] **W-06** watch 文件夹导入扫描：`scan?category=watch&path=<目录>&limit<=200` 递归收集可播放 `vod`，跳过目录/非视频；最多 200 条、最多 500 目录、60 秒超时；达到限制/仍有队列时 `truncated=true`；空路径/文件路径/跨分类/非法路径返回 400 `invalid_path`；结果与浏览条目一致。
- [ ] **W-07** watch 单条/批量添加：创建的房间文件 `source="storage"`、`storageType="fnos"`、`storageId/storageName/remotePath` 正确、`category="watch"`、`mediaType="vod"`、`url` 为同源流代理、`direct` 按请求/选择保存（缺省或未提供为 false；请求 `direct:true` 时保存 true，不再强制 false）；名称/时长沿用条目元数据（≤80）；文件夹导入按当前流程创建子文件夹并刷新文件树；可重复添加相同条目。
- [ ] **W-08** 影视代理流 GET/HEAD/Range（`direct=false`）：GET 无 Range 返回 200 完整流；Range `bytes=0-3` 返回 206 且仅 4 字节、`Content-Range`/`Content-Length`/`Accept-Ranges: bytes` 正确；越界 Range 返回 416 并带 `Content-Range`；HEAD 无响应体且带可用的 `Content-Type`/长度或范围/`Accept-Ranges` 头且不触发完整下载；上游 octet-stream 按扩展名补正确视频 Content-Type；带 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`；不返回 302/Location 上游直链、不暴露令牌（直连模式见 W-12）。
- [ ] **W-09** 影视流错误（代理与直连解析）：上游文件不存在 404 `cloud_file_not_found`；上游鉴权失败且重登后 502 `cloud_storage_auth`；连接删除 410 `cloud_storage_gone`；路径非法 400 `invalid_cloud_file`；非成员/未登录 403/401；超时/其他上游 502 `cloud_storage_upstream`；`direct=true` 时解析 `media_guid`/取令牌失败返回同样错误且不返回 302。
- [ ] **W-10** 影视封面：存储图片接口对媒体库/电影/剧集/季/单集/视频有海报条目返回 `image/*` 字节（支持查询 token），无封面 404 `image_not_found`；按 fnos 路径解析封面且不暴露上游鉴权；响应带缓存与 nosniff 头；非图片响应不当作封面返回。
- [ ] **W-11** 影视只读与自动连播：浏览/搜索/扫描/播放过程 Mock 未收到任何写接口请求；fnos 视频房间文件在同一目录自动连播中按既有统一排序选择下一项并播放（流 URL 同源、服务端按 direct 处理，无 HLS 回退）。
- [ ] **W-12** 飞牛影视直连（`direct=true`，连接所有者且房间成员）：`GET`/`HEAD /api/v1/rooms/{code}/files/{fileId}/stream` 返回 `302 Found`，`Location` 为飞牛上游直连绝对 URL `GET <endpoint>/v/api/v1/media/range/<media_guid>?authorization=<token>`（含当前有效影视令牌、URL 编码正确，不带 `authx`/自定义 Header）；302 响应体为空、带 `Cache-Control: no-store`；Mock 验证该上游 URL 不要求 `authx`/鉴权头并支持 Range/206（浏览器跟随跳转可取到字节）；非连接所有者的同房间成员请求自动回退服务端代理 200/206（无 Location、无令牌、不报错）；`direct=false` 无 Location；未登录/非成员 401/403 无 Location。

### 8.5 飞牛音乐（M）

- [ ] **M-01** listen 根返回三个虚拟目录「歌曲」「专辑」「歌单」（`isDir=true`、稳定路径、`itemType="folder"`），根下不直接混入歌曲条目。
- [ ] **M-02** 歌曲目录返回曲库歌曲音频条目：`mediaType="audio"`、`itemType="audio"`、`name=标题`（≤80，空回退）、`artist` 多艺人拼接、`album`、`duration` 秒（毫秒/1000）、`hasThumbnail` 与 coverId 一致、`displayPath` 含艺人/专辑、路径稳定；分页聚合且受 entries 上限 2000 约束。
- [ ] **M-03** 专辑目录列出专辑（`itemType="musicAlbum"`、封面/名称），进入专辑显示其歌曲（元数据同 M-02）；歌单目录列出歌单（`itemType="musicPlaylist"`），进入歌单显示其歌曲；空专辑/歌单为空目录不报错；面包屑可读且路径可用。
- [ ] **M-04** 音乐搜索：`q` 空/超长 400 `invalid_input`；返回音频条目（标题/艺人/专辑/时长/封面/路径），不返回视频/目录；分页上限 200、`hasMore`/`nextOffset` 正确；无结果 200 空数组；错误映射正确。
- [ ] **M-05** 音乐文件夹导入扫描：对歌曲/专辑/歌单及其目录递归只收集 `audio`，跳过目录/歌词/非音频；同一歌曲在单次结果中按 path 去重；最多 200 项/500 目录/60 秒，`truncated` 正确；空路径/文件路径/跨分类/非法路径 400 `invalid_path`。
- [ ] **M-06** 音乐单条/批量添加：房间文件 `source="storage"`、`storageType="fnos"`、`category="listen"`、`mediaType="audio"`、`direct` 按请求/选择保存（默认 false；请求 `direct:true` 时保存 true）、`url` 为同源流地址；`name` 为标题≤80；保留 `artist`/`album`（≤200）；`duration` 正确；`cover` 为 `/api/v1/rooms/{code}/files/{fileId}/cover`；一起听目录与播放队列无数量上限（已取消 500 项容量限制、截断与 `directory_full`）；相同歌曲可重复添加。
- [ ] **M-07** 音乐流（代理与 `direct=true` 自动回退）GET/HEAD/Range：无论 `direct` 为 false 还是 true 均经房间流代理向上游 `track/stream?guid=` 取流（不返回 302/Location）；GET 200、Range 206 正确字节与 `Content-Range`/`Accept-Ranges`、HEAD 无响应体且头齐全、416 透传；上游 octet-stream 按扩展名推断音频 Content-Type；带 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`；不暴露令牌/Cookie、不返回上游直链。
- [ ] **M-08** 音乐流错误与自动重登：上游 401 自动重登一次成功；再次失败 502 `cloud_storage_auth`；文件不存在 404 `cloud_file_not_found`；连接删除 410 `cloud_storage_gone`；非成员 401/403；超时/其他 502 `cloud_storage_upstream`；`direct=true` 回退代理时错误映射一致、不返回 302。
- [ ] **M-09** 音乐封面：存储图片接口对专辑/歌单/歌曲返回封面字节（无封面 404 `image_not_found`）；房间封面接口对 fnos 音频返回封面字节（无封面 404 `cover_not_found`）；响应头缓存/nosniff；不暴露上游 cover 鉴权参数；封面失败不影响条目列表/播放。
- [ ] **M-10** 歌词与不支持类型：`GET /api/v1/rooms/{code}/files/{fileId}/lyric` 对 fnos 返回 200 `{ "lyric": "" }` 且不请求上游歌词接口；fnos 浏览/搜索/扫描不返回 lyric 条目；为 fnos 添加 `mediaType="lyric"` 返回 400 `invalid_media_type`。
- [ ] **M-11** 音乐直连自动回退：房间文件 `direct=true` 的音乐条目，房间 `/stream` 不返回 302、不报错，返回服务端代理流（200/206/HEAD 正常，Range 可用）；响应头/URL 不含上游令牌/Cookie 或上游直连地址；Mock 验证未向浏览器返回 `authorization` 查询参数，并验证服务端实际以鉴权头向音乐上游取流。

### 8.6 凭据与安全（SEC）

- [ ] **SEC-01** 数据库中 fnos 凭据为密文（非明文密码），沿用 `BINDING_SECRET`/bindingbox；伪造/损坏密文时连接接口返回可读错误（如 `storage_credential_error`）而不泄露密文内容。
- [ ] **SEC-02** 除飞牛影视 `direct=true` 302 Location 的 `authorization` 查询参数外，所有 API 响应（含列表/创建/更新/测试/错误）与日志不出现密码、上游令牌、Cookie、`authx`、客户端 key；Mock 返回含敏感值的错误体时 API 不透传该值。
- [ ] **SEC-03** 代理模式与封面响应头/响应体不包含上游 `Authorization`、`Set-Cookie`、令牌或上游直链 URL，且不 302；唯一例外为飞牛影视 `direct=true` 且连接所有者的房间成员请求的 302 `Location`（仅含 `authorization` 查询参数，响应体为空、带 `Cache-Control: no-store`）；飞牛音乐、红果短剧、Emby/Jellyfin 与所有代理模式不出现该例外。
- [ ] **SEC-04** 用户 A 的连接不能被用户 B 列出/编辑/测试/删除或用于浏览；用户 B 若与 A 同房间，可播放 A 添加的 fnos 条目但不能获取连接凭据；用户 B 播放 A 的 `direct=true` 飞牛影视条目时自动回退服务端代理（无 302、无令牌）；Mock 观察到的上游请求均由服务端发出且带合法鉴权（直连模式由浏览器直连上游除外）。
- [ ] **SEC-05** 自动化测试仅访问本地回环 Mock，无真实 fnOS 网络请求；仓库/文档/测试代码不包含真实测试地址、账号、密码、IP、令牌或 Cookie（文档仅使用占位地址）。
- [ ] **SEC-06** 飞牛影视直连令牌风险接受边界：仅连接所有者且房间成员、`storage_kind=fnos`、`mediaType=vod`、`direct=true` 时返回 302 `Location`（`authorization=<token>`）；非所有者同房间成员自动回退代理（无 Location）、未登录/非成员 401/403 无 Location；令牌不出现在日志（含访问日志查询串）、302 响应体、其他 API 响应、错误消息、房间文件字段、活动状态/房间快照；不与其他连接/用户配置混用；直连 URL 不落库；302 带 `Cache-Control: no-store`。
- [ ] **SEC-07** 红果短剧保持全部服务端代理/本地解密播放，不提供直连选项：房间文件/活动源 `direct=false`，`source.set` 中 `direct=true` 仍按既有错误拒绝；浏览器不接触红果上游直连地址/令牌；既有红果端到端与安全行为不回归。

### 8.7 前端最小改动（UI）

- [ ] **UI-01** 设置页：类型选择包含「飞牛 fnOS」；选择后仅展示名称/服务地址/用户名/密码（不展示 Token、Bucket、根目录、公开访问 URL）；地址占位提示说明 fnOS 基础地址；创建缺少必填项有表单错误；编辑留空密码显示保留语义；保存成功/失败（含无效状态消息）按现有 Toast 与列表状态展示；i18n 文案中文完整。
- [ ] **UI-02** 选择器识别 fnos：显示「代理 / 直连」播放方式选择（复用现有文件存储样式、默认代理），不显示「未配置公开访问 URL 时直连回退」提示；显示提示说明飞牛影视直连 302/令牌边界、飞牛音乐直连自动回退代理、封面始终代理；Emby/Jellyfin 仍隐藏该切换；entries 请求带 category；目录/搜索结果显示正确类型标签（媒体库/电影/剧集/季/单集/视频/音频/专辑/歌单）；封面走存储图片接口；导入文件夹与多选添加可用；提交条目 `direct` 取当前选择（默认 false）；已选计数/加载/错误/重试交互保持现有行为（云存储选择器自身 200 项选择/扫描上限与截断保持现状；一起听目录容量提示与 500 项截断已取消）。
- [ ] **UI-03** 添加弹窗没有新增「飞牛」标签页，标签顺序/结构、现有 DOM、`data-stf-*` 测试钩子与可访问性标签不变；飞牛内容仅通过「云存储」标签页按分类出现；红果短剧不新增直连选项。
- [ ] **UI-04** 一起看/一起听播放 fnos 条目正常：视频/音频通过房间流 URL 播放且可拖动进度（Range），影视直连 302 由浏览器自动跟随，音乐直连透明回退代理；一起听显示歌曲名/歌手/专辑/封面；无歌词时使用现有空歌词/演示回退且不报错；文件管理名称与排序符合命名规则（如 `第2集` 在 `第10集` 前）。
- [ ] **UI-05** 飞牛代理/直连选择交互：从代理切换直连或反向切换后，后续单条/批量/文件夹导入提交的 `direct` 与当前选择一致，已选状态/计数不丢失；飞牛音乐选择直连时仍显示自动回退代理说明且播放不报错；Emby/Jellyfin、其他文件存储与红果短剧原有播放模式/直连行为不变。

### 8.8 回归与兼容（RG）

- [ ] **RG-01** 数据库迁移仅将 `cloud_storages.kind` CHECK 扩展加入 `fnos`，不破坏已有连接数据与表结构；迁移在新库与已有数据升级场景均通过。
- [ ] **RG-02** OpenAPI 与生成类型同步（`CloudStorage.type`/`CloudStorageCreateRequest.type` 含 `fnos`，entries 含 `category`，`itemType` 描述含 `musicPlaylist`，`RoomFile.storageType` 描述含 `fnos`）；`npm run gen` 后 TS/Go 类型一致、前端类型检查与后端编译通过。
- [ ] **RG-03** 既有存储类型 minio/webdav/openlist/emby/jellyfin 的配置、条目浏览、搜索、扫描、添加、播放、封面、歌词、直连行为均不回归；entries 不带 category 与旧客户端兼容；Emby/Jellyfin 仍返回其原有面包屑与条目。
- [ ] **RG-04** 既有端到端测试 `tests/e2e/smoke.spec.ts`、`v003.spec.ts`、`emby.spec.ts`、`hongguo.spec.ts` 全部通过；前端单测/类型检查、后端单元/接口测试通过；未新增需要外部网络的服务依赖。
- [ ] **RG-05** 范围控制：未新增飞牛专用 REST 接口、未新增添加标签页、未实现歌词上游拉取/写回/转码；飞牛仅影视支持直连 302（音乐自动回退代理）；红果短剧保持全部服务端代理/解密、无直连选项；未改动 add-flow-and-sorting 规格范围的其他来源行为与活动协议。
- [ ] **RG-06** 红果短剧既有播放链路不回归：所有红果条目 `direct=false`，经服务端 `/api/v1/hongguo/media/<token>` 或 `/api/v1/proxy/media` 代理/本地解密，不新增直连选项或浏览器直连红果上游地址；既有 `hongguo` e2e 通过；`source.set` 对红果 `direct=true` 仍按既有错误拒绝。

### 8.9 Mock 与测试环境（MK）

- [ ] **MK-01** 自动化测试存在可复用的本地 Mock 飞牛服务（后端单测内嵌或测试进程启动），覆盖影视与音乐上游的登录、媒体库/条目/季/集/搜索、音乐曲库/专辑/歌单/搜索、封面、播放信息与媒体 Range（代理鉴权头与直连 `?authorization=<token>` 两种访问）、错误注入与令牌过期。
- [ ] **MK-02** Mock 校验上游请求：普通上游请求缺少 `authx` 头或登录后缺少鉴权头/Cookie 时返回鉴权失败；飞牛影视直连 URL 仅凭 `authorization=<token>` 查询参数可访问（不要求 `authx`/额外 Header）且支持 Range/206，令牌缺失/错误返回 401/403；可计数每侧登录次数用于验证缓存/重登/不重复登录。
- [ ] **MK-03** Mock 可独立开关影视/音乐或注入 401/403/404/416/500/延迟，用于覆盖连接测试双侧判定、错误映射、自动重登与超时；影视媒体接口返回 octet-stream 以验证代理 Content-Type 补全；Mock 音乐流只接受鉴权头（不支持 URL 令牌直连）以验证 `direct=true` 自动回退代理。
- [ ] **MK-04** Mock 记录所有请求路径，测试断言不存在写操作接口调用、不存在真实外网访问；测试断言直连 302 Location 的令牌仅出现在允许场景（所有者+影视+direct=true），音乐/非所有者无跳转且无令牌，日志/响应体/其他 API 无令牌；测试凭证均为合成测试值且不写入文档；真实服务器手工验收仅在环境临时配置中完成并脱敏记录。

## 9. 任务拆分与交接

> 前置契约：本规格与已更新的 `docs/FEATURES.md`、`docs/PROTOCOL.md`、`docs/DESIGN.md`、`docs/ROADMAP.md`。角色可修改范围遵循 `CLAUDE.md`。**实施顺序：本规格全部任务验收通过后，再启动 `docs/specs/add-flow-and-sorting.md` 的前端重构任务。**

### 9.1 前端开发（frontend-dev）

| 任务 | 内容 | 依赖 | 交接产物 |
|---|---|---|---|
| FE-1 OpenAPI 契约与设置页 | 更新 `packages/shared/openapi.yaml`：存储类型枚举加 `fnos`、entries 新增可选 `category`（watch/listen）、`itemType` 描述补 `musicPlaylist`、`RoomFile.storageType` 描述补 fnos、`RoomFile.direct`/`RoomItemCreateRequest.direct` 描述补充 fnos 代理/直连语义与红果恒为 false、相关描述；运行 `npm run gen:ts` 更新 TS 类型。`StorageSettingsPanel` 增加飞牛 fnOS 类型卡片与表单（仅名称/服务地址/用户名/密码，隐藏并清空无关字段，创建必填与编辑留空保留提示），补 i18n 文案；启动/保存/测试/删除沿用现有逻辑 | 本规格第 4、5.8、6.2、6.5 节 | OpenAPI diff 与生成 TS 类型（供后端重新生成 Go 类型）、改动文件清单、i18n key 清单、设置页自测记录 |
| FE-2 云存储选择器与 API 封装接入 | `api.storage.entries` 支持并发送 `category`；`CloudStoragePicker` 对 fnos 按来源显示「代理/直连」选择（默认代理）与提示（影视直连 302/令牌边界、音乐直连回退代理、封面始终代理；不显示直连不可用提示），Emby/Jellyfin 保持隐藏切换；entries 查询键含 category，分类变化重置状态；补充 `musicPlaylist` 等类型标签；fnos 结构化条目元数据透传并保存所选 `direct`（Emby/Jellyfin 仍固定 false）；保持现有搜索/导入文件夹/多选/云存储选择器自身 200 项上限/错误交互与 DOM 钩子不变（一起听目录容量提示已取消） | FE-1；本规格第 5.8、6.2 节；可先用契约/Mock 数据自测，联调依赖 BE-4/BE-5 | 改动文件清单、交互自测记录（含一起看/一起听分类切换、代理/直连切换与添加 payload）、保留的测试钩子说明 |
| FE-3 前端类型检查与回归自测 | 运行前端类型检查、单测与既有 e2e（如可运行）；确认添加弹窗无新增标签页、既有存储类型 UI 不变；输出回归结果与缺陷记录 | FE-2 | 自测/回归记录、缺陷修复说明 |

### 9.2 后端开发（backend-dev）

| 任务 | 内容 | 依赖 | 交接产物 |
|---|---|---|---|
| BE-1 迁移、类型与配置校验 | 运行 `npm run gen:go` 同步 OpenAPI 生成类型（`CloudStorageType` 含 `fnos` 等）；新增迁移（如 `0026_cloud_storage_fnos.sql`）仅扩展 `cloud_storages.kind` CHECK 加入 `fnos`；`storage.ValidKind`/`KindFnos` 等；`validateCloudStorageRequest` 支持 fnos（endpoint/username/password 校验、无关字段清空、凭据加密保存）；连接列表/创建/更新/删除/测试接口接入；确保响应无凭据 | FE-1（OpenAPI 更新）；本规格第 4.1、4.2、6.5 节 | 迁移文件、改动文件清单、go generate/编译结果、配置接口自测记录 |
| BE-2 飞牛上游客户端与会话 | 实现 fnos 上游 HTTP 客户端：`authx` 签名头、影视登录（`/v/api/v2/user/loginByPassword`）与音乐登录（`/music/api/v1/user/password-login`，密码 SHA-256 hex 与 deviceId）、业务 code/HTTP 状态解析与错误分类；内存会话缓存（影视/音乐分侧、按连接指纹隔离、并发安全）与失效自动重登一次；连接测试同时验证两侧并能区分失败侧（4.3 节消息语义）；日志脱敏 | BE-1；本规格第 4.3、4.4、6.3 节 | 上游客户端与会话实现说明、Mock 单测结果（登录次数/重登/错误分类/双侧测试/脱敏）、改动文件清单 |
| BE-3 飞牛影视适配 | 实现 fnos watch：媒体库列表、库根/目录 `item/list`（`ancestor_guid`+`tags`+分页；目录 `parent_guid`）、`season/list`/`episode/list`/`item/:guid`、搜索 `search/list`（可播放结果、分页/上限）、虚拟路径 `vlib`/`vdir`/`vplay`、面包屑、条目映射与集数命名规则（`剧名 第N集`/`SxxEyy`、80 字符截断保留标记）、列表/搜索/扫描过滤与上限/truncated、影视封面解析（`sys/img<poster>?w=400`） | BE-2；本规格第 5.2、5.3、5.4、5.6、5.7、6.3 节 | 改动文件清单、watch 相关 Mock 单测结果（浏览/搜索/扫描/命名/封面）、范围外问题报告 |
| BE-4 飞牛音乐适配 | 实现 fnos listen：根虚拟目录、`track/list`、`album/list`、`album/detail`、`track/album-detail/list`、`playlist/list` 与歌单详情/歌曲列表端点核实实现、`search/track`；路径 `mroot`/`malbum`/`mplaylist`/`mtrack`；元数据映射（ms→秒、artist 拼接、album、coverId/hasThumbnail）、扫描去重/上限/truncated、音乐封面解析（`static/cover?coverId&size`） | BE-2；本规格第 5.2、5.5、5.6、5.7、6.3 节 | 改动文件清单、music 相关 Mock 单测结果（浏览/专辑/歌单/搜索/扫描/封面）、歌单上游端点调研记录 |
| BE-5 entries category、条目创建与播放（代理/直连） | `entries` 可选 category 参数（校验/默认/其他存储类型忽略/兼容）；房间条目创建支持 fnos（路径解析与媒体类型匹配、`storage_kind=fnos`、保存请求 `direct`（默认 false，不再强制 false）、音乐封面代理、元数据保留、歌词拒绝）；房间流 GET/HEAD：代理模式影视（play/info→media/range）与音乐（track/stream）Range/HEAD/416、octet-stream Content-Type 补全、错误映射、自动重登；飞牛影视 `direct=true` 且连接所有者房间成员返回 302 Location（上游 `media/range/<media_guid>?authorization=<token>`，无 authx/Header，空响应体+no-store，日志不记录查询串）；非所有者影视直连与所有音乐 `direct=true` 自动回退代理；房间封面与存储图片接口支持 fnos；歌词接口 fnos 返回空；不修改活动协议 storageType；红果短剧保持既有代理/解密不变 | BE-3、BE-4；本规格第 5.6、5.7、6.1、6.2、6.4、7 节 | 改动文件清单、接口/集成测试结果（entries 兼容、创建 direct 保存、代理 Range/HEAD、302 直连/所有者边界/回退、音乐回退、封面、错误映射、歌词空）、日志脱敏核对、确认未改活动协议与既有存储/红果行为 |
| BE-6 后端整体回归与联调支持 | 运行后端全部单测/接口测试；用本地 Mock 验证全部验收项（含直连 302/回退/红果代理回归）；配合前端联调（OpenAPI 生成类型、entries category、fnos 数据）；输出接口契约核对记录与范围外问题 | BE-1~BE-5 | 测试命令与结果、联调记录、范围外问题报告 |

### 9.3 测试（tester）

| 任务 | 内容 | 依赖 | 交接产物 |
|---|---|---|---|
| QA-1 测试设计 | 按第 8 章编号（CFG/SES/CAT/W/M/SEC/UI/RG/MK）设计用例，重点：双侧连接测试与消息、会话缓存/重登、entries category 兼容、影视浏览/搜索/扫描/命名、音乐浏览/专辑/歌单/搜索/扫描、添加与 direct 保存、代理 Range/HEAD/Content-Type、影视直连 302/令牌边界/非所有者回退、音乐直连回退、红果代理回归、封面、歌词空、凭据安全与隔离、UI 最小改动与回归矩阵 | 本规格 | 测试用例清单（映射验收编号）、Mock 数据/场景设计 |
| QA-2 Mock 与自动化测试 | 实现/维护本地 Mock 飞牛服务（后端单测内 httptest 与端到端 Mock 服务遵守同一上游契约：authx 校验、双侧登录、令牌过期、媒体库/条目/季/集/搜索、曲库/专辑/歌单/搜索、封面、play-info/media-range（代理鉴权头与直连 `?authorization=<token>` 两种访问、range/head/416）、octet-stream、音乐流仅接受鉴权头、错误注入、请求计数/写接口断言/令牌日志断言）；编写后端存储/接口测试与 Playwright 端到端测试（设置页配置与测试、连接失败双侧提示、一起看浏览/搜索/导入/添加/代理 Range/HEAD、代理/直连选择、影视直连 302 与所有者/非所有者边界、一起听浏览/专辑/歌单/搜索/添加/直连回退/封面/歌词空、隔离与安全、红果代理回归、其他存储类型与既有 e2e 回归）；不写真实地址/凭据 | QA-1；可与开发并行编写，执行依赖 BE-1~BE-6、FE-1~FE-3 | Mock 服务代码/说明、测试代码、可重复执行命令与报告 |
| QA-3 验收与回归 | 执行第 8 章全部验收项与回归矩阵；核对凭据/日志/响应脱敏与直连令牌边界；核对既有 e2e（含 hongguo 红果始终代理）通过；输出逐条验收结论（对应编号）、缺陷清单（归属角色、复现步骤、期望/实际）与最终验收结论；注明真实环境手工验收（如有）已脱敏且未入库 | QA-2；开发自测完成 | 验收报告、缺陷清单、回归结论 |

### 9.4 依赖顺序与交接要求

1. **契约先行**：本规格 + 更新后的 `docs/FEATURES.md` / `docs/PROTOCOL.md` / `docs/DESIGN.md` / `docs/ROADMAP.md` 为唯一契约；仅新增 `fnos` 存储类型、`entries.category` 可选参数与 `musicPlaylist` 等描述，不新增飞牛专用接口。
2. **前后端依赖**：FE-1 先完成 OpenAPI 与 TS 类型更新，BE-1 基于更新后的 OpenAPI 重新生成 Go 类型并做迁移/配置；FE-2 依赖 FE-1，可与 BE-2~BE-5 并行开发，最终联调在 BE-3/BE-4/BE-5 完成后进行（可用本地 Mock API 先行自测）。
3. **后端内部顺序**：BE-1 → BE-2 → BE-3 / BE-4（可并行）→ BE-5 → BE-6。
4. **测试依赖**：QA-1 可在开发期间完成；QA-2 用例可先行编写，待对应实现合入后执行；QA-3 必须在 BE-1~BE-6 与 FE-1~FE-3 完成且开发自测通过后进行。
5. **交接产物最低要求**：
   - 前端：OpenAPI/TS 类型更新、改动文件清单、i18n 文案清单、DOM/测试钩子保持说明、设置页与选择器自测记录（分类切换、代理/直连切换与添加 payload、提示文案）。
   - 后端：迁移文件与升级说明、改动文件清单、`entries.category` 契约实现说明、上游会话/重登/错误映射说明、直连 302/音乐回退/所有者边界与日志脱敏说明、Mock 单测与接口测试结果、确认未改活动协议与既有存储/红果行为、歌单上游端点核实记录、范围外问题报告。
   - 测试：Mock 服务和测试代码、逐条对应第 8 章的验收结论、缺陷清单（归属角色、复现步骤、期望/实际）、既有 e2e 回归结果（含红果代理）、真实环境验收（如有）脱敏说明。
6. 发现范围外问题只报告给主会话协调，不越权修改其他角色文件；不得在仓库/文档/测试中写入真实测试地址、账号、密码、IP、令牌或 Cookie。

## 10. Mock 测试要求

自动化测试必须满足以下要求（对应 MK 验收项）：

1. **本地与隔离**：Mock 服务仅监听 `127.0.0.1` 随机端口或 Go 测试 `httptest.Server`；测试不发起任何外网/真实 fnOS 请求；不依赖真实服务器、真实账号或第三方服务。测试可使用合成的本地凭证（如测试用的用户名/密码字符串），但不得写入文档，也不得与任何真实环境对应。
2. **协议覆盖**：Mock 至少实现/模拟：
   - 影视登录 `POST /v/api/v2/user/loginByPassword`（校验 SHA-256 密码与 `app_name`，返回 token）与音乐登录 `POST /music/api/v1/user/password-login`（校验 SHA-256 密码与 deviceId，返回 userToken）；
   - 校验影视/音乐请求携带 `authx` 头（至少格式与存在性；可按后端实现校验签名），未登录/令牌错误返回 401/403 或业务鉴权错误码；支持指定令牌过期以测试自动重登；
   - 影视 `mediadb/list`（可含 `mediadb/sum`）、`item/list`（库根 `ancestor_guid`+`tags.type` 与目录 `parent_guid`、分页）、`season/list/<guid>`、`episode/list/<guid>`、`item/<guid>`、`search/list?q=`、封面 `sys/img<poster>?w=400`、`play/info {item_guid}` 返回 `media_guid`、`media/range/<media_guid>` 支持 GET/HEAD/Range/206/416 并返回 `application/octet-stream`；其中媒体 Range 需同时接受普通鉴权请求与直连 `?authorization=<token>` 查询参数（后者不要求 `authx`/Header），令牌错误返回 401/403；
   - 音乐 `track/list`（分页）、`album/list`、`album/detail`、`track/album-detail/list`、`playlist/list`、歌单详情/歌曲列表（与后端实际对接端点一致）、`search/track?q=`、封面 `static/cover?coverId=&size=`、`track/stream?guid=` 支持 GET/HEAD/Range/206/416；音乐流仅接受鉴权头/Cookie（不接受 URL 令牌直连），以验证服务端在 `direct=true` 时回退代理；
   - 可配置的数据夹具：电影、剧集（至少两季、包含第 1/2/10 集用于排序与命名断言）、独立视频、目录结构；歌曲（多艺人、毫秒时长、有/无封面）、专辑、歌单（含与专辑重叠歌曲用于去重）、空专辑/歌单、超过分页大小的列表；可选无封面条目；
   - 可独立控制影视/音乐可用性与错误注入（401/403/404/416/500/延迟/超时），并记录请求路径与方法。
3. **断言要求**：Mock 或测试需断言：
   - 每侧会话缓存复用（登录次数符合预期）与 401 后仅重登一次；
   - 连接测试双侧失败判定与消息；
   - 不存在任何写接口请求（进度/收藏/删除等）；
   - 上游请求都含 `authx` 与对应鉴权头（直连 URL 的浏览器请求仅含 `authorization` 查询参数），浏览器侧响应仅允许飞牛影视直连 302 Location 携带 `authorization` 查询参数，其余不含令牌/Cookie/凭据；
   - 直连 302 仅在连接所有者+影视+`direct=true` 出现；非所有者影视请求、所有音乐请求、`direct=false` 请求均无 302/Location/令牌（音乐回退代理）；
   - Range/HEAD/416 与 Content-Type 补全行为；日志/响应体/其他 API/活动状态不含直连令牌。
4. **真实服务器手工验收**：如需对真实 fnOS 服务器做手工/临时环境验收，只能通过本地临时配置或环境变量（不写入仓库、文档、测试代码），验收报告记录结果时对地址、账号、密码、令牌、Cookie 全部脱敏；真实服务器验收不替代 Mock 自动化测试。

## 11. 兼容、升级与后续文档

- **数据库迁移**：新增迁移仅扩展 `cloud_storages.kind` CHECK 加入 `fnos`，旧数据与新库均可升级；升级后原有存储类型连接不受影响；发布时在升级说明中注明已自动执行迁移。
- **API 兼容性**：除 `type` 枚举新增 `fnos`（旧客户端不认识该值但不会读取到未创建的数据）与 `entries` 新增可选 `category`（其他存储类型忽略、省略兼容）外，无破坏性接口变更；`RoomItemCreateRequest.direct`、`RoomFile.direct` 字段语义扩展为支持 fnos 代理/直连（默认 false），不新增字段；房间文件、活动协议、WebSocket 协议无结构变化；fnos 条目 `storageType` 快照为 `fnos`，但活动源不传递该字段（沿用既有 emby/jellyfin 逻辑；一起看活动源 `direct` 沿用房间文件 `direct` 既有字段）。
- **用户可见行为**：同一飞牛连接按一起看/一起听显示影视/音乐内容；云存储选择器按来源提供飞牛「代理 / 直连」选择（默认代理，房间文件保存 `direct`）：代理模式与封面始终经服务端代理（Range/HEAD），飞牛影视直连由服务端 302 到上游直连地址（令牌仅出现在该 Location/浏览器媒体 URL，仅连接所有者的房间成员生效，其他成员自动回退代理），飞牛音乐直连自动回退服务端代理；红果短剧保持全部服务端代理/解密、无直连选项；音乐封面经房间封面代理；首版无飞牛歌词（歌词接口返回空）；影视集命名兼容统一排序；连接测试需两侧可用。
- **安全升级注意事项**：飞牛影视直连会把会话令牌放入浏览器可访问的 302 Location/媒体 URL（已接受风险，详见第 7 章）；升级说明/用户文档应提示用户仅在信任环境按需选择直连，代理模式不暴露令牌。
- **文档同步**：已同步更新 `docs/FEATURES.md`（云存储/飞牛接入、直连/回退范围与红果代理边界）、`docs/PROTOCOL.md`（entries category 扩展、fnos 房间文件/代理/直连 302/音乐回退/封面/歌词与红果代理）、`docs/DESIGN.md`（连接、媒体与文件、安全边界）、`docs/ROADMAP.md`（下一迭代规划与实施顺序）及 `docs/specs/add-flow-and-sorting.md`（红果/飞牛 direct 对齐说明）；版本发布时再按 `docs/releases/TEMPLATE.md` 编写面向用户的发布说明。
- **后续演进**：飞牛歌词（可选）、播放进度/收藏同步（若未来支持写操作）、转码（若有需求）、更多音乐元数据/歌单管理；`add-flow-and-sorting` 规格将统一添加流程与排序，本规格的 fnos 条目命名与路径需继续兼容其统一规则。

## 12. 待确认问题

无阻断性产品待确认问题；已确认的接入形态、首版范围、凭据与测试策略、实施顺序均按本规格执行。

以下为后端实现阶段需结合真实环境/Mock 进一步核实的技术细节（不改变对外契约与验收行为）：

1. 歌单详情与歌单内歌曲列表的上游端点路径与分页字段（专辑侧已确认 `album/detail` 与 `track/album-detail/list`；歌单侧需按实际 fnOS 接口核实并对接，确保「进入歌单查看/添加歌曲」）；
2. 影视搜索 `GET /v/api/v1/search/list?q=` 的实际返回结构（是否包含剧集容器、分页字段）；需按「电影/剧集单集/视频可被搜到且结果为可播放条目」的对外要求适配；
3. 影视 `item/list` 的 `tags` 与分页返回结构细节、`poster` 路径与 `sys/img` 的拼接规则、音频/视频时长字段单位（统一换算为秒），以及封面响应内容类型；
4. 上游 `authx` 签名的精确算法与客户端固定 key/API key（由后端实现与 Mock 单元测试验证，不在文档/日志/响应暴露）；
5. 飞牛影视直连 URL 以实测 `GET /v/api/v1/media/range/<media_guid>?authorization=<token>`（不带 `authx`/额外 Header，支持 Range/206）为准，服务端需保证令牌 URL 编码、过期重登与 302 生成错误映射；Mock 必须按该约定提供可验证场景。
