# 用 Webhook 接收评审和操作对话

在 PC 客户端或桌面版 Web 打开 **发现 → Webhook**。同一账号的电脑共享收件箱和设置，无需先选电脑。
新消息会提醒所有在线的新版客户端。侧栏 Webhook 图标显示待处理数，未固定时显示在「发现」入口。
桌面客户端的顶部铃铛也可直接打开收件箱。角标最多显示 **99**，没有待处理消息时隐藏。
查看消息不会改变状态。标记为已处理、确认转发成功、恢复待处理或删除后，各端的数量会同步更新。

## 创建 Webhook 和设置默认项目

1. 选择 **创建 Webhook**，输入便于识别来源的名称，例如「Dot 代码评审」。
2. 可选 **选择项目**。按名称或目录搜索，选择项目时会一并确定对话所在的电脑。两台电脑上的同名项目会分开列出。
   不指定项目时，桌面端优先使用本机，网页优先使用支持项目的在线电脑。创建前请核对「对话所在电脑」。
3. 创建后复制地址和密钥。密钥只显示一次，关闭前请保存到调用方的密钥管理器。
4. 在 **管理 Webhook → 设置默认项目** 中可改选这台电脑的其他项目，或选择「不指定项目」并保存来清除默认值。
   同一账号的电脑都能修改。不同 Webhook 可以分别指定默认项目。

**每把密钥都有该电脑的全部 Webhook 权限**，包括列出项目、查看其他 Codex 对话和直接发送指令。
默认项目用于确定操作目录，调用方可以用 `cwd` 覆盖单次请求的目录。请只把密钥交给可信的应用。
要在另一台电脑执行对话操作，请为那台电脑的项目创建新的 Webhook。推送会发给所有电脑，对话操作只在指定电脑执行一次。
可以单独停用、启用、重置密钥或删除 Webhook。重置后旧密钥立即失效。删除 Webhook 或移除电脑会保留已收到的消息。

## 让 Dot 先把 CR 发到收件箱

Dot 在外部服务器或其他设备上运行时，使用创建页复制的公网 HTTPS 地址。
默认服务的地址格式为 `https://codex.onepiper.cloud/api/v1/webhooks/{hookId}`。
请求由云端转发，无需在电脑上开放端口。页面上的调用示例会使用同一个地址。

将复制的地址配置为 `WEBHOOK_URL`，将密钥配置为保密变量 `WEBHOOK_KEY`。
发送方使用 HTTPS POST，请求头为 `Authorization: Bearer <密钥>` 和 `Content-Type: application/json`。
请勿把密钥写进 URL、仓库、日志或评审正文。下面的命令使用 Bash。

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data '{
    "action": "message",
    "requestId": "dot-pr42-review-7",
    "title": "PR #42 · 代码评审",
    "message": "保存前缺少空值检查。请确认超时后重试是否会重复创建记录。"
  }'
```

成功时返回 `{"status":"received","messageId":"…","requestId":"dot-pr42-review-7"}`。
服务端只保存一条共享消息。所有电脑离线时仍可投递，重新上线后可在收件箱中查看。
消息不会自动启动任务。查看全文后可直接标为已处理，或选择「新建对话」「追加到对话」，编辑要发给助手的内容后确认发送。
收到发送回执才会标记为已发送。此后可从原消息查看对话、复制对话 ID，或删除收件箱中的副本。

## 列出项目目录

使用同一地址和密钥请求项目列表，包含这台电脑已保存但还没有对话的项目。无需逐条读取对话。

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data '{"action":"project.list"}'
```

```json
{
  "projects": [
    { "name": "代码评审", "cwd": "D:\\Projects\\reviews" },
    { "name": "空项目", "cwd": "D:\\Projects\\empty" }
  ],
  "defaultCwd": "D:\\Projects\\reviews",
  "nextCursor": null
}
```

每页最多 50 个项目。可传入 `search` 按项目名称或目录搜索。有下一页时，沿用搜索条件，把返回的
`nextCursor` 原样传入 `cursor`。`defaultCwd` 为空字符串表示未设置默认项目。
`project.list` 始终列出可用项目，不受默认项目过滤。项目目录为本地绝对路径，不支持网络共享路径。

## 用同一地址和密钥直接操作对话

目标电脑需要运行支持 Webhook 的 Remote AI 客户端，登录对应账号并能使用 Agent Hub 中的 Codex。
沿用上面的请求头，按需要替换 JSON 正文。每个操作的可复制示例也在「管理 Webhook」中。

- 省略 `cwd` 时，新建、列表、读取、追加和停止对话均使用此 Webhook 的默认项目。列表只返回该目录的对话。
  从收件箱转发时，新建对话会预填目录，追加时会在该项目中查找对话。
- 设置项目不会自动指定某条对话。先用 `conversation.list` 查找 `threadId`。读取、追加或停止时，
  如果 ID 所属目录与请求项目不符，返回 HTTP 409 和 `project_mismatch`。请重新选择对话，或明确传入其所属目录。
- 例如 `{"action":"conversation.list","cwd":"D:\\Projects\\empty"}` 只对本次查询生效。
  未设置默认项目且未提供 `cwd` 时，沿用原行为，列表覆盖所有项目，读写按 ID 定位，新建使用独立工作目录。

