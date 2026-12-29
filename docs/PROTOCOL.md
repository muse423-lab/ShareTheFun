# ShareTheFun 实时协议（WebSocket）

入口：`GET /api/v1/ws?room=<房间码>&afterSeq=<可选>&token=<JWT>`（JWT 认证；浏览器 WebSocket 无法设置请求头时也可用 `Authorization: Bearer <token>`，必须是房间成员）。

- 消息统一为 UTF-8 JSON 文本帧，信封格式：

```json
{
  "v": 1,
  "type": "chat.send",
  "seq": 12,
  "ackId": "uuid-可选",
  "roomId": "uuid-可选",
  "ts": 1765000000000,
  "payload": {}
}
```

- `seq`：仅服务端事件携带，房间内单调递增，从 1 开始。
- `ackId`：客户端意图可选携带；服务端用同 `ackId` 的 `ack` 帧应答。
- `ts`：Unix 毫秒时间戳。

## 连接与重连

1. **首次连接**（不带 `afterSeq`）：服务端在加入在线集合后直接下发 `room.snapshot`（含成员、在线列表、当前 `seq`、服务器时间）。
2. **重连**（带 `afterSeq=<上次收到的 seq>`）：
   - 若缺口仍在房间事件环形缓冲（最近 200 条）内：下发 `resume.events`（`seq > afterSeq` 的全部事件）。
   - 否则：回退为下发完整 `room.snapshot`。
3. 客户端对事件必须按 `seq` 去重：`seq <= 本地已应用 seq` 的事件直接忽略（重连瞬间快照与实时事件可能重叠）。
4. 所有事件（聊天、在线状态、成员变化、房间设置、后续活动事件）共用同一 `seq` 序列；未知事件类型也要推进 `seq`。
5. 服务端每 30 秒发送 WebSocket Ping；发送缓冲满（慢消费者）或超时会断开连接，客户端用指数退避（0.5s → 8s，最多 8 次）重连并带 `afterSeq` 补发。

## 客户端 → 服务端（意图）

| type | payload | 说明 |
|---|---|---|
| `chat.send` | `{ clientId, kind, text?, file? }` | 发送消息。`kind = "text"` 时 `text` 为 1–2000 字符；`kind ∈ image/file/voice` 时 `file = { id, name, size, mime, sha256, durationMs? }` 为附件元数据（文件字节只走 P2P，服务端只落库元数据）。落库后广播 `chat.new` 并回 `ack` |
| `chat.react` | `{ messageId, emoji }` | 切换当前用户对消息的 emoji 回应（已有则移除、无则添加）。广播 `chat.reaction` 并回 `ack` |
| `chat.recall` | `{ messageId }` | 撤回自己 2 分钟内的消息（服务端校验发送者与时间窗口）。广播 `chat.recalled` 并回 `ack` |
| `clock.ping` | `{ t0 }` | 时钟同步探测，`t0` 为客户端发送时刻（Unix ms） |
| `resume` | `{ afterSeq }` | 主动请求补发事件；缺口过大时返回 `error{code:"resume_unavailable"}` |
| `activity.action` | `{ channel: "stage" \| "audio", action, data, clientId? }` | 活动控制/交互意图。服务端校验成员与控制者权限，应用状态机后广播 `activity.state`，并回 `ack` |
| `activity.action`（`action: "media.ready"`） | `{ channel: "stage" \| "audio" }` | 任意成员：本端媒体已可播放，用于起播门控（见下文） |
| `rtc.signal` | `{ toUserId, signal }` | WebRTC 信令（offer / answer / candidate / bye），服务端点对点转发给目标用户的全部连接，不进入 `seq` 事件日志 |

## 服务端 → 客户端（事件与应答）

| type | 带 seq | payload | 说明 |
|---|---|---|---|
| `room.snapshot` | 否（payload 内 `seq`） | `{ seq, roomId, serverTime, onlineUserIds, room, members, stage, audio }` | 全量快照（`stage`/`audio` 为活动通道状态） |
| `resume.events` | 否（payload 内 `seq`） | `{ events: [{seq,type,roomId,ts,payload}], seq }` | 增量补发 |
| `chat.new` | 是 | `{ message }` | 新消息（含发送者本人；`message.reactions` 初始为 `[]`） |
| `chat.reaction` | 是 | `{ messageId, reactions: [{ emoji, userIds }] }` | 该消息最新的完整回应集合 |
| `chat.recalled` | 是 | `{ messageId }` | 消息已撤回（客户端从列表移除） |
| `activity.state` | 是 | `{ channel, kind, state, updatedBy, updatedAt }` | 某个活动通道的完整新状态 |
| `activity.private` | 否 | `{ channel, kind, data }` | 点对点下发的活动私有数据（如画手专属的候选词/谜底），无 `seq`，连接快照/续传后服务端会自动重发 |
| `rtc.signal` | 否 | `{ fromUserId, signal }` | 点对点转发的 WebRTC 信令（仅目标用户的连接会收到） |
| `presence.joined` | 是 | `{ userId }` | 用户首个连接上线 |
| `presence.left` | 是 | `{ userId }` | 用户最后一个连接断开 |
| `room.member.joined` | 是 | `{ member }` | 成员通过 REST 加入房间 |
| `room.member.left` | 是 | `{ userId }` | 成员离开 |
| `room.member.updated` | 是 | `{ userId, role }` | 成员角色变化（管理员任免、房主转让） |
| `room.kicked` | 否 | `{ roomId }` | 当前用户被移出房间，仅通知目标用户的连接 |
| `notification.new` | 否 | `{ notification }` | 站内新通知，投递给目标用户当前在所有房间的全部连接；客户端也可通过 REST 轮询兜底 |
| `room.updated` | 是 | `{ room }` | 房间设置/房主变更（不含个人 `myRole`） |
| `room.deleted` | 是 | `{ roomId }` | 房间被删除/解散 |
| `ack` | 否 | `{ ok, clientId?, code?, message? }` | 对应 `ackId` 的意图结果 |
| `clock.pong` | 否 | `{ t0, t1, t2, serverTime }` | `t1` 服务端收到时刻，`t2` 服务端发出时刻 |
| `error` | 否 | `{ code, message }` | 协议级错误（如 `unknown_type`、`invalid_json`） |

## 活动协议（W3）

协议层保留两条活动通道：**stage**（主舞台，同一时间一个活动）与 **audio**（早期常驻后台音频通道）。**2026-12-17 前端改版后，所有内置活动（`watch` / `listen` / `screen` / `draw` / `gomoku`）均运行在 `stage` 上：`listen` 作为独立舞台活动运行，切换到其他舞台活动或结束活动时旧状态被丢弃——音乐立即停止、队列清空；`audio` 通道保留在快照与事件协议中仅作兼容，前端不再渲染后台音乐。** 活动实现 `Activity` 接口（`Kind / NewState / ControlActions / Apply`），内置插件在 `apps/server/internal/activity` 编译期注册，前端插件在 `apps/web/src/activities` 注册，共享同一状态结构。

通道信封：`{ channel, kind, state, updatedBy, updatedAt }`。`stage.kind == ""` 表示空闲舞台，`state` 为 `null`。

### 时间轴锚点

`playback = { status: "idle" | "playing" | "paused", anchor: { pos, serverTime, rate } }`
- `pos`：锚点时刻的媒体位置（秒）；`serverTime`：锚点对应的服务器时间（Unix ms）；`rate`：每秒推进的媒体秒数。
- 播放中 `rate = 1`；暂停/空闲 `rate = 0`（锚点冻结，任意时刻求值都得到 `pos`）。
- 任意客户端在服务器时间 `now` 的目标位置：`target = pos + max(0, now - serverTime) / 1000 × rate`。
- 客户端漂移校正（`apps/web/src/lib/sync-engine.ts`，由 `hooks/useMediaEngine.ts` 每 400ms 执行）：`|当前 - 目标| ≤ 80ms` 不管；`80–300ms` 用 `playbackRate ±3%`（最长 5 秒，偏差回落死区后提前恢复 1.0）；`> 300ms` 硬跳转对齐。
- 锚点 `serverTime` 可以位于未来（起播门控）：在 `now < serverTime` 期间 `target` 恒为 `pos`，客户端把媒体暂停停在该位置，等到服务器时间到达后再开始播放。

