# 客户端数据推送与接口清单

客户端进入页面时订阅所需数据。服务端发送当前状态，之后推送变化。断线后重新订阅，页面退出时释放订阅。
业务页面不再按时间间隔向远端查询状态。对文档目录等大对象，服务端只通知哪些内容已变更，正在查看该内容的客户端再读取一次。

## 连接入口

| 入口 | 连接方 | 用途 |
| --- | --- | --- |
| `GET /api/v1/client-updates` | 桌面 Rust 主机、独立 Web、Native | 公共配置和登录用户的业务快照，支持按设备和授权会话订阅 |
| `GET /api/v1/admin-updates` | Admin UI | 同一 Go 推送服务，独立管理权限和查询条件 |
| `GET /api/v1/hosted-events` | 由电脑提供的局域网浏览器页面 | 同源连接至该电脑，`gui` 传界面事件，`streams` 传终端等流数据 |
| `GET /api/v1/jobs/ws` | Coze 编辑器与本机 Coze 运行时 | 同一窗口共用任务连接，订阅智能体对话、工作流和知识库任务 |
| `GET /device-switch` | 设备及控制端 | 注册、在线状态、设备指令、Webhook、升级进度和可用下载来源通知 |
| `GET /device-chat` | 远程会话两端 | 会话信令和中继，工具订阅随已认证会话传输，可走直连或中继。独立文件中继使用 `?channel=file` 和专用票据 |
| `POST /lounge/ticket`、`GET /lounge/socket` | 聊天室、书签与浏览器资料 | 申请票据后接收聊天与在线事件。连接就绪时读取一次书签和浏览器资料，之后通过 `bookmarks`、`browser-data` 接收其他设备的保存结果 |

表中 GET 使用 WebSocket Upgrade。生产环境使用 WSS。统一推送按数据归属和权限隔离连接，
同一用户可同时订阅主数据、特定设备的息屏状态和一次 OAuth 流程。管理权限单独校验。
桌面本机窗口通过 Tauri 事件接收本机 Rust 主机的推送。局域网网页使用该主机转发的事件，不直接持有桌面云端连接的凭据。

iOS 离线聊天提醒仍通过 Expo/APNs 送达。对应接口为 `GET /chat-push/status`、
`POST` 和 `DELETE /chat-push/subscription`、`POST /chat-push/events`。Android 保留前台服务。
这些通知仅提示完成、失败或需要关注。现有文件下载、音视频、用户发起的流式响应继续使用各自的传输协议。

## 云端业务主题

公共主题可以匿名订阅。登录后在第一条文本帧发送访问令牌，服务端从令牌确定用户与权限。禁止把令牌放进 URL 或日志。
例如，独立 Web 可发送以下订阅。

```json
{"type":"subscribe","topics":["announcement","web-accounts","profile"],"accessToken":"<JWT>"}
```

服务端先用 `ready` 确认实际接受的主题，再为每个主题发送 `snapshot`。主题间没有顺序保证。
单个主题出现 `error` 时保留其他可用主题。以下每行表示一条独立的消息。

```jsonl
{"type":"ready","topics":["announcement","web-accounts","profile"]}
{"type":"snapshot","topic":"web-accounts","data":{"accounts":[]}}
{"type":"error","topic":"profile","code":"unavailable"}
```

| 订阅主题 | 内容和对应的原有读取接口 |
| --- | --- |
| `announcement`、`notifications`、`faqs` | 公告、通知、常见问题。对应 `/announcements/current`、`/notifications/recent`、`/faqs` |
| `currency-rates`、`token-cost-presets` | 汇率和定价，对应 `/currency-rates`、`/token-cost-presets` |
| `title-settings`、`update-sharing` | 标题生成和升级共享设置，对应 `/chat/title-settings`、`/update-sharing/settings` |
| `codex-status`、`releases` | 服务状态、桌面与手机客户端版本，可附 CLI 与 Windows ChatGPT 发布信息。安装时仍校验包和签名 |
| `profile`、`devices`、`providers` | 个人资料、设备在线状况、Provider 摘要。对应 `/auth/me`、`/devices`、`/devices/providers?includeAggregates=true` |
| `web-accounts` | Web 脱敏摘要，对应 `/sync/accounts/web-summary`，不得向浏览器下发桌面账号密钥 |
| `native-accounts` | Native 账号摘要，对应 `/sync/accounts/summary`。手机手动查询用量和执行额度操作仍需账号凭据。仅在原生应用中消费，不进入公共缓存或日志 |
| `accounts` | 桌面主机同步，对应 `/sync/accounts`，需 `deviceId`。凭据在 Rust 端处理，不放入界面事件回放 |
| `usage-quotas`、`account-usage` | 近期官方额度汇总对应 `/official-usage/v2/summary`。账号用量由服务端按 `usageRefreshSeconds` 调度在线电脑只读查询，可选 `usageDeviceId` |
| `screen-power`、`port-mappings` | 单个设备的屏幕电源状态及各设备已存的端口映射，分别对应 `/devices/:deviceId/screen-power`、`/devices/:deviceId/port-mappings` |
| `mailbox` | 未读数、版本和可选到信通知，对应 `/api/mailbox/unread`。到信消费者从 `after` 游标订阅，处理成功后用 `mailbox-ack` 确认 |
| `directories` | `changed` 列出笔记、画板、工作簿、思维导图、SSH 配置或官方用量的变更类别，按当前视图读取，不传文档正文和 SSH 凭据 |
| `oauth` | 个人授权进度，沿用 HTTP 发起授权，使用 `sessionId` 和 `embedded` 订阅，完成或失败后结束 |

