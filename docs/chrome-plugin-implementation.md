# Chrome 浏览器助手

1. 在电脑的插件市场选择要使用的 Codex Home，打开浏览器助手的「安装与连接」。
2. 前往 [Chrome 应用商店](https://chromewebstore.google.com/detail/codex-switch-%E6%B5%8F%E8%A7%88%E5%99%A8%E5%8A%A9%E6%89%8B/ocngjhjonejkndmlkjmbgjdlghkdhpjj)
   安装扩展。打开扩展侧栏，确认当前浏览器已连接。
3. 在同一 Codex Home 下发送任务。使用多个 Chrome 配置文件时，可以在侧栏为它们分别命名。

## 授权与暂停

Chrome 和扩展都需要允许访问目标网站。扩展默认允许 HTTP 和 HTTPS 网站。
需要逐站确认时，在侧栏的浏览器设置中关闭「允许全部网站」。拒绝、关闭或等到授权请求过期都会阻止访问。

侧栏可暂停控制、撤销网站授权或重新连接。暂停或撤销授权会取消待处理的操作。
如果没有明确指定已打开的页面，助手通常在单独的标签页组中工作。
执行登录、付款和提交表单等操作前，请核对网站和操作内容。详见[隐私说明](chrome-extension-privacy.md)。

## 连接排查

- 检查 Chrome 当前配置文件、网站权限、暂停状态和插件市场所选的 Codex Home。
- 扩展通过 Chrome Native Messaging 启动本机连接程序，连接程序与 MCP 服务通过本机回环地址通信。
  每个 Codex Home 有独立的凭据。修改设置后，在原对话中重新发送任务前先核对上次操作的结果。
- 插件停用后需手动重新启用。安装不完整时，可从插件市场修复。