### 起播门控（ready gate，W4）

当某通道**从 idle 开始播放**或**切换到不同内容**（watch 的 `kind|url` 变化、listen 的当前曲目 ID 变化）时：

1. 服务端在应用动作时把锚点暂存在 `serverTime = now + 3000ms`（`status` 仍为 `playing`，`rate = 1`，位置为起播位置），并建立门控。
2. 客户端看到未来锚点后加载媒体；可播放时（原生 `canplay` / HLS `MANIFEST_PARSED` / FLV `MEDIA_INFO`，或元素已处于可播放状态）发送 `activity.action { channel, action: "media.ready" }`。
3. 当**所有当前在线成员**都已上报 ready，服务端把 `anchor.serverTime` 提前到 `now + 150ms`，广播新的 `activity.state`，客户端随之一起开始。
4. 若 3 秒内未集齐，锚点到点自然开始播放（无需再广播）。
5. 从 `paused` 恢复播放、seek、暂停等控制动作不新建门控；新的控制动作会取消旧门控。重复/过期的 `media.ready` 会被忽略。

### watch（stage）

状态：`{ source: { kind: "vod"|"live", url, title?, duration?, direct?, source?, bvid?, cid?, liveRoomId?, storageType?, fileId?, dramaId?, episodeId?, autoNext? }, playback, autoNextSkipped? }`

- 既有 `source` 字段含义不变；v0.0.4 扩展：
  - `fileId?`：房间文件 ID（UUID 字符串），用于服务端定位当前文件所在目录以自动连播；直接粘贴链接或无法关联文件时省略。
  - `dramaId?` / `episodeId?`：`source="hongguo"` 时的短剧 ID 与剧集 ID；红果源固定 `kind="vod"`、`direct=false`。
  - `autoNext?`：仅当源由服务端自动连播切来时设为 `true`；手动 `source.set` 恒为 `false`/省略。仅服务端设置，客户端不得提交。
- `autoNextSkipped?`：服务端维护的 `WatchState` 字段（与 `source`、`playback` 同级，可省略）；`true` 表示当前自动连播链已自动跳过 1 次失败内容，再次失败不再跳过。客户端不得修改。

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `source.set` | 是 | `{ url, kind?, title?, duration?, direct?, source?, bvid?, cid?, liveRoomId?, storageType?, fileId?, dramaId?, episodeId? }` | 设置视频源并从头开始播放；`url` 仅允许 http/https 或 `/api/v1/relay/`（本地临时中继）。`fileId` 可选，提供时须为合法 UUID（否则动作错误 `invalid_file_id`），用于自动连播定位目录；`source="hongguo"` 时须提供合法 `dramaId`/`episodeId`（否则 `invalid_hongguo`）、`kind="vod"`（否则 `invalid_kind`）且不允许 `direct=true`（否则 `invalid_hongguo`），状态写入 `source="hongguo"`、`dramaId`、`episodeId`、`fileId`、`direct=false`。手动 `source.set` 将 `autoNext` 置 false/省略并重置 `autoNextSkipped` |
| `play` | 是 | — | 从暂停位置继续 / 重新开始 |
| `pause` | 是 | — | 记录当前位置并暂停（直播不支持） |
| `seek` | 是 | `{ position }` | 秒；超过时长时钳制（直播不支持） |
| `ended` | 否（任何成员） | — | 点播（vod）自然结束：满足自动连播条件时由服务端切到同目录下一集，否则回到 idle（直播忽略）；重复/并发上报幂等，见下 |
| `autoNext.failed` | 否（任何成员） | `{ fileId? }`（可省略） | v0.0.4：客户端上报自动连播源加载/解析失败；服务端最多自动跳过 1 次，仍失败则返回 `auto_next_exhausted`。当前源 `autoNext` 不为 true 时返回 `no_auto_next`；`fileId` 与当前源不一致时忽略 |

#### 同目录自动连播（v0.0.4）

- **触发**：仅 `watch` 舞台上当前 `kind="vod"` 的源自然播放结束（`ended`）且 `source.fileId` 能在当前房间的 `room_files` 中定位到当前文件时触发；直播、手动 `pause` / `seek` / `source.set` / 切走、直接粘贴链接（无 `fileId`）或找不到当前文件时不触发，按普通结束处理（停在 `idle`）。
- **候选与排序**：仅取当前文件所在同一文件夹（`parentId` 相同；`parentId=null` 为一起看根目录）的直接子项，不递归子文件夹；候选须 `kind="item"`、`category="watch"`、`mediaType="vod"`、`url` 合法非空，并排除 `live`/`audio`/`lyric`；红果条目须具备合法 `hongguoDramaId`/`hongguoEpisodeId`。候选按统一房间文件比较器升序（与 `GET /api/v1/rooms/{code}/files` 返回顺序一致，见「房间文件统一排序与添加约定」）：识别到集数的条目按集数升序（`SxxEyy` 先按季再按集；未识别集数的条目排在其后），其次按名称自然顺序（文本段大小写不敏感，连续数字段按数值比较，如「第2集」在「第10集」前），最后依次按创建时间升序、文件 id 升序。文件管理列表、自动连播候选与一起听目录队列统一使用该顺序（旧版「文件树展示顺序保持不变」不再适用）。
- **行为**：取当前文件排序后的下一项；新源按该文件的舞台字段构造并附加 `fileId`、`autoNext=true`、`kind="vod"`（红果条目带 `source="hongguo"`、`dramaId`、`episodeId`、规范化页面地址 `url`、`direct=false`；其他来源沿用对应来源字段），播放从 0 开始（服务端权威 `playback` 锚点，走起播门控）并广播 `activity.state`、写入快照；`autoNextSkipped` 重置为 `false`。无下一项（最后一项）或当前不在候选列表中时回到 `idle` 停止，不循环、不回到第一项。
- **幂等**：重复或并发的 `ended` 只推进一集。自动切换后的新源处于起播门控/尚未真正开始播放期间到达的 `ended` 视为旧源残留并忽略；手动切源同样遵循门控期忽略，不能连跳多集。
- **失败与跳过**：客户端在 `autoNext=true` 的源解析或加载失败时上报 `autoNext.failed`（同一源实例建议携带 `fileId`，最多上报一次）。服务端收到后：
  - 当前源非自动连播源（`autoNext != true`）→ 动作错误 `no_auto_next`；`fileId` 与当前源不匹配 → 忽略（无状态变化）；
  - `autoNextSkipped=true` → 动作错误 `auto_next_exhausted`，状态不变，客户端停在错误提示；
  - `autoNextSkipped=false` → 尝试切到同目录下一合法候选（跳过 1 次）：存在则新源 `autoNext=true`、`autoNextSkipped=true`，从 0 开始并广播/持久化/门控；不存在或解析失败则仍置 `autoNextSkipped=true`、`playback` 置 `idle`（停在当前失败源），动作返回成功由客户端显示错误提示。
  - 重置：手动 `source.set` 与新一轮由 `ended` 触发的自动切换都会重置 `autoNextSkipped=false`；`stage.set` 切换活动重置整个状态。
- 无倒计时/开关/循环等新控制项；`ended` 与 `autoNext.failed` 对任意在线成员开放。

### listen（audio，亦作为 stage 活动运行）

