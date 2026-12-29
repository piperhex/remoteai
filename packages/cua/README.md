# Remote AI CUA

Remote AI 的 CUA 子包独立构建并发布到
[`piperhex/remoteai` Releases](https://github.com/piperhex/remoteai/releases)。
发布标签为 `cua-v<版本>`，不占用 Remote AI 主程序的 Latest Release。

`package.json` 定义子包版本，`upstream.json` 固定上游提交、Rust 工具链及原始包 SHA-256。
`vendor/` 直接保存驱动及构建依赖源码，随 Remote AI 的普通 Git 提交和推送分发，无需初始化子模块。
包含上游 `libs/cua-driver`、`libs/cua`、`libs/images` 及许可文件，并已合入
`patches/windows-native-launch.patch` 中的兼容修复。CI 从此目录构建，不再克隆上游源码。
`source-lock.json` 记录入库文件的校验值，上游来源由 `upstream.json` 保留。
这是二进制发布子包，不发布到 npm，也不加入应用前端的构建依赖。

## 平台要求

Windows 的 `launch_app` 只允许用标准用户令牌启动应用。关闭 UAC 的电脑如果无法通过 SAFER
降权，驱动会为原生应用创建受限令牌并重新校验，失败时拒绝启动。隔离浏览器仍依赖 SAFER。

Windows 包重建 CLI 和 SDK DLL，使用固定 SHA-256 校验下载内容。其他辅助程序以及 macOS
通用包保留上游发布的原始文件和签名。

## 构建和发布

需要 Node.js 20 及以上、Git、tar；Windows 还需要 Rust、Visual C++ Build Tools 和 Spectre 库。

```powershell
node packages/cua/scripts/test.mjs
node packages/cua/scripts/prepare.mjs
powershell -File packages/cua/scripts/install-spectre.ps1
node packages/cua/scripts/build.mjs windows-x86_64
```

`build.mjs` 也接受 `windows-arm64`、`darwin-universal`。
输出位于 `.codex-tmp/cua-release`，下载缓存位于 `.codex-tmp/cua-downloads`，不提交构建产物。
`prepare.mjs` 只校验仓库内源码，不下载、不改写源码；下载辅助运行时仍会验证固定哈希，
构建使用 `cargo --locked`。

修改源码后先检查差异，将新增文件加入 Git，再运行 `node packages/cua/scripts/prepare.mjs --record`，
将更新后的 `source-lock.json` 与源码一起提交。该清单用于发现漏提交、字节变化或构建目录混入。
升级上游时同时更新 `upstream.json`、源码和补丁记录，保留原始许可及第三方声明。

`node packages/cua/scripts/smoke.mjs <解压后的程序路径>` 验证标准权限模式下的 MCP 协议及工具发现。
Windows 设置 `CUA_NATIVE_LAUNCH_TEST=1` 后，还会分别通过直接启动和 Shell 启动字符映射表，
检查子进程令牌及窗口快照，最后清理测试创建的进程。CI 在两种 Windows 架构上执行这项测试。
[发布工作流](../../.github/workflows/cua-release.yml)在相关 PR 和 `master` 推送时验证构建。
更新源码或打包方式时递增 `remoteai.N`，推送对应的 `cua-v*` 标签，或手动运行工作流并勾选 `publish`。
全部平台通过后，发布包附带 `manifest.json`、`SHA256SUMS` 和开源许可。
已有标签必须指向构建提交，已发布的版本不可覆盖。

发布完成后，将桌面端 `computer_use` 的版本及 SHA-256 更新为 Release 的实际值。
下载地址使用固定子包标签。已有启用的用户随 Remote AI 升级自动迁移到该版本；
用户主动停用或卸载的状态继续保留。不要查询仓库级 `releases/latest` 来选取 CUA 版本。

## 来源

上游：[trycua/cua](https://github.com/trycua/cua)，MIT 许可（见 `LICENSE.upstream`）。
上游应用降权实现：[PR #4282](https://github.com/trycua/cua/pull/4282)。
Remote AI 修改以本子包的提交和补丁记录为准，不代表上游官方发行版。
