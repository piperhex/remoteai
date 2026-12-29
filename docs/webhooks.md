# 用 Webhook 接收评审和操作对话

在手机 App、电脑客户端或网页版打开 **发现 → Webhook**。同一账号共享收件箱和设置，无需先选电脑。

- 在手机 App 和手机网页上，点底部的 **发现**，再点 **Webhook**。点消息查看全文，点左上角返回列表。
  Webhook 图标显示待处理数，底部「发现」的角标还会计入邮箱和在线交流的未读数。
  收到新消息提醒时，点 **查看收件箱** 即可打开列表。
- 在电脑上，侧栏 Webhook 图标显示待处理数，未固定时显示在「发现」入口。桌面客户端还可以点顶部铃铛打开收件箱。

Webhook 角标最多显示 **99**，没有待处理消息时隐藏。
查看消息不会改变状态。标记为已处理、确认转发成功、恢复待处理或删除后，各端的数量会同步更新。

## 选择执行电脑和默认项目

1. 选择 **创建 Webhook**，输入便于识别来源的名称，例如「Dot 代码评审」。手机上也可以点列表右上角的 **＋**。
2. 每个 Webhook 都有独立的 **执行电脑** 设置。新建时默认 **由调用方指定**，每次发消息、查项目或操作对话都必须传
   `deviceId`。即使只有一台电脑在线也不会自动选择。若只允许使用某台电脑，请直接选中它，无需选择项目。
3. 可选 **选择项目**，按名称或目录搜索。在尚未固定电脑时选中项目，会一并固定到项目所在的电脑。
   固定电脑后只显示该电脑的项目。选择「不指定项目」只会清除默认目录，仍使用原电脑。
4. 创建后复制地址和密钥。密钥只显示一次，关闭前请保存到调用方的密钥管理器。
5. 在 **管理 Webhook → 设置电脑和项目** 中随时换电脑或恢复「由调用方指定」。换电脑时旧项目会清除，
   也可以在保存前选新项目。已收到的消息保留投递时的电脑，转发时可以单独更换。

**修改执行电脑会立即改变现有密钥的权限范围。** 固定后只能查询和使用该电脑。解除绑定后，
持有密钥的应用可列出此账号的所有电脑，在其中任一台上查看项目、读取 Codex 对话或直接发送指令。
只把密钥交给可信的应用。可以单独停用、启用、重置密钥或删除 Webhook。重置后旧密钥立即失效。
移除电脑会撤销固定在该电脑上的密钥。未固定的密钥和已收到的消息保留。

## 查询设备列表

Dot 在外部服务器或其他设备上运行时，使用创建页复制的公网 HTTPS 地址。
默认服务的地址格式为 `https://codex.onepiper.cloud/api/v1/webhooks/{hookId}`。
请求由云端转发，无需在电脑上开放端口。页面上的调用示例会使用同一个地址。

在 **管理 Webhook** 中选中要使用的条目。**复制示例** 复制当前操作，**复制全部示例** 会一并复制
每项操作的用途、参数和 cURL 命令。固定电脑后，示例会注明电脑名称，并在请求中填入实际的 `deviceId`。
设置了默认项目时，全部八种操作还会填入项目的绝对路径 `cwd`。只固定电脑时不传 `cwd`。
更换电脑或项目后请重新复制。示例包含电脑和目录信息，请只提供给可信的应用，密钥仍需单独配置。
只调用完成当前任务所需的接口，避免执行无关的创建、追加或停止操作。