状态：`{ queue: Track[], currentIndex, playback }`。当前前端以 `activity.action { channel: "stage", action: "set", data: { kind: "listen" } }` 启动「一起听」，其余动作同样发往 `stage` 通道；切换舞台活动即重置状态并停止播放。，`Track = { id, title, artist?, url, duration?, addedBy? }`

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `queue.add` | 是 | `{ title, artist?, url, duration? }` | 入队；队列原本为空时自动从第一首开始播放 |
| `queue.remove` | 是 | `{ trackId }` | 移除；若移除当前曲目自动切到下一首或回到 idle |
| `queue.clear` | 是 | — | 清空并停止 |
| `play` | 是 | `{ index? }` | 指定索引从头播放；不指定时从暂停/空闲恢复 |
| `pause` | 是 | — | 冻结当前位置 |
| `seek` | 是 | `{ position }` | 秒；按歌曲时长钳制 |
| `next` / `prev` | 是 | — | 切歌；`prev` 播放超过 3 秒时重播当前曲 |
| `track.ended` | 否（任何成员） | `{ trackId }` | 当前曲目自然结束：前进到下一首或回到 idle；重复/过期上报被忽略 |

- **队列顺序**：文件夹驱动的播放队列按 `GET /api/v1/rooms/{code}/files` 的统一排序返回顺序构造（前端按当前目录过滤音频条目后保持相对顺序）；`playFolder` 与 `queue.sync` 保持传入 `tracks` 数组顺序、不重新排序；同步队列时仍按 `fileId`/`url` 保持当前曲目与播放位置。
- **数量上限**：一起听播放队列不设曲目数量上限：`queue.add`、`playNow`、`playFolder`、`queue.sync` 不再因队列长度返回 `queue_full`；一起听目录也不限制直接子项数量（无 500 项上限，不再返回 `directory_full` 409），一起看与一起听容量无差异。

### screen（stage，W5）

状态：`{ presenterId, presenterName, title?, startedAt }`；`presenterId == ""` 表示已挂载但尚无人共享。媒体流本身走 WebRTC P2P mesh，服务端只做单演示者约束与掉线清理。

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `start` | 是 | `{ title? }` | 登记当前控制者为演示者；已有演示者时返回 `screen_busy` |
| `stop` | 是 | — | 清空演示者（无演示者时为 no-op）；前端停止共享时通常直接 `stage.set { kind: "" }` 结束该活动 |

- 当演示者的最后一个 WebSocket 连接断开（`presence.left` 触发）时，服务端自动把舞台重置为空闲并广播 `activity.state`。
- 切换舞台到其他活动（`stage.set`）会同时丢弃 screen 状态。

### gomoku（stage，W7）

状态：`{ board[15][15] (0 空/1 黑/2 白), turn, players: { black?, white? }, status: "waiting"|"playing"|"won"|"draw", winner?, winningLine?, lastMove?, moveCount, startedAt? }`。所有动作对成员开放（`ControlActions` 全部为 false），由插件内部校验身份与轮次。

| action | data | 规则 |
|---|---|---|
| `seat` | `{ color: "black"\|"white" }` | 抢占座位（已被他人占据返回 `seat_taken`）；可换座；两座坐满自动进入 `playing`，黑先 |
| `move` | `{ r, c }` | 必须是当前回合的入座玩家、落点为空且在 15×15 内；五连（横/竖/斜，≥5）即胜并记录 `winningLine`，棋盘满则平局，否则轮换 |
| `resign` | — | 入座玩家认输，对方获胜 |
| `restart` | — | 控制者或入座玩家清空棋盘重新开始（保留座位） |

### draw（stage，W7 · 你画我猜）

状态：`{ phase: "lobby"|"choosing"|"drawing"|"roundEnd"|"ended", round, totalRounds(3), drawerId?, drawerName?, players[], scores{userId:points}, guessedUserIds[], category?, wordLength?, wordMask?, revealedWord?, startsAt?, endsAt?, strokes[{id, points[[x,y]...], color, width}], notices[{id,text,at}] }`。画布坐标系 `1000×750`，`#RRGGBB` 颜色，笔画宽度 ≤40，单笔 1–200 点、整轮最多 600 笔。

**谜底保密**：谜底与候选词保存在服务端插件的未导出字段中，**不会**出现在 `activity.state` / 快照里；`choosing` 阶段仅向画手点对点发送 `activity.private { data: { candidates } }`，`drawing` 阶段向画手发送 `{ word, category }`。前端只有在当前阶段结束时才通过 `revealedWord` 公开答案。

| action | 规则 |
|---|---|
| `join` | 任意成员加入玩家列表并初始化积分（幂等，上限 12 人） |
| `start` | 仅控制者；`lobby`/`ended` 阶段且玩家 ≥2 时重置积分并开始第 1 轮；画手按 `players[(round-1) % n]` 轮换，随机选一个分类与 3 个候选词（阶段 `choosing`） |
| `choose` `{ word }` | 仅当前画手且 `word` 必须在候选词中；进入 `drawing`，设置 `wordMask`（每个字一个 `＿`）、`endsAt = now + 90s` |
| `stroke` `{ points, color, width }` | 仅画手且在 `drawing` 阶段；客户端在抬笔时提交整笔（低延迟本地预览 + 待确认缓存，服务端状态回包后对齐） |
| `undo` / `clear` | 仅画手，撤销最后一笔 / 清空画布 |
| `guess` `{ text }` | 已加入且非画手的玩家；大小写不敏感完全匹配才算正确（错误返回 `wrong_guess`，不广播）。猜中得分 `100 + 剩余秒数`，画手 `+50`；全部非画手玩家都猜中则立即 `roundEnd` 并公开 `revealedWord` |
| `timeout` | 任意成员；仅在 `now >= endsAt` 且处于 `drawing` 时把阶段置为 `roundEnd` 并公开答案（客户端定时器到点触发，服务端做幂等校验） |
| `next` | 仅控制者；`roundEnd` 时进入下一轮或（最后一轮后）`ended`，并写入最高分总结 |

### 舞台切换

`activity.action` 且 `channel = "stage"`、`action = "set"`、`data = { kind: "" | "watch" | ... }`（仅控制者）：为空字符串时清空舞台；切换到新活动时由插件 `NewState()` 初始化状态。

### 持久化

每次成功应用动作后，服务端将 `{ stage, audio }` 快照写入 `room_snapshots`（含当时 `seq`）；服务重启或房间首次被访问时自动恢复。连接时 `room.snapshot` 总是携带当前 `stage` 与 `audio`。

## 房间文件统一排序与添加约定（v0.0.4）

> 完整需求与验收标准见 `docs/specs/add-flow-and-sorting.md`。本节仅约定对客户端可观察的协议与接口行为；不新增接口/字段、不做数据库迁移。

### 统一排序

- `GET /api/v1/rooms/{code}/files` 返回的 `RoomFileListResponse.items` 顺序由后端单一共享比较器决定；文件管理列表、一起看自动连播候选与一起听目录播放队列均直接使用该顺序，前端不二次排序。
- 比较规则：
  1. 文件夹始终在文件前（`kind=folder` 先于 `kind=item`）；文件夹之间、文件之间使用同一比较器；
  2. 按 `name` 动态识别集数（无数据库字段）：`第N集`/`第N话`（阿拉伯数字 1–9999 或中文数字一至九百九十九，正值）、`SxxEyy`（先季后集，大小写不敏感）、`EPxx`/`Exx`（大小写不敏感）、名称开头 1–3 位编号（如 `01 标题`）；`第N季`、`1080p`/`720p`/`4K`、年份、`EP 05`、`Episode 5` 等不识别为集数；非季模式默认 `season=1`；
  3. 识别到集数的条目按 `season`、`episode` 升序排在未识别条目的前面；随后按自然名称顺序（文本段大小写不敏感，连续 ASCII 数字段按数值比较，忽略前导零）；
  4. 集数键与自然名称均相同（或均无集数且自然名称相同）时，依次按 `created_at` 升序、文件 `id` 升序。
