# 用 Webhook 接收评审和操作对话

在 PC 客户端或桌面版 Web 打开 **发现 → Webhook**，确认右上角的目标电脑。选择 **创建 Webhook**，
输入便于识别来源的名称，例如「Dot 代码评审」。创建后复制地址和密钥。密钥只显示一次，关闭前请保存到调用方的密钥管理器。

**每把密钥都有该电脑的全部 Webhook 权限**，包括查看其他 Codex 对话和直接向对话发送指令。
请为不同的可信应用分别创建 Webhook，便于单独停用或撤销。在「管理 Webhook」中可以停用、启用、重置密钥或删除。
重置后旧密钥立即失效。删除 Webhook 会保留已收到的消息。更换目标电脑时，请为新电脑单独创建 Webhook。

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
服务端会把消息存入这台电脑的云端收件箱。电脑离线时也可投递，在线时 PC 客户端会收到提醒。
消息不会自动启动任务。查看全文后可直接标为已处理，或选择「新建对话」「追加到对话」，编辑要发给助手的内容后确认发送。
收到发送回执才会标记为已发送。此后可从原消息查看对话、复制对话 ID，或删除收件箱中的副本。

## 用同一地址和密钥直接操作对话

目标电脑需要运行支持 Webhook 的 Remote AI 客户端，登录对应账号并能使用 Agent Hub 中的 Codex。
沿用上面的请求头，按需要替换 JSON 正文。每个操作的可复制示例也在「管理 Webhook」中。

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
  为每个新操作生成新 ID，重试时沿用原 ID、操作和内容。消息去重依赖收件记录，对话去重依赖目标电脑的本地记录。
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

1. 先在现有数据库应用 [升级脚本][migration]。空库初始化包含相同的表和索引。
2. 更新 Go 服务和 [Kong 路由][gateway]，保留原有路径。
   账号管理端点 `GET/POST /api/v1/devices/{deviceId}/webhooks` 使用账号 JWT 和设备所有权校验。
   外部端点 `POST /api/v1/webhooks/{hookId}` 将 Bearer 请求头原样交给 Go 验证 Webhook 密钥。
   服务器只保存密钥摘要。对外启用 HTTPS 和 WSS。明文连接仅用于本机回环测试。
3. 再更新 PC 客户端和桌面版 Web。旧服务器需要先升级，没有无鉴权的回退接口。
   现有 `/device-switch` 连接只向声明 `webhooks-v1` 的交互式 PC 转发通知和对话请求。
   只有后台服务或旧版客户端在线时，收件箱可用，对话操作需等待兼容的客户端上线。

[migration]: https://github.com/piperhex/remoteai-admin/blob/7c1c5b92d68086cf338983fe94aa8cbd93654047/sql/20261227-webhooks.sql
[gateway]: https://github.com/piperhex/remoteai-admin/blob/7c1c5b92d68086cf338983fe94aa8cbd93654047/kong/existing-kong.example.yml
