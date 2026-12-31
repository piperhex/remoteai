# Webhook 接入

在桌面、手机或网页版打开 **发现 → Webhook**，选择「创建 Webhook」，填写名称并复制地址和密钥。
密钥只显示一次，请保存在调用方的密钥管理器中。每个 Webhook 可以单独停用、重置或删除。

- **固定电脑** 后，密钥只能访问指定电脑。可以再选择一个默认项目。
- **由调用方指定** 时，密钥可以列出该账号的电脑。除查询设备列表外，调用时都要传 `deviceId`。
- 修改绑定会立即改变已有密钥的访问范围。持有密钥的应用可以读取对话和执行任务。
  只向可信应用提供密钥，不要写入 URL、日志或消息正文。

## 投递到收件箱

把创建页复制的 HTTPS 地址和密钥分别设为 `WEBHOOK_URL`、`WEBHOOK_KEY`。
以下 Bash 示例向已固定电脑的 Webhook 投递一条消息。

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{
  "action": "message",
  "requestId": "review-42",
  "title": "PR #42 评审",
  "message": "请检查超时重试是否会重复创建记录。"
}
JSON
```

返回 `status: "received"` 和 `messageId` 表示收件成功。收到消息不会自动执行任务。
同一账号的各端共享收件箱。列表每页 50 条，每次刷新都会同步处理状态。
首次打开消息或确认引用时才读取正文。当前登录会话会复用已读取的正文，删除消息或切换账号后清除。
选择一条消息，或点击「批量选择」逐条勾选。「全选待处理」会选中
整个收件箱当前的待处理消息，包括搜索结果之外的消息。之后收到的新消息不会自动加入。

选择「新建对话」或「追加到对话」，确认电脑、项目和目标对话后点击「引用到草稿」。
所选消息按时间顺序合成一个可移除的引用。补充说明后手动发送。引用和发送都不会改变处理状态。
发送后可以问 Agent「这批消息里还有哪些待处理？」只读对话也能查询。
`gui_webhook_get_status` 用引用中的 `threadId` 和 `referenceId` 获取最新状态。
省略 `messageIds` 时，每次按引用顺序返回最多 200 条。如果结果包含 `nextOffset`，将它作为 `offset` 继续查询。
也可传入最多 200 个所选 ID，不带 `offset`。结果中 `handled` 为 `true` 表示已处理，
`false` 表示待处理，`null` 表示消息已不可用。查询不会改变处理状态。

你可以在收件箱手动修改状态，也可以在可写对话中要求 Agent 将引用的消息标为已处理或恢复待处理。
查询或修改时请保持发起引用的客户端在线。引用权限限当前账号和对话，最长有效 8 小时。
客户端重启、账号切换或引用失效后需要重新引用。

## 直接调用

所有操作都使用 `POST /api/v1/webhooks/{hookId}` 和上面的请求头。
把操作名填入 JSON 的 `action` 字段。直接执行对话操作需要目标电脑在线并能使用 Agent Hub 中的 Codex。

| 操作 | 参数与结果 |
| --- | --- |
| `device.list` | 返回可访问的电脑及其 `deviceId` 和连接状态 |
| `project.list` | 列出目标电脑上的项目，可按名称或目录搜索 |
| `message` | 投递 `message`，可选 `title` 和 `requestId`。省略 `action` 时使用此操作 |
| `conversation.create` | 提交 `message`、`requestId` 和可选的 `title`，返回 `threadId` 和 `turnId` |
| `conversation.list` | 可用 `search` 搜索。将返回的 `nextCursor` 作为下一页的 `cursor` |
| `conversation.read` | 用 `threadId` 读取近期消息、状态、当前 `turnId` 和截断标记 `truncated` |
| `conversation.append` | 提交 `threadId`、`message` 和 `requestId`，空闲时开始新一轮，运行时补充指令 |
| `conversation.stop` | 提交 `threadId` 和 `turnId`，只停止指定轮次 |

`cwd` 使用目标电脑上的绝对路径，仅覆盖本次请求的默认项目。未指定项目时，查询覆盖全部项目，
新建对话使用独立工作目录。对话与指定目录不符时返回 `409 project_mismatch`。
追加消息不会改变正在运行的任务权限。新一轮遵守目标电脑上为该对话保存的权限和引擎的实际限制。
如果目标电脑无法核实权限，请先更新该电脑上的 Remote AI。密钥无法代替用户批准权限请求。

## 重试与限制

每次新操作使用独立的 `requestId`，长度 1–64，允许英文字母、数字、下划线和连字符。
新建或追加对话时，建议从第一次请求就指定并保存 `deviceId`。重试时保持 ID、电脑、操作、项目和内容一致。
如果旧密钥缺少历史目标记录，未指定电脑的请求只能在可确认的原电脑上执行。原电脑不明或与当前绑定不符时，
服务会返回 `409 request_conflict`。请先在原电脑核实结果，勿改用其他电脑或新 ID 重发。
新任务可以指定电脑和新的 `requestId`。不支持指定电脑的客户端可以使用新建的 Webhook。

请求体上限为 128 KiB，正文最多 64,000 个 UTF-8 字节，
标题最多 120 个字符。每个 Webhook 每分钟最多调用 60 次。

| 返回值 | 处理方式 |
| --- | --- |
| `400`、`404`、`413`、`415` | 检查设备、参数、请求大小和内容类型 |
| `401` | 核对密钥是否有效、Webhook 是否启用 |
| `409` | 核对项目、请求 ID、轮次和收件箱容量 |
| `429`、`503` | 降低频率或等待设备和服务可用。对话指令不会自动排队 |
| `unknown_outcome`、`504` 或网络中断 | 先查询对话确认结果，必要时重试原请求 |

## 自建服务

1. 暂停 Webhook 写入，等待在途请求结束后备份数据库。按[后端部署指南](https://github.com/piperhex/remoteai-admin/blob/main/DEPLOYMENT.md)
   补齐 [Webhook 迁移脚本](https://github.com/piperhex/remoteai-admin/tree/main/sql)，更新 Go 服务和 Kong 路由。
   公网入口与登录地址不同时，设置 `WEBHOOK_PUBLIC_BASE_URL` 并保留原鉴权头和请求体。
2. 管理接口 `GET/POST /api/v1/account/webhooks` 使用账号 JWT。
   旧版 `GET/POST /api/v1/devices/{deviceId}/webhooks` 继续提供单台电脑的记录。
   外部投递接口由 Go 验证 Webhook 密钥。
   新客户端用 `GET /api/v1/account/webhooks?inbox=index` 同步消息 ID、处理状态和转发状态。
   同一路径的 POST 操作 `inboxIndex` 支持游标续页和搜索，`inboxHeaders` 按 ID 补齐列表信息（每次最多 50 条）。
   服务声明 `inboxStatuses: true` 时，使用 `inboxStatuses` 按 ID 批量查状态，否则刷新列表并匹配引用的 ID。
   只有 `open` 返回完整正文。旧服务返回 `messages` 时继续使用 `older` 分页和本地摘要搜索，摘要不会当作正文。
3. 更新所有服务实例后再更新客户端。旧服务未提供 `unboundHooks` 时沿用固定电脑。
   `requestTargets` 和 `forwardTargets` 分别控制调用方和收件箱能否指定目标。
   旧服务通过 `conversations` 查询原电脑上的对话，批量引用限同一电脑和项目。
   旧客户端的 `forward` 和 `forwardTo` 操作仍然可用。升级前缺少转发目标和回执的消息只能在原收件电脑重试。
