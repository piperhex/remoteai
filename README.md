# Remote AI

简体中文 · [English](README_EN.md) · [Русский](README_RU.md)

[下载客户端](https://github.com/piperhex/remoteai/releases) · [官网](https://piperhex.github.io/remoteai/) · [网页版](https://codex.onepiper.cloud/web/)

Remote AI 是一个 AI 编程工作台。你可以在 Agent Hub 中用 Codex、Claude 或 Gemini 处理项目，
查看命令输出和文件改动，也可以从手机或浏览器继续电脑上的任务。

## 快速开始

1. 安装并打开桌面端，按首页提示安装 Codex，选择账号或配置模型服务商。
2. 在 **Agent Hub** 选择项目文件夹，输入任务。执行过程中可查看进度、确认权限和检查改动。
3. 需要远程使用时，保持电脑在线并运行 Remote AI。在手机或网页版登录同一云端账号，选择这台电脑。

![Agent Hub 中的 Codex 新对话界面](docs/assets/codex-switch-codex-gui.png)

<details>
<summary>查看更多截图</summary>

| 插件市场 | 内置浏览器 |
| :---: | :---: |
| ![插件市场](docs/assets/codex-switch-skills.png) | ![内置浏览器](docs/assets/remoteai-browser.png) |

| 账号管理 | 第三方模型 |
| :---: | :---: |
| ![账号管理](docs/assets/codex-switch-dashboard.png) | ![第三方模型](docs/assets/codex-switch-providers.png) |

| Codex 主题 | 发现 |
| :---: | :---: |
| ![Codex 主题](docs/assets/codex-switch-dream-skin.png) | ![发现](docs/assets/remoteai-discovery.png) |

| 会话管理 | Token 汇总 |
| :---: | :---: |
| ![会话管理](docs/assets/codex-switch-conversations.png) | ![Token 汇总](docs/assets/codex-switch-token-usage.png) |

| 双重验证 | 下载管理 |
| :---: | :---: |
| ![双重验证](docs/assets/codex-switch-two-factor.png) | ![下载管理](docs/assets/remoteai-downloads.png) |

| 悬浮用量球 | 桌面宠物 |
| :---: | :---: |
| <img src="docs/assets/codex-switch-floating-usage.png" alt="悬浮用量球" width="98"> <img src="docs/assets/codex-switch-floating-usage-expanded.png" alt="悬浮用量球" width="220"> | ![桌面宠物](docs/assets/remoteai-pet.png) |

</details>

## 使用与数据

- **账号与模型**　可导入 `auth.json`、切换账号、查看额度和 [Token 费用](docs/token-cost-presets.md)。外部 Codex 接入第三方模型时需启动本地代理，默认地址为 `127.0.0.1:15722`。
- **远程访问**　[手机聊天](docs/mobile-chat.md)和[远程桌面](docs/remote-desktop.md)连接到选定的电脑。也可以在电脑上[启动本地网页服务](docs/hosted-web.md)。网页访问密钥拥有管理权限，调用模型请使用单独的代理 API Key。
- **自动化**　[电脑助手](docs/computer-use-plugin.md)可以操作桌面应用。[Webhook](docs/webhooks.md) 可以接收评审结果和控制对话，请只把密钥交给可信应用。

`.cs` 备份包含账号和服务商凭据。开启云同步后，完整凭据会发送至配置的服务器。请妥善保管备份，只连接可信服务器。

## 从源码运行

安装 Node.js 22.3 或更高版本、npm、Rust 和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)，在仓库根目录执行以下命令。

```sh
git submodule update --init shared packages/i18n
npm ci
npm run dev:app
```

`npm run dev` 使用演示数据启动浏览器预览。`npm run build:app` 构建桌面安装包。

[Agent Hub 使用指南](docs/codex-gui.md) · [Linux 安装](docs/linux.md) · [架构与数据流](docs/architecture.md) · [开发与构建](docs/development.md) · [贡献指南](CONTRIBUTING.md)

## 许可

Remote AI 采用 [Apache License 2.0](LICENSE)。本项目由第三方独立开发，与 OpenAI 无隶属或官方合作关系。