- 行为变化：文件列表不再按原 SQL 字典序（`lower(name)`）排列，例如「第2集」排在「第10集」前、有集数条目排在未识别条目之前；自动连播同名 tie-breaker 由仅按 `id` 改为先按 `created_at` 再按 `id`。一起听 `playFolder`/`queue.sync` 保持传入 `tracks` 顺序；前端按统一排序后的文件列表过滤构造队列。

### 添加相关接口与行为

- 保持现有单条接口不变：`POST /api/v1/rooms/{code}/files/items`（`RoomItemCreateRequest`）与 `POST /api/v1/rooms/{code}/files/folders`（`RoomFolderCreateRequest`）；不新增批量创建或 get-or-create 接口；原有请求字段、响应结构、错误码与错误文案语义不变（2026-12-29 起仅移除一起听容量相关的 `directory_full` 与 `queue_full` 错误码）。
- 批量添加由客户端按单条接口顺序逐条执行（尽力而为）：成功项保留并触发文件树刷新（`GET /api/v1/rooms/{code}/files`）；全部成功才关闭弹窗；部分失败时保持弹窗打开、显示成功/失败数量与首个失败原因，成功项从待处理选择中移除，失败项保留待处理状态以仅重试失败项；重试沿用原目标文件夹。
- 文件夹复用由客户端通过 `GET files` 查找 + `POST folders` 创建编排：在当前父目录下按 `category` 相同、`parentId` 相同、`kind=folder`、`name` 去首尾空白完全匹配复用第一个同名文件夹（当前目录本身同名时直接使用当前目录）；名称去首尾空白、按 Unicode 码点截断至 80 字符、空则使用来源回退名。B 站/网易云/QQ 音乐批量（>1）、红果剧集、云存储文件夹导入自动创建/复用；IPTV、上传、云存储多文件与单条普通添加直接进入当前目录；红果单集始终进入剧名文件夹。
- 一起听目录与播放队列均不设数量上限：服务端不再限制一起听目录 500 个直接子项，也不限制播放队列 200 首，不再返回 `directory_full`（409）与 `queue_full`；客户端不再在提交前按目录容量截断或提示、不再阻止满目录添加；一起看与一起听容量无差异。网易云/QQ 音乐歌单与搜索选择不设数量上限（QQ 音乐不再限制全选前 200 首）；云存储选择器自身最多选择/导入 200 项与搜索最多 200 条的上限保持不变（非播放队列上限）。
- 无数据库迁移；既有房间文件按新排序规则返回，旧客户端调用保持兼容。

## 云存储选择器与飞牛 fnOS 接入（v0.0.4）

> 完整需求与验收标准见 `docs/specs/feiniu-fnos.md`。本节仅约定对客户端可观察的接口与协议行为；不新增飞牛专用 REST 接口、不改 WebSocket 协议。

### 云存储条目 `category` 扩展

- `GET /api/v1/auth/me/storages/{storageId}/entries` 新增可选查询参数 `category=watch|listen`，响应结构保持 `{ path, breadcrumbs?, items }` 不变。
- 对新增存储类型 `fnos`：省略 `category` 等价于 `watch`；`category=watch` 返回飞牛影视根目录，`category=listen` 返回飞牛音乐根目录（歌曲/专辑/歌单虚拟目录）；路径与分类不匹配或路径非法返回 400 `invalid_path`。早期客户端不带 `category` 仍按 `watch` 浏览影视。
- 对其他存储类型（minio/webdav/openlist/emby/jellyfin）：接受并忽略该参数，返回结果与不带参数一致；`category` 传入非 `watch`/`listen` 值统一返回 400 `invalid_category`。
- `fnos` 条目使用 `itemType` 区分 `library` / `movie` / `series` / `season` / `episode` / `video` / `folder` / `musicAlbum` / `musicPlaylist` / `audio`；可播放视频 `mediaType=vod`，可播放音频 `mediaType=audio`；音乐元数据继续使用 `artist` / `album` / `duration`（秒）/`hasThumbnail`。非根路径返回可读 `breadcrumbs`。
- 前端云存储选择器按当前一起看/一起听分类传递 `category`，并把分类纳入请求缓存键。

### 飞牛 fnOS 房间文件、播放与封面