### 管理端

| 订阅主题 | 所需权限 | 对应管理功能 |
| --- | --- | --- |
| `admin-bandwidth` | `admin.dashboard.read` | 带宽图，`/admin/api/dashboard/bandwidth` |
| `admin-traffic`、`admin-traffic-user` | `admin.chat-traffic.read` | 账期、筛选、分页、排序和用户明细，`/admin/api/chat-traffic/users` 和 `/admin/api/chat-traffic/users/:id` |
| `admin-turn-quota` | `admin.chat-settings.read` | TURN 配额，`/admin/api/chat-settings/turn-relay` |
| `admin-lounge-presence` | `admin.users.read` | 聊天室在线人数，`/admin/api/lounge/presence` |
| `admin-official-oauth` | `admin.official-accounts.manage` 或 `admin.official-accounts.manage-own` | 官方账号授权，`POST /admin/api/official-accounts/oauth/start` 后订阅自己的 `sessionId` |

订阅参数、筛选范围、关闭码、登录失效和跨实例测试见 [Go 推送协议](https://github.com/piperhex/remoteai-admin/blob/main/docs/client-updates.md)。

## 电脑端与远程会话

- 本机通过 `set_gui_tool_watch` 注册只读观察，按 `watchId` 接收 `gui-tool-updated`。传入 `input: null` 取消。
  托管页用 `connectionId` 绑定私有推送，连接断开时服务端释放资源。新连接重新注册，忽略上个连接的迟到事件。
- 远程会话发送 `guiToolWatch`，接收 `guiTool/updated`，退出时发送 `guiToolUnwatch`。
  只允许预定义的只读操作。覆盖终端输出与 SSH 监视、Git、运行中的任务、会话用量、工具详情、浏览器预览、归档进度及 CLI 状态等。
- Git 登录、克隆和初始化等操作只发送一次 `startProject`。拿到任务 ID 后，订阅 `guiGitWorkflowV1` 下
  `sync` 工具的 `projectStatus`，主机推送设备码、进度和最终结果。用户取消时发送 `cancelProject`。
  旧主机不支持订阅时只读取一次状态。任务仍在执行时提示连接中断，客户端不会重新创建任务。
- 远程桌面发送应答后订阅 `remoteDesktop` 的 `iceCandidates`。主机推送新增 ICE 候选地址，本机有新地址时才上报。
  直连升级和备用中继按各自的协商代次隔离。临时路径切换保留原订阅，逻辑会话断开后再用新编号订阅。旧主机可在候选收集结束时额外交换一次。
- 局域网网页在 `/api/v1/hosted-events` 首帧携带所需的 `accessKey`。GUI 以 `streamId` 和序号续接，终端流按各自的令牌和游标续接。
  遇到回放缺口时重新获取当前状态。页面使用的主机连接和反向代理要求见 [托管访问](hosted-web.md)。
- Rust 通过 `cloud-client-update` 分发允许进入界面的快照，通过 `accounts-changed`、`providers-changed`、
  `token-usage-updated` 等通知视图刷新。下载使用 `download-snapshot`。主机观察代理会话、日志、插件状态、悬浮窗和宠物用量。
- `/device-switch` 上的 `app-update` 和 `update-peer-find` 可带 `watch: true`。
  分别通过 `app-update-progress` 和 `update-peer-available` 接收变化。后者只提示出现可用来源，下载仍需取得授权。
- Webhook 通过 `/device-switch` 接收 `webhook-message`（新到达）和 `webhook-changed`（状态变化）。
  转发电脑上线、离线、无人值守能力变化或被删除时，服务端通知同账号的其他兼容客户端。心跳不触发列表刷新。
  角标按需读取 `POST /api/v1/account/webhooks` 的 `pending` 操作，打开的收件箱通过 `GET /api/v1/account/webhooks` 更新。
  局域网页面在主机的 GUI 通道接收通知。重连和回放缺口只触发状态同步，避免重复弹出到达提醒。
- Chrome 扩展的后台在连接、权限和暂停状态发生变化时通知设置页。具体授权范围只由受信任的扩展页读取。
  Codex 内嵌用量栏由本机主机推送账单和当前会话的输出计时。切换会话时替换订阅。
- 插件市场按已启用的 Codex Home 订阅 `chromePluginStatus`、`computerUseStatus` 和 `remoteCommandStatus`。
  安卓副屏订阅 `guiAndroidDisplayV1`，任务验收按项目目录订阅 `guiTaskReview`。
  代理列表订阅 `proxySessions`，选中会话后再通过 `proxyRequests` 订阅该会话的请求摘要。
  旧主机不支持订阅时，客户端读取一次当前状态。
- [Coze 本地任务](https://github.com/piperhex/remoteai-coze/blob/main/docs/job-stream.md)的认证与云端账号分开。编辑器在首帧发送 `authenticate`，收到 `ready` 后用 `subscribe` 订阅任务。
  `id` 表示任务，`subscription` 区分不同订阅，`after` 指定已收到的事件序号。运行时用 `job` 推送事件和最终状态。
  断线后按序号续接，取消订阅使用 `unsubscribe`。保留旧版 `POST /api` 的 `job_status` 契约。

## 调度边界与兼容

1. 首次载入、切换账号或查询条件、手动刷新、用户写操作和收到变更通知后的按需读取仍可产生请求。
   旧服务端缺少推送接口时，支持兼容读取的页面只做一次初始化，之后保留手动刷新。重连不启动 HTTP 轮询。
   仅缺少端口映射主题时，按设备读取一次，保留待同步编辑。仅缺少授权进度主题时，用户可手动检查状态。
   旧服务器只通知账号凭据发生变化时，电脑合并同批账号再读取一次。权限错误不触发兼容读取。
   项目目录分页、Android 应用列表和桌面升级检查失败时，等待后续事件或用户重试。
2. WebSocket 保活、超时、重连退避和令牌续期服务于连接生命周期。切换用户、退出或撤销权限后清理旧订阅及私有状态。
   服务器合并重复更新。多实例通过 Redis 传递失效通知，业务快照由对应服务读取。
3. 需要观察外部系统时由服务端采集。Go 负责云端数据和授权进度，持有本地凭据的电脑负责第三方用量、Provider 余额、SSH 及机器状态。
   配置的刷新周期约束采集或缓存有效期。页面不循环请求这些数据。
4. 倒计时、速度显示、浏览器本机输入事件、窗口可见性、Android 系统下载恢复和 ADB 配对等本机检查不读取远端业务接口。
5. 工作簿的未提交编辑保存在本机，离线后收到对应目录快照再继续同步。书签和浏览器资料初次读取失败后等待连接就绪或其他设备的资料推送。
   写入重试和用户已发起的文件传输可继续进行。
6. 第三方登录页面没有 Remote AI 的业务连接。ChatGPT 登录窗口在页面就绪、导航或重新可见时检查登录结果，同一时间只执行一次。
7. 客户端仍会上报本机产生的数据。电脑定期检查本地新增用量，按需向 `POST /official-usage/v2/records` 提交增量。
   手机前台按原规则向 `POST /telemetry/installations` 上报安装或活跃事件。两者都不用于查询页面状态。

## 上线与验收

1. 先配置 Kong 的两个云端升级路径，保留原始路径和协议升级头。WebSocket 首帧在 Go 校验令牌，原 HTTP 接口的鉴权保持不变。
   所有实例使用相同的 PostgreSQL 和私有 Redis。更新所有 Go 实例后，再启用新版管理端和客户端。
2. 使用局域网访问时先升级提供网页的电脑和反向代理。沿用原有 HTTP 契约，旧客户端仍可在过渡期工作。
3. 测试订阅时记录请求方法、路径和主题，避免记录令牌和完整帧。在静置期间跨过多个原刷新周期，检查业务请求没有随时间重复。
   修改数据后核对已订阅的视图，断网恢复后核对首次快照和游标，退出后核对旧连接不再收到私有数据。
4. 回归入口包括 `go -C apps/admin test ./internal/server -run TestKong`、`npm --prefix apps/admin-ui run check`、
   `npm --prefix apps/desktop test`、`npm run check:web`、`npm --prefix apps/native run check` 及 Native 测试。
5. Coze 的编辑器与本机服务随同一个独立运行时交付。更新子模块仅同步源码。
   已安装的桌面端需要等包含任务推送的签名版本发布并更新 [Coze 运行时清单](https://github.com/piperhex/remoteai-shared/blob/main/coze/runtime.json) 后才能使用。