将复制的地址配置为 `WEBHOOK_URL`，将密钥配置为保密变量 `WEBHOOK_KEY`。
发送方使用 HTTPS POST，请求头为 `Authorization: Bearer <密钥>` 和 `Content-Type: application/json`。
请勿把密钥写进 URL、仓库、日志或评审正文。下面的命令使用 Bash。

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{"action":"device.list"}
JSON
```

```json
{
  "deviceId": null,
  "devices": [
    { "deviceId": "00000000-0000-4000-8000-000000000001", "name": "Studio PC", "connected": true, "projects": true },
    { "deviceId": "00000000-0000-4000-8000-000000000002", "name": "Office PC", "connected": false, "projects": false }
  ]
}
```

- `device.list` 无需传电脑 ID。可选传入 `deviceId`，只查询该电脑。顶层 `deviceId` 仍表示密钥的绑定，
  为 `null` 时，可从 `devices` 选择电脑。
  后文的 `DEVICE_ID` 需替换为目标电脑的实际 UUID。名称相同也请按 ID 区分。没有电脑时返回空数组。
- 顶层 `deviceId` 有值时，列表只返回绑定的电脑。所有操作都可以省略 `deviceId`，也可以传相同的 ID。
  指定其他电脑会被拒绝。
- `connected` 表示此刻可向该电脑发送对话指令。`projects` 表示可查询项目及使用项目筛选。
  离线电脑仍可作为收件箱消息的目标。查询列表不会唤醒电脑。

## 让 Dot 先把 CR 发到收件箱

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{
  "action": "message",
  "deviceId": "DEVICE_ID",
  "cwd": "D:\\Projects\\reviews",
  "requestId": "dot-pr42-review-7",
  "title": "PR #42 · 代码评审",
  "message": "保存前缺少空值检查。请确认超时后重试是否会重复创建记录。"
}
JSON
```

将 `cwd` 换成目标电脑上的本地绝对路径，或删除这一行以沿用默认设置。Windows 路径中的每个反斜杠
在 JSON 里写成 `\\`。成功时返回 `status: "received"`、`messageId`、`requestId` 和 `deviceId`。
传了非空 `cwd` 时，回执也会返回这个目录。该选择只属于这条消息，不会更改 Webhook 设置。
服务端只保存一条共享消息。所有电脑离线时仍可投递，重新上线后可在收件箱中查看。
投递时的电脑是这条消息转发时的默认选择。同一账号的手机、电脑和网页版都能看到消息和提醒。
可选的 `title` 用作收件箱标题。新建对话时同名字段用作对话标题，追加时只传正文和对话 ID 等必要参数。

收件箱正文支持 Markdown。发送方直接在 `message` 中写入链接、标题、列表、引用、代码块或表格即可，例如
`"message": "请核对 [PR #42](https://example.org/pull/42)。\n\n请**重点检查**超时后的重试逻辑。"`。
普通文本会保留换行。正文中的 HTML 按原文显示，只有 HTTP 和 HTTPS 网页链接可以打开，外部图片需点击链接查看。
新建或追加到对话时，编辑框会保留 Markdown 原文。

在手机上，点正文链接可用内置浏览器查看网页。在打开的第一页返回即可回到原消息。
手机网页可从屏幕左边缘向右滑动，Android App 也可以使用系统返回键。

在电脑的收件箱或 **管理 Webhook** 中，拖动两栏之间的分隔线即可调整列表宽度，双击可恢复默认宽度。
点击正文链接会弹出内置浏览器。点 **最小化** 可将预览收至右下角，点击右下角的网页标题即可恢复。
预览未关闭时，点击其他消息中的链接也会在同一窗口新增标签页。关闭窗口会一并关闭这些标签页。

## 从收件箱新建或追加对话

收到消息不会自动启动任务。查看全文后可以直接标为已处理，也可以编辑要发给助手的内容并确认发送。

1. 在 **新建对话** 或 **追加到对话** 中选择一台在线的 **执行电脑**。原电脑离线时可手动改选。
   本次选择只用于这条消息，不会修改 Webhook 的绑定、默认项目或密钥权限。
2. 展开 **项目**，按名称或目录搜索这台电脑上已有的项目。列表显示完整目录，方便区分同名项目。
   在消息原电脑上优先选中发送方指定的 `cwd`，即使后来更改了 Webhook 的默认项目。
   消息未指定项目时，若 Webhook 仍绑定原电脑，则预选当前默认项目。换电脑后需重新选择项目。
3. **新建对话** 可以选还没有对话的项目，或选 **不指定项目** 使用独立工作目录。
   **追加到对话** 只显示所选项目的对话，选 **全部项目** 可在这台电脑上跨项目搜索。
   更换电脑或项目后需要重新选择对话，已编辑的消息会保留。
4. 核对内容后点 **确认发送**。收到回执后，在原消息点 **查看对话** 会打开实际执行的电脑。
   也可以复制对话 ID，或删除收件箱中的副本。

如果发送结果尚未确认，请先在所选电脑上检查对话。服务端会保留这次选择的电脑，防止重试时在另一台电脑上重复执行。