- 存储类型枚举新增 `fnos`（OpenAPI `CloudStorage.type` 与 `CloudStorageCreateRequest.type`；数据库迁移仅扩展 `cloud_storages.kind` CHECK，不破坏已有数据）。同一 `fnos` 连接按房间文件分类分别提供影视与音乐能力。
- fnos 房间条目仍为 `source="storage"`，`storage_kind`（API `storageType`）快照为 `"fnos"`，`remotePath` 为服务端生成的稳定不透明路径（影视 `vlib/`、`vdir/`、`vplay/<guid>`；音乐 `mroot/`、`malbum/`、`mplaylist/`、`mtrack/<guid>`），`url` 为同源房间流地址 `/api/v1/rooms/{code}/files/{fileId}/stream`，`direct` 按添加时云存储选择器的「代理/直连」选择保存（默认 false；不再强制 false；音乐 `direct=true` 也保存 true，播放时自动回退代理）。
- 影视单集名称兼容房间文件统一排序规则：单季/默认季 `剧名 第N集`，季号 ≥2 为 `剧名 SxxEyy`（≤80 字符且保留季/集标记）；音乐条目保留 `artist` / `album` / `duration`（秒），`cover` 由服务端设置为 `/api/v1/rooms/{code}/files/{fileId}/cover`。
- 活动协议不变：`watch` / `listen` 的 `storageType` 仍只保留既有 `emby`/`jellyfin` 语义，fnos 条目不透传 `storageType`；一起看活动源既有 `direct` 字段沿用房间文件 `direct`。播放使用房间同源流 URL，影视自动连播按既有同目录排序工作，`?hls=1`/`?transcode=1` 不适用于 fnos。
- 代理模式（`direct=false` 或自动回退；房间 `stream` GET/HEAD）：服务端以 fnos 凭据向影视 `play/info` → `media/range/<media_guid>` 或音乐 `track/stream?guid=` 取流，透传 Range（206/`Content-Range`/`Accept-Ranges`，416 透传）；HEAD 返回响应头且无响应体；上游返回 `application/octet-stream` 时按扩展名补正确视频/音频 `Content-Type`；响应带 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`，不重定向、不暴露令牌/Cookie。错误沿用既有错误码：上游鉴权失败（自动重登一次后仍失败）502 `cloud_storage_auth`、文件不存在 404 `cloud_file_not_found`、路径非法 400 `invalid_cloud_file`、连接删除 410 `cloud_storage_gone`、其他上游/超时 502 `cloud_storage_upstream`。
- 飞牛影视直连（房间文件 `direct=true`、`mediaType=vod`、`storage_kind=fnos`）：仅当请求者为房间成员且是该房间文件引用 fnos 连接的所有者时，`GET`/`HEAD /stream` 返回 `302 Found`，`Location` 为飞牛上游直连绝对 URL `<endpoint>/v/api/v1/media/range/<media_guid>?authorization=<url-encoded token>`（服务端先通过 `play/info {item_guid}` 解析 `media_guid` 并取当前有效影视令牌；上游支持 Range/206，不要求 `authx` 或额外 Header，由浏览器直连）；302 响应体为空并带 `Cache-Control: no-store`。非连接所有者的房间成员请求自动回退代理模式（不发 302、不报错、不暴露令牌）；未登录/非成员 401/403 不返回 Location；解析/鉴权失败按上述错误映射且不返回 302。
- 飞牛音乐直连回退：上游 `track/stream` 不支持 URL 令牌直连，音乐条目 `direct=true` 时 `/stream` 不返回 302/错误，统一经服务端代理（Range/HEAD 语义同代理模式）；响应不含令牌或上游直连地址。
- 直连令牌风险边界：飞牛影视 `direct=true` 时 `authorization=<token>` 会出现在 302 `Location` 与浏览器媒体 URL（风险接受与缓解见 `docs/specs/feiniu-fnos.md` 第 7 章：仅连接所有者的房间成员、不返回非成员、不跨连接/跨用户混用、不写入日志/响应体/其他 API 响应/活动状态或房间快照、Location 不落库、302 带 `no-store`）。日志若记录 URL 必须剥离查询串或脱敏 `authorization`。
- 封面：存储图片接口 `/api/v1/auth/me/storages/{storageId}/image?path=` 与房间封面接口 `/cover` 均支持 fnos，服务端拉取上游图片字节返回（`Cache-Control: private, max-age=3600`、`X-Content-Type-Options: nosniff`），无封面 404（`image_not_found`/`cover_not_found`），不重定向到上游。
- 歌词：`GET /api/v1/rooms/{code}/files/{fileId}/lyric` 对 fnos 条目返回 200 `{ "lyric": "" }`，首版不请求上游歌词；fnos 不支持添加 `mediaType=lyric`（400 `invalid_media_type`）。
- 只读：不对飞牛执行任何写操作（播放进度、收藏、删除、编辑等）。
- 凭据安全：账号/密码沿用现有加密存储；服务端内存分别缓存影视与音乐会话令牌，失效时自动重新登录一次；除上述飞牛影视 `direct=true` 且连接所有者的 302 Location 查询参数外，任何 API 响应、日志、响应头与 URL 均不包含密码、令牌、Cookie 或 `authx` 签名信息。
- 红果短剧：保持现状全部经服务端代理/本地解密（`/api/v1/proxy/media`、`/api/v1/hongguo/media/<token>`），`direct=false` 且不提供直连选项；本次不修改其播放链路与安全约束。

## 媒体代理与房间本地文件中继（W4）

### 媒体代理 `GET /api/v1/proxy/media?url=<绝对地址>`

- 需要登录会话；仅允许 `http` / `https`，拒绝携带凭据（userinfo）的 URL。
- SSRF 防护：校验阶段解析域名，拒绝回环、私网、链路本地、未指定、组播、CGNAT（100.64.0.0/10）、基准测试网段（198.18.0.0/15）与 IPv4 映射地址；拨号器按校验过的 IP 直连以防 DNS rebinding；重定向最多 5 次且逐跳重新校验；上游只走直连（不走环境代理）。
- `Range` 请求头透传上游；响应状态与 `Content-Length`、`Content-Range`、`Accept-Ranges`、`Last-Modified`、`ETag` 透传；响应带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`；HTML 响应（`text/html` / `application/xhtml`）一律拒绝（502 `unsupported_content`）。
- 流式转发：32 KiB 缓冲边读边 flush，不缓存、不落盘，适合 FLV 直播长连接。
- HLS/M3U 播放列表（`Content-Type` 含 `mpegurl`/`m3u8`，或最终 URL 路径以 `.m3u8`/`.m3u` 结尾）：读取整份播放列表（上限 4 MiB），把每个 URI 行以及注释行中的 `URI="..."` 属性解析为绝对地址（相对于重定向后的最终 URL）并改写为 `/api/v1/proxy/media?url=<url-encoded 绝对地址>`；`data:`、`skd:` 等非 http(s) 引用保持不变；返回 `Content-Type: application/vnd.apple.mpegurl; charset=utf-8`。由于 m3u8 内所有分片/密钥/子列表都已被改写，播放器后续请求会继续经过代理。

### 房间本地文件中继

| 接口 | 说明 |
|---|---|
| `POST /api/v1/rooms/{code}/relay` | 房间成员上传本地音视频（multipart 字段 `file`）。仅接受 `audio/*`、`video/*`、`application/ogg`，或带音视频扩展名的 `application/octet-stream`；默认上限 1 GiB（`RELAY_MAX_BYTES`，可配）。流式写入 `RELAY_DIR`（默认 `<系统临时目录>/sharethefun-relay`），返回 `{ id, url, name, size, mime }`，`url` 形如 `/api/v1/relay/<uuid>.<ext>`（保留扩展名供播放器识别格式）。 |
| `GET` / `HEAD /api/v1/relay/{file}` | 仅该文件所属房间的成员可访问；基于 `http.ServeContent` 支持 `Range`（206 / Content-Range / Accept-Ranges）与条件请求；响应带 `Content-Type`、`Content-Disposition: inline`、`Cache-Control: private, max-age=3600`。 |

生命周期：文件**没有过期时间**；元数据以 `<id>.meta.json` 与文件一同持久化在 `RELAY_DIR`，服务重启后自动恢复；房间被删除或最后一名成员离开时立即删除该房间全部中继文件；启动时根据数据库清理已不存在房间的孤儿文件。

## 红果短剧（v0.0.4）

红果短剧仅支持关键词搜索与按剧集解析播放，不支持链接/分享文案解析。支持手机验证码登录绑定红果短剧（`platform=hongguo`）：登录会话 Cookie 经 `BINDING_SECRET` 加密存入 `user_bindings`，用于以登录态搜索/播放并解锁完整剧集；普通绑定入口不新增独立扫码登录按钮，MFA/风控状态内提供红果短剧 App 扫码验证与上行短信验证。所有接口均需登录（JWT），错误沿用 HTTP 错误 envelope `{ "error": { "code", "message" } }`。

### Provider、浏览器依赖与环境变量

- **默认真实官网 Provider**：后端使用本地无头 Edge/Chromium（CDP）打开 `https://hongguoduanju.com`，在页面上下文中执行由官网 SDK 签名的请求（服务端不实现签名）：
  - 搜索：`GET /api/search/result?aid=8662&query=<q>&query_type=0&offset=<(page-1)*20>&count=20`；
  - 剧集：打开 `/player/{dramaId}`，读取页面 `_ROUTER_DATA`（`seriesDetail`/`publicVideoSeo`/`episodeSummaries`），补充 `GET /api/player/episode-summaries?series_id=<dramaId>&scope=all`；无可播 `vid` 或集号大于官网可播上限 `accessible_episode_cnt` 的剧集为受限集，返回 `locked=true` 且 `id="locked-<n>"` 占位；
  - 播放：打开 `/player/{dramaId}/{episodeId}`，调用 `POST /api/video/protected/fallback-play-info?aid=8662`（`{ item_id, force_refresh:false }`）解析 `main_url`/`url` 与时长；`episodeId` 为 `locked-*` 时直接返回 400 `hongguo_locked`、不访问官网；播放地址不落库。
  - 浏览器懒启动、操作串行（单并发）、单次约 30 秒超时、CDP 传输失败重启并重试 1 次；每次操作前清空浏览器 Cookie 并仅注入本次凭据；服务关闭时关闭浏览器并清理临时 profile。
- **环境变量**（Provider 选择与 `APP_ENV` 无关，**不再默认使用 mock**）：

  | 变量 | 说明 |
  |---|---|
  | `HONGGUO_PROVIDER` | 可选。仅显式设为 `mock`（忽略大小写/空白）时使用内置确定性 Mock Provider，仅用于测试/调试；**无隐式 mock 回退** |
  | `HONGGUO_BROWSER_PATH` | 可选。无头 Edge/Chromium 可执行文件路径，优先于自动发现；配置但无效时功能禁用（不回退自动发现） |
  | `HONGGUO_API_BASE` | 可选。兼容/第三方 HTTP 上游 API 基地址；配置后优先于浏览器官网 Provider（`GET {base}/search?q=&page=`、`/dramas/{dramaId}/episodes`、`/play?dramaId=&episodeId=`，字段与本项目模型对齐） |
  | `HONGGUO_API_KEY` | 可选。配置 HTTP 上游时附加 `Authorization: Bearer <key>` |