| 操作 | 请求正文示例 | 成功结果 |
| --- | --- | --- |
| 只投递消息 | `{"message":"CR 完成"}` | 默认执行 `message`，返回收件 ID |
| 创建并开始 | `{"action":"conversation.create","requestId":"start-42","title":"核对 CR","message":"检查评审建议"}` | 返回 `sent`、`threadId` 和 `turnId`，可用 `cwd` 指定电脑上已有的本地项目绝对路径 |
| 列表与搜索 | `{"action":"conversation.list","search":"核对"}` | 返回最多 30 条未归档对话和 `nextCursor`。可省略 `search`，下一页传入 `cursor` |
| 读取 | `{"action":"conversation.read","threadId":"THREAD_ID"}` | 返回最近的文字消息、状态、当前运行的 `turnId` 和截断标记 `truncated` |
| 追加 | `{"action":"conversation.append","threadId":"THREAD_ID","requestId":"follow-42","message":"也检查重试逻辑"}` | 空闲时开始新一轮并返回 `sent`，运行时补充当前任务并返回 `steered` |
| 停止 | `{"action":"conversation.stop","threadId":"THREAD_ID","turnId":"TURN_ID"}` | 只中断指定的当前轮次，返回 `stopping`。轮次已更换时返回 409 |

用返回的实际 ID 替换 `THREAD_ID` 和 `TURN_ID`。读取结果最多含最近 20 条文字消息，每条最多 4,000 个字符，
总计最多 32,000 个字符。新建对话使用目标电脑的默认模型和工作区写入权限，追加时沿用原对话设置。
调用方不能通过密钥更改目标电脑、管理密钥或代替用户批准权限请求。

## 重试和容量

- 创建和追加必须提供 `requestId`。投递消息时也建议提供。使用 1–64 个英文字母、数字、下划线或连字符。
  为每个新操作生成新 ID，重试时沿用原 ID、操作、项目目录和内容。消息去重依赖收件记录，对话去重依赖目标电脑的本地记录。
- 单次请求最多 128 KiB，消息正文最多 64,000 个 UTF-8 字节，标题最多 120 个字符。
  每台电脑最多 20 个 Webhook 和 500 条消息，已处理的消息仍计入容量。每个 Webhook 每分钟最多 60 次调用。
- 400 或 415 表示参数或正文格式错误，401 表示密钥无效或已停用，413 表示请求体过大。
  409 可能表示容量已满、请求 ID 冲突、轮次已改变或发送结果不确定。429 时请稍后再试。
- 503 表示设备或服务暂不可用，对话指令不会排队等待电脑上线。遇到 `unknown_outcome`、504 或网络中断，
  先查询对话确认结果。需要重试时请沿用原请求，避免用新 ID 重复启动任务。

## 自建服务升级

若登录地址与外部入口不同，Go 服务可通过 `WEBHOOK_PUBLIC_BASE_URL` 指定公网 HTTPS 入口，
例如 `https://hooks.example.org/relay`。入口应将 `/relay/api/v1/webhooks/{hookId}` 转发到同一服务的
`/api/v1/webhooks/{hookId}`，保留鉴权头和请求体。此设置仅影响对外投递地址，账号管理仍使用登录地址。
请确认发送方能解析域名并访问该入口，客户端不会自动探测外网。

管理接口在列表、创建和重置响应中可返回 `publicBaseUrl`。未设置或旧服务器未返回此字段时，
客户端沿用登录服务的公网 HTTPS 地址。显式配置无效时服务返回 `null`。
没有可用的公网地址时，页面隐藏地址复制和调用示例，仍可查看收件箱、保存刚生成的密钥或停用 Webhook。
旧客户端会忽略新字段，使用独立公网入口时需同步更新客户端。

1. 现有数据库已启用 Webhook 时，应用[共享收件箱升级脚本][account-migration]。此前没有 Webhook 表的部署，
   请先执行[初始升级脚本][migration]。空库初始化包含两次升级。现有密钥、地址和历史消息保持有效。
2. 更新 Go 服务和 [Kong 路由][gateway]。新版客户端使用 `GET/POST /api/v1/account/webhooks`，通过账号 JWT 鉴权。
   旧版客户端仍可使用 `GET/POST /api/v1/devices/{deviceId}/webhooks`，仅查看该电脑的记录。
   外部端点 `POST /api/v1/webhooks/{hookId}` 将 Bearer 请求头原样交给 Go 验证 Webhook 密钥。
   服务器只保存密钥摘要。对外启用 HTTPS 和 WSS。明文连接仅用于本机回环测试。
3. 再更新 PC 客户端和桌面版 Web。旧服务器缺少账号接口时，页面提示升级，不会混用不同范围的收件箱。
   新版 PC 在 `/device-switch` 声明 `webhooks-v1` 和 `webhooks-account-v1`，桌面版 Web 订阅后者。
   新消息触发 `webhook-message`，其他更改触发 `webhook-changed`。旧版 PC 仅收到自己原有的投递提醒。
4. 多实例部署可用共享 Redis 转发刷新通知。通知不包含正文、密钥或项目目录。
   对话和项目指令沿用现有实时连接，请将管理、外部调用和目标电脑的连接路由到同一控制服务实例。
   电脑不在线时，收件、查看和处理消息仍可用。

[migration]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/sql/20261227-webhooks.sql
[account-migration]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/sql/20261228-account-webhooks.sql
[gateway]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/kong/existing-kong.example.yml