## 列出项目目录

使用同一地址和密钥请求项目列表，包含这台电脑已保存但还没有对话的项目。无需逐条读取对话。

```bash
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{"action":"project.list","deviceId":"DEVICE_ID"}
JSON
```

```json
{
  "deviceId": "00000000-0000-4000-8000-000000000001",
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
`device.list` 和 `project.list` 可以附带 `cwd`。返回的 `cwd` 表示本次请求提供的目录，不表示已验证该目录存在。
`project.list` 仍列出可用项目，不受 `cwd` 或默认项目过滤。项目目录为本地绝对路径，不支持网络共享路径。

## 用同一地址和密钥直接操作对话

目标电脑需要运行支持 Webhook 的 Remote AI 客户端，登录对应账号并能使用 Agent Hub 中的 Codex。
沿用上面的请求头，按需要替换 JSON 正文。例如，要查询上面 Studio PC 的「代码评审」项目，
可以同时传入从 `device.list` 取得的电脑 ID 和从 `project.list` 取得的项目目录。

```json
{
  "action": "conversation.list",
  "deviceId": "00000000-0000-4000-8000-000000000001",
  "cwd": "D:\\Projects\\reviews"
}
```

下表以已固定电脑且沿用默认项目为例。未固定电脑时，每条请求都要传 `deviceId`。成功响应会带上实际使用的 `deviceId`。
传入 `cwd` 只影响这次操作，不会修改默认项目。

- 省略 `cwd` 时，新建、列表、读取、追加和停止对话均使用此 Webhook 的默认项目。列表只返回该目录的对话。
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
调用方不能通过密钥更改绑定设置、管理密钥或代替用户批准权限请求。

## 重试和容量

- 创建和追加必须提供 `requestId`。投递消息时也建议提供。使用 1–64 个英文字母、数字、下划线或连字符。
  为每个新操作生成新 ID，重试时沿用原电脑、ID、操作、项目目录和内容。消息去重依赖收件记录，
  同一个 `requestId` 改用其他项目投递会返回 409 和 `request_conflict`。
  新建和追加会在服务端记录请求对应的电脑，并由该电脑在本地去重。重试时改换电脑会返回 409 和 `request_conflict`。
- 单次请求最多 128 KiB，消息正文最多 64,000 个 UTF-8 字节，标题最多 120 个字符。
  每台电脑最多固定 20 个 Webhook 和接收 500 条消息，每个账号另可创建 20 个未固定的 Webhook。
  已处理的消息仍计入容量。每个 Webhook 每分钟最多 60 次调用，查询设备列表也计入次数。
- 缺少设备 ID、ID 格式错误、与固定电脑不符分别返回 400 和 `device_required`、`invalid_device`、`device_mismatch`。
  设备不存在、不属于此账号或为手机时返回 404 和 `unknown_device`。离线或不可用时不会自动改发到其他电脑。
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

1. 已支持收件箱转发的数据库在备份后执行[消息项目升级脚本][message-project-migration]。
   更早的数据库先按顺序补齐[初始升级][migration]、[共享收件箱升级][account-migration]、
   [执行电脑升级][target-migration]、[收件箱转发升级][forward-migration]。
   空库初始化已包含以上升级。原有密钥、地址、默认项目及历史消息保持有效。
2. 更新 Go 服务和 [Kong 路由][gateway]。新版客户端使用 `GET/POST /api/v1/account/webhooks`，通过账号 JWT 鉴权。
   旧版客户端仍可使用 `GET/POST /api/v1/devices/{deviceId}/webhooks`，仅查看该电脑的记录。
   外部端点 `POST /api/v1/webhooks/{hookId}` 将 Bearer 请求头原样交给 Go 验证 Webhook 密钥。
   服务器只保存密钥摘要。对外启用 HTTPS 和 WSS。明文连接仅用于本机回环测试。
3. 全部服务实例更新后，再更新电脑客户端、手机 App 和网页版。管理接口的 `hooks` 保留原格式，
   新增 `unboundHooks` 返回未固定的 Webhook，旧客户端仍能打开共享收件箱和管理已固定的 Webhook。
   未返回 `unboundHooks` 时，客户端继续使用固定电脑，不显示查询设备或修改绑定的功能。
   账号接口返回 `requestTargets: true` 后，所有对外请求都可以带 `deviceId` 和 `cwd`。
   旧服务器未声明支持时，示例仍注明实际电脑和默认项目，只在对话请求里传 `cwd`。
   旧版 `device.list` 不传 `deviceId`，未支持设备选择的服务器也不传此字段。
   仅当账号接口返回 `forwardTargets: true` 时，收件箱才允许改选电脑和按项目筛选对话。
   旧服务器继续使用 `conversations` 和 `forward`，在原电脑上新建或追加。新操作失败时不会自动改用旧操作。
   旧服务器缺少账号接口时，页面提示升级，不会混用不同范围的收件箱。
   新版 PC 在 `/device-switch` 声明 `webhooks-v1` 和 `webhooks-account-v1`，手机 App 和网页版订阅后者。
   新消息触发 `webhook-message`，其他更改触发 `webhook-changed`。旧版 PC 仅收到自己原有的投递提醒。
4. 多实例部署可用共享 Redis 转发刷新通知。通知不包含正文、密钥或项目目录。
   对话和项目指令沿用现有实时连接，请将管理、外部调用和目标电脑的连接路由到同一控制服务实例。
   电脑不在线时，收件、查看和处理消息仍可用。

登录后的账号管理接口继续使用 `POST /api/v1/account/webhooks`，需要账号 JWT。以下操作只供账号本人管理，
Webhook 密钥不能调用。原来的 `create` 和 `setProject` 仍可使用。

| 操作 | 管理请求 |
| --- | --- |
| 固定到电脑，可选默认项目 | `{"action":"create","name":"Dot","deviceId":"DEVICE_ID","cwd":"/work/reviews"}` |
| 允许调用方逐次指定电脑 | `{"action":"createUnbound","name":"Dot"}` |
| 设置或更换电脑，省略目录会清除旧项目 | `{"action":"setTarget","id":"HOOK_ID","deviceId":"DEVICE_ID"}` |
| 解除绑定并清除默认项目 | `{"action":"clearTarget","id":"HOOK_ID"}` |
| 查询所选电脑的项目 | `{"action":"projects","deviceId":"DEVICE_ID","search":"reviews"}` |
| 查询可追加的对话 | `{"action":"targetConversations","id":"MESSAGE_ID","deviceId":"DEVICE_ID","cwd":"/work/reviews"}` |
| 新建对话 | `{"action":"forwardTo","id":"MESSAGE_ID","deviceId":"DEVICE_ID","cwd":"/work/reviews","message":"核对评审建议"}` |
| 追加到对话 | `{"action":"forwardTo","id":"MESSAGE_ID","deviceId":"DEVICE_ID","cwd":"/work/reviews","threadId":"THREAD_ID","message":"再检查重试逻辑"}` |

`MESSAGE_ID` 是收件回执的 `messageId`。`targetConversations` 和 `forwardTo` 都要求提供 `deviceId` 和字符串 `cwd`。
传 `"cwd":""` 可明确取消本次项目限制。查询支持 `search` 和 `cursor`，响应带回所选电脑和目录。
转发成功后，收件列表和 `open` 返回的 `deviceId` 用于打开对话，外部投递回执仍保留最初的电脑。
尚未确认结果的转发会带有 `forwardDeviceId`，切换到另一台电脑重发将返回 409 和 `request_conflict`。

[migration]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/sql/20261227-webhooks.sql
[account-migration]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/sql/20261228-account-webhooks.sql
[target-migration]: https://github.com/piperhex/remoteai-admin/blob/8ba3bdbf78e6e77d5964281fa17d5ce6257b55e3/sql/20261228-webhook-targets.sql
[forward-migration]: https://github.com/piperhex/remoteai-admin/blob/cceca2c33100652e504eaea95af05c44a247fcb3/sql/20261228-webhook-forwarding.sql
[message-project-migration]: https://github.com/piperhex/remoteai-admin/blob/5c97064d9d0742373fcfbb883e4bc15723df50e2/sql/20261229-webhook-message-project.sql
[gateway]: https://github.com/piperhex/remoteai-admin/blob/76757f27b33f320a1d3cdc9610b0682d2daf09c3/kong/existing-kong.example.yml