- Provider 选择顺序：`HONGGUO_PROVIDER=mock` → `HONGGUO_API_BASE` 非空（HTTP Provider）→ 发现到可用 Edge/Chromium（Web Provider）→ 无（功能禁用，`/config` 返回 `enabled:false`、入口隐藏、业务接口 503 `hongguo_disabled`）。
- 浏览器自动发现：Windows 的 Edge/Chrome 常见安装路径与 `%LOCALAPPDATA%`；macOS 的 Chrome/Edge/Chromium 应用路径；Linux PATH 中的 `chromium`、`chromium-browser`、`google-chrome`、`google-chrome-stable`、`microsoft-edge`、`microsoft-edge-stable`。all-in-one 镜像已内置 Chromium。

### 接口

| 接口 | 说明 |
|---|---|
| `GET /api/v1/hongguo/config` | 需登录。返回 `{ enabled: boolean }`，不泄露上游地址、密钥、浏览器路径、绑定 Cookie 或 Provider 类型。 |
| `GET /api/v1/hongguo/search?q=<关键词>&page=<n>` | 需登录。`q` 去除首尾空白后 1–80 字符；含 `http://` 或 `https://` 视为链接并拒绝（400 `invalid_input`）；`page` 默认 1、范围 1–50、每页 20 条。返回 `HongguoSearchResponse { items: HongguoDrama[], page, hasMore }`；`HongguoDrama = { id, title, cover?, description?, tags?, totalEpisodes }`。搜索仅使用当前用户本人红果绑定 Cookie（未绑定匿名）；成功响应按「用户 ID + 凭据哈希前缀 + `q` + `page`」进程内缓存 2 分钟，错误不缓存，避免不同用户/凭据串结果。 |
| `GET /api/v1/hongguo/episodes?dramaId=<id>` | 需登录。仅使用当前用户本人红果绑定 Cookie（不使用房主共享）；返回 `HongguoEpisodesResponse { dramaId, title, cover?, description?, episodes: HongguoEpisode[] }`；`HongguoEpisode = { id, number, title?, duration, cover?, locked }`，`duration` 为秒，`locked=true` 为受限集（真实官网占位 ID 为 `locked-<n>`）；未绑定时官网仅返回公开的少量可播集，绑定后解锁更多（以官网返回为准）。 |
| `GET /api/v1/hongguo/play?dramaId=<id>&episodeId=<id>&room=<可选房间码>` | 需登录。按需解析播放地址，返回 `{ url, duration }`；`url` 为绝对 http/https 地址（经 `/api/v1/proxy/media` 代理播放）或同源 `/api/v1/hongguo/media/<token>`（加密移动端线路由本地 App 桥接解密转码后提供）；响应带 `Cache-Control: no-store`。凭据按「本人绑定 → 房主共享绑定（携带有效 `room`、当前用户为成员且非房主）→ 匿名（无 Cookie）」顺序尝试，首个成功即返回；`room` 不改变响应字段语义。受限剧集（含 `locked-*`）返回 400 `hongguo_locked`。播放地址不落库（不写入 `room_files`、活动状态或房间快照），每次播放按需解析。 |
| `GET` / `HEAD /api/v1/hongguo/media/<token>` | 需登录（媒体元素可通过 `token` 查询参数认证）。转发本地 App 桥接的解密/转码 MP4，支持 `Range`（206 / Content-Range / Accept-Ranges）；令牌不存在或失效返回 404 `hongguo_media_not_found`。 |

- `dramaId`、`episodeId` 须匹配 `^[A-Za-z0-9_-]{1,64}$`。
- **错误码**：400 `invalid_input`（参数/关键词/链接非法）、400 `hongguo_locked`（受限剧集不可播放/官网要求登录或会员）、401 `unauthenticated`（未登录）、404 `hongguo_not_found`（短剧或剧集不存在）、502 `hongguo_upstream`（官网/上游网络、页面、协议失败或播放地址非法）、503 `hongguo_disabled`（功能未启用）。
- **上游错误映射**：官网/上游指示登录、锁定、受限或 HTTP 401/403/423 → `hongguo_locked`；不存在/404 → `hongguo_not_found`；参数非法/400 → `invalid_input`；其余网络/超时/解析失败/非法播放地址 → `hongguo_upstream`。
- **房间文件与媒体代理约定**：红果条目 `source="hongguo"`，保存规范化页面地址 `https://www.hongguo.com/drama/{dramaId}?episode={episodeId}`，`kind="item"`、`category="watch"`、`mediaType="vod"`、`direct=false`，并保存可空字段 `hongguoDramaId`/`hongguoEpisodeId`（数据库列 `hongguo_drama_id`/`hongguo_episode_id`）。客户端播放时调用 `/api/v1/hongguo/play` 取得 `url` 后，默认经服务端媒体代理 `GET /api/v1/proxy/media?url=<url-encoded>` 播放（沿用 SSRF 防护、Range 与 HLS m3u8 改写），不直接连接上游媒体地址；解析得到的播放地址不落库。**红果短剧不提供直连选项，全部播放始终经服务端代理/本地解密（`direct=false` 不变）。**

### 红果短剧手机验证码登录绑定（`platform=hongguo`）

- 绑定平台枚举：`bilibili | netease | qq | hongguo`（API、OpenAPI、前端一致）；迁移 `0024_user_bindings_hongguo.sql` 重建 `user_bindings` 的 platform CHECK 约束加入 `hongguo`。
- 红果短剧普通绑定入口仅支持手机验证码登录，不新增独立扫码登录按钮；旧通用接口 `POST/GET /api/v1/auth/me/bindings/{platform}/qr` 对红果仍返回 400 `invalid_platform`；其他平台扫码绑定保持不变。**MFA/风控状态内的红果短剧 App 扫码验证**使用下方专用 MFA 端点（不使用旧通用 QR 端点）。
- `POST /api/v1/auth/me/bindings/hongguo/sms/send`：请求体 `{ mobile }`（11 位手机号），经可选 App bridge 调用红果登录接口发送短信验证码，返回 `{ ok, error, errorCode, retryTime, hasTicket }`；限流 5 次/分钟；已绑定返回 409 `already_bound`；未启用桥接返回 503 `hongguo_disabled`。重新发送验证码会使该手机号/来源会话此前未完成的 MFA 挑战失效。
- `POST /api/v1/auth/me/bindings/hongguo/sms/login`：请求体 `{ mobile, code }`。
  - 正常登录成功返回 `BindingQrStatusResponse`（`status:"confirmed"` 与 `binding`）；会话 Cookie（及可选 token）经 `BINDING_SECRET` 加密存入 `user_bindings(platform='hongguo', platform_uid, display_name, avatar_url, credential)`；同一平台账号冲突返回 409 `binding_taken`；普通失败返回 HTTP 200 `{ status:"error", message }`。
  - **MFA 安全验证分支**（上游 2046 等）：不再返回泛化的永久 `mfa_required` 错误，返回 HTTP 200 `BindingQrStatusResponse`：`status:"mfa_required"`、`mfaRequired:true`、`message` 与 `mfa: HongguoSmsMfaChallenge`（`{ challengeId, mobile(脱敏), requiresManualSms, directions:[{recipient,text}], message }`）；不创建绑定、不返回会话 Cookie/token/上游挑战上下文。不支持的验证方式/挑战不可用返回 HTTP 200 `{ status:"error", message }` 可读错误。
