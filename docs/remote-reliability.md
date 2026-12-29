# 远程设备身份与通知

首次连接时，客户端记录电脑的签名身份。后续连接如果签名缺失或密钥变化，客户端会拒绝连接。
重新登记前，请在可信渠道核对电脑设置中显示的完整指纹。自建服务需支持签名字段。

## iOS 推送配置

1. 在 Expo 创建项目，配置 Apple App ID 和 APNs 凭据。在原生构建环境设置
   `EXPO_PUBLIC_EAS_PROJECT_ID` 和 `IOS_BUNDLE_IDENTIFIER`。
2. 按[后端部署指南](https://github.com/piperhex/remoteai-admin/blob/main/DEPLOYMENT.md)应用
   `sql/20260928-chat-push.sql` 并更新服务，设置 `CHAT_PUSH_ENABLED=true`。
   使用 Expo 令牌保护时，只在服务器配置 `EXPO_PUSH_ACCESS_TOKEN`。
3. 构建并签名 iOS 应用，在设备上允许通知。检查前台、后台、退出登录和撤销权限时的行为。

推送通知用于任务完成、失败、审批和补充问题。中继接收事件类型与路由标识，不接收聊天正文或文件内容。
未配置远程推送时仍可使用本地通知。
