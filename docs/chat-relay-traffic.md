# 聊天中继流量与额度

点击电脑标题栏的连接状态，可查看各设备的连接方式、转发量和账号本月剩余额度。
管理员在「聊天流量」中按月份、用户查看明细并调整额度。

- 服务器按成功转发的双向消息计量。每条消息只计算一次，包含加密内容和消息封装。
- P2P 直连的数据不计入中继流量。备用中继连接的加密保活仍会计入。
- 同一用户的全部设备共用月额度，按北京时间每月 1 日零点开始新周期。重连不会重置额度。
- `-1` 表示不限量，`0` 停止中继转发，正数为每月字节上限。剩余额度不足时拒绝转发整条消息。
  增加额度后可继续使用。降低额度会保留已用量。

## 管理接口

查看需要 `admin.chat-traffic.read`，修改需要 `admin.chat-traffic.manage`。

| 请求 | 用途 |
| --- | --- |
| `GET /admin/api/chat-traffic/users` | 按 `month`、`search`、`page` 和 `pageSize` 查询 |
| `GET /admin/api/chat-traffic/users/:id` | 查看指定用户的月度明细 |
| `PATCH /admin/api/chat-traffic/users/:id/limit` | 设置 `monthlyLimitBytes` 并写入审计记录 |