- `POST /api/v1/auth/me/bindings/hongguo/sms/mfa/verify`（新增）：请求 `HongguoSmsMfaVerifyRequest { mobile, code, challengeId }`（`code` 为**原始登录短信验证码**）。`BindingQrStatusResponse.status` 枚举新增 `mfa_required`、`mfa_pending`，新增可选字段 `mfaRequired`、`pending`、`mfa`。
  - 成功：HTTP 200 `{ status:"confirmed", binding }`，使用与短信登录相同的加密保存流程写 `user_bindings`（冲突 409 `binding_taken`），不返回 Cookie/token；挑战单次使用后失效。
  - pending（上游尚未收到上行短信/验证进行中 busy）：HTTP 200 `{ status:"mfa_pending", pending:true, message, mfa }`，保留挑战与指引，可再次调用重试。
  - 可读错误（验证码错误、过期、手机号/账号/来源会话变更、不支持的验证方式、上下文缺失）：HTTP 200 `{ status:"error", message }`（与现有登录失败风格一致）；不绑定；过期/变更/不支持等终止错误清除挑战。
  - 非法入参 400 `invalid_input`、未登录 401、已绑定 409 `already_bound`、服务禁用 503 `hongguo_disabled`、上游/桥接故障 502 `binding_upstream`。
  - 挑战归属当前认证用户/会话（不跨用户，15 分钟 TTL，不落库）；响应/日志不得包含完整手机号、验证码、挑战上下文、Cookie/token；`mfa.mobile` 强制脱敏，`directions` 限制条数/长度。
- **MFA 扫码验证（新增，红果短剧 App）**：
  - `POST /api/v1/auth/me/bindings/hongguo/sms/mfa/qr`（`startHongguoSmsMfaQr`）：需登录；成功 HTTP 200 复用 `BindingQrStartResponse`：`{ sessionId, qrUrl, expiresIn }`（`sessionId` = Bridge `attemptId` 32 位小写 hex；`qrUrl` = `data:image/png|jpeg;base64,...` 二维码；`expiresIn` 剩余有效秒数）；响应不含 Cookie/token/内部字段；服务端进程内记录会话归属当前用户/会话（15 分钟 TTL，不落库/不写日志），同一用户重新发起替换旧会话；错误 400/401/409 `already_bound`/502 `binding_upstream`/503 `hongguo_disabled`，不支持/启动失败返回可读中文（上行短信备选仍可用）。
  - `GET /api/v1/auth/me/bindings/hongguo/sms/mfa/qr/{sessionId}`（`pollHongguoSmsMfaQr`）：`sessionId` 32 位 hex；HTTP 200 `BindingQrStatusResponse`：`waiting`、`scanned`、`verify`（Bridge verifying）、`expired`（expired/cancelled/不存在/非本人）、`confirmed`（带 `binding`）、`error`（failed/上游错误）；`confirmed` 时复用既有 `BINDING_SECRET` 加密绑定逻辑自动写入 `user_bindings`，不返回 Cookie/token，同一 sessionId 单次使用后失效；平台账号冲突 409 `binding_taken`；非法 sessionId 400；未登录 401、已绑定 409 `already_bound`、禁用 503、上游故障 502；不跨用户、不泄露他人会话存在性；过期/取消/成功清理；不写数据库/磁盘/日志。
  - 前端普通入口仍不新增独立红果扫码按钮；MFA 状态自动启动并轮询此端点、展示二维码与状态（waiting/scanned/verify/expired/error），确认后自动走绑定成功；上行短信验证作为备选；重发验证码/改手机号/关闭面板/切换 tab/账号切换/重开/成功后停止轮询并清空 QR 会话。
  - `GET /api/v1/auth/me/bindings`：平台枚举含 `hongguo`；红果状态本地判定（Cookie 含非空 `sessionid` 或 `sessionid_ss` → `valid`，否则 `expired`；密文无法解密亦按 `expired`），不额外访问官网。`DELETE /api/v1/auth/me/bindings/hongguo` 成功 204、未绑定 404。
- **Bridge MFA 契约**（仅 loopback + bearer token，会话凭据只返回本机后端由后端加密保存）：
  - `POST /account/login`：非 MFA 成功/失败保持现有字段；遇到支持的 MFA 时返回 HTTP 200 `{ ok:false, status:"mfaRequired", mfaRequired:true, challengeId, mobile(脱敏), requiresManualSms, directions:[{recipient,text}], message }`；不支持的验证方式/缺少上下文返回可读错误。
  - `POST /account/mfa/verify`（新增）：请求 `{ mobile, code, challengeId }`；成功返回 `{ ok:true, cookie, token, uid, userName }`（有界，仅返回后端）；pending 返回 `{ ok:false, status:"mfaPending", pending:true, message, challengeId, mobile(脱敏), requiresManualSms, directions }`；错误返回 `{ ok:false, status:"error", errorCode, message }`（如 `mfa_expired`、`mfa_account_changed`、`mfa_unsupported`、`mfa_invalid_code`）或 HTTP 400/502 脱敏错误。
  - 挑战上下文仅存 Bridge 内存（15 分钟有效、绑定手机号/来源会话/challengeId、成功/过期/新登录/重发失效、并发 busy→pending、不落盘/不写日志/不返回浏览器），通过 `verify_mfa`（原始登录验证码 + 上行短信验证 + 重放登录）完成验证；请求体 ≤64 KiB、字段/条数限制、错误脱敏。
  - `POST /account/qr/start`（新增）：空 JSON 请求；成功 HTTP 200 `{ ok:true, attemptId(32hex), status:"waiting", imageDataUrl("data:image/png|jpeg;base64,..."), expiresAt(Unix 秒时间戳), pollAfter(秒，约 1.5), message }`；失败返回安全 failed（HTTP 200 `{ok:false,status:"failed",message}`）或脱敏 400/502；不返回 Cookie/token，attempt 仅 Bridge 内存 15 分钟 TTL，不落盘/不写日志。
  - `POST /account/qr/status`（新增）：请求 `{ attemptId }`；HTTP 200 状态 `waiting | scanned | verifying | confirmed | expired | cancelled | failed`；仅 `confirmed` 返回有界 `cookie/token/uid/userName` 给本机后端（单次使用、返回后清理）；其余状态不含会话字段；未知/过期/取消返回 expired/cancelled 可读状态；attempt 绑定来源会话，不落盘/不写日志；官方红果扫码确认后经移动账号 handover 取得会话，不绕过上游。
  - QR 二维码数据 URL、attemptId、Cookie/token 不写日志、不落盘、不返回浏览器（仅后端加密保存）；新 start 替换旧 attempt；进程重启 attempt 失效。
- Cookie 复用与隔离：
  - 搜索与剧集：仅当前用户本人绑定 Cookie。
  - 播放：本人绑定 → 房主共享绑定（有效 `room`、成员且非房主）→ 匿名（无 Cookie），首个成功返回。
  - 浏览器 Web Provider 每次操作前清空浏览器 Cookie 并仅注入本次凭据；绑定 Cookie、x-tt-token、MFA 挑战上下文、QR attempt/session、二维码数据 URL 与解析出的播放地址不出现在其他 API 响应、活动状态、房间快照或日志中（二维码数据 URL 仅在当前用户 MFA start 响应中返回用于展示）。
  - 完整剧集列表与移动端播放线路通过可选 App bridge 获取（`HONGGUO_RUNTIME_DIR` / `HONGGUO_APP_BRIDGE_URL`）；加密线路经本地解密与 H.264/AAC 转码后缓存于桥接数据目录，通过 `/api/v1/hongguo/media/<token>` 提供给已登录用户。

## WebRTC 语音与屏幕共享（W5）

- **拓扑**：房间内全互联 P2P mesh（上限 8 人），媒体不经过服务端，只有信令走既有 WebSocket 的 `rtc.signal` 点对点转发。上线成员列表来自 `room.snapshot` 的 `onlineUserIds` 与 `presence.joined/left` 事件。
- **发起方**：每当本地媒体集合变化（加入/退出语音、开始/停止屏幕共享），该客户端对当前在线其他成员**关闭旧连接并重新发起 offer**（携带本地麦克风音轨与/或屏幕视频轨+系统音频轨）。其余成员收到 offer 时新建连接、按需挂载自己的本地轨道（无麦克风时自动 recvonly），回 answer；不会产生 offer 冲突（glare）。
- **被动观看**：未加入语音的成员也会回应 offer，因此无需麦克风权限即可接收屏幕画面与语音；加入语音时重新作为发起方 renegotiate。
- **bye**：退出语音/停止共享且无剩余本地媒体时向各 peer 发送 `{type:"bye"}` 并关闭连接；对方关闭对应连接并清理远端音频元素与画面。
- **ICE**：客户端从 `GET /api/v1/rtc/ice` 获取 `iceServers`（见下），包含 STUN 列表（可选）和带短期凭据的 TURN；TURN 使用 coturn REST API 约定：`username = "<过期 Unix 秒>:<userId>"`，`credential = base64(HMAC-SHA1(static-auth-secret, username))`。
- **语音频道**：`getUserMedia({audio:{echoCancellation,noiseSuppression,autoGainControl,channelCount:1}})`；加入后默认静音（所有本地音轨 `enabled=false`，远端仍能收到静音轨），点击开麦/静音切换 `enabled`；“关闭所有人声音”将远端音频元素静音并停止语音活动检测；语音活动检测基于 WebAudio `AnalyserNode` RMS（本地与远端流各一个分析器，250ms 周期，阈值 0.03），用于成员列表“说话中”高亮。
- **屏幕共享**：`getDisplayMedia({video:{width:1920,height:1080,frameRate:30}, audio:true})`；同一时间仅一位演示者；如果任意 peer 的 `outbound-rtp` 视频 `availableOutgoingBitrate < 1.2 Mbps`，演示者自动 `applyConstraints` 降级到 720p/15fps；浏览器“停止共享”栏触发视频轨 `onended` 时自动结束舞台活动。

### ICE 配置 `GET /api/v1/rtc/ice`

需登录。返回 `{ iceServers: [{ urls, username?, credential? }] }`：STUN 条目来自 `STUN_URLS`（默认 `stun:localhost:3478`），TURN 条目来自 `TURN_URLS`（默认 `turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp`），`TURN_SECRET` 默认 `sharethefun-dev-secret`（与 `deploy/coturn/turnserver.conf` 一致，生产环境务必修改），凭据有效期 `TURN_TTL`（默认 1h）。开发环境 coturn 已包含在 `deploy/docker-compose.yml` 中。

## 消息扩展：附件、回应与撤回（W6）

### 消息类型与附件元数据

- `kind`: `text` | `image` | `file` | `voice` | `system`。附件消息的 `content.file` 字段：
  `{ id, name, size, mime, sha256, durationMs? }`。
- 校验规则：`id` 为 8–64 位 `[A-Za-z0-9_-]`（客户端生成 UUID）；`name` 1–200 字符；`size` 1 B–512 MiB；`mime` 非空且不含换行，`image` 必须以 `image/` 开头、`voice` 必须以 `audio/` 开头；`sha256` 为 64 位小写十六进制；`durationMs` 0–10 分钟（语音）。
- 撤回：`messages.deleted_at` 软删除；仅发送者本人且 `created_at` 在 2 分钟内；历史接口与 `chat.new` 均不返回已撤回消息；`chat.recall` 返回 `recall_expired` / `forbidden` 等错误码。
- 表情回应：`message_reactions(message_id, user_id, emoji)`，主键 `(message_id, user_id, emoji)`，同用户同表情再次点击即取消；emoji 去空白后 1–16 个字符且不超过 64 字节。历史消息接口按消息聚合返回 `reactions: [{ emoji, userIds }]`。

### P2P 文件传输（WebRTC DataChannel）

文件字节**从不经过服务端**，仅在成员浏览器之间通过独立的 DataChannel 传输（与语音/屏幕共享的媒体连接分开，信令复用 `rtc.signal`，但所有消息带 `ns: "data"`，媒体侧消息带 `ns: "media"`，互不干扰）：

1. **按需建连**：需要向某成员发送或拉取文件时才建立数据连接。为避免 offer 冲突，按用户 ID 字典序决定发起方：较小 ID 的一方创建 `RTCPeerConnection`（ICE 配置来自 `/api/v1/rtc/ice`，TURN 兜底中继）与有序 DataChannel `stf-data` 并发送 `offer`；较大 ID 的一方若需要连接则发送 `{type:"request"}` 请对方发起，并等待 `ondatachannel`。连接/应答超时 12 秒。不再需要时发送 `{type:"bye"}` 关闭。
2. **通道帧格式**：文本帧为 JSON 控制消息；二进制帧为文件分片（64 KiB）。每个 peer 同一方向同一时刻只传输一个文件，控制消息与分片按序发送；发送端 `bufferedAmount > 4 MiB` 时等待 `bufferedamountlow`（阈值 1 MiB）实现背压。
3. **拉取流程**（接收方驱动，天然支持断点续传）：
   - 接收方：`{t:"request", transferId, fileId, offset}` — `offset` 为本地已缓存的分片字节数；
   - 发送方校验本地仍持有该文件（`localFiles`，页面刷新或离开后丢失）：成功回 `{t:"start", transferId, fileId, name, size, mime, sha256, offset}` 随后从 `offset` 开始顺序发送分片，结束发 `{t:"end", transferId}`；找不到文件回 `{t:"deny", transferId}`（对方显示“发送者不在线或文件已失效”）。
   - 接收方按 `total = meta.size` 累计字节，达到后拼接、计算 SHA-256 与元数据比对，通过才生成 Blob URL（图片内联预览、语音内联播放、文件提供下载链接），并回 `{t:"done", transferId}`；校验失败报 `file.error.hash`。
   - 连接中断时接收方按 `fileId` 保留已收分片；用户再次点击下载/重试会携带当前 `offset` 续传。
4. **离线语义**：发送者离线、刷新或关闭页面后文件不可再下载；聊天记录仅保留元数据用于展示。接收方请求 12 秒无响应超时报错。
5. 本地发送文件在发送前计算 SHA-256 并注册到内存 `localFiles`，发送者自己的消息直接使用本地 Blob URL 预览。

## 时钟同步算法

客户端每次探测记录 `t0`，收到 `clock.pong` 时记录本地 `t3`：

```text
offset = ((t1 - t0) + (t2 - t3)) / 2      // 服务器时间 - 本地时间（ms）
rtt    = (t3 - t0) - (t2 - t1)
```

多次采样取 RTT 最小的一组作为当前 `offset`（W3 起用于播放时间轴锚点）。

## 错误码（ack / error）

`invalid_payload`、`unsupported_kind`、`empty_message`、`message_too_long`、`internal_error`、`unknown_type`、`resume_unavailable`、`invalid_json`。HTTP 层错误（未登录 401、非成员 403、房间不存在 404）在握手阶段直接返回对应 HTTP 状态码。

v0.0.4 一起看新增动作错误：`invalid_file_id`（`fileId` 非合法 UUID）、`invalid_hongguo`（红果 ID 非法、红果源 `kind != "vod"` 或尝试 `direct=true`）、`invalid_kind`（不支持的源类型/红果源非点播）、`no_auto_next`（当前源不是自动连播源却上报 `autoNext.failed`）、`auto_next_exhausted`（已自动跳过 1 次后再次失败）、`no_activity`（当前舞台没有进行中的 watch 活动）。红果 HTTP 接口错误码见「红果短剧（v0.0.4）」章节。
