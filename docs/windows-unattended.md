# Windows 无人值守远程桌面

Windows x64 安装包提供可选服务，允许授权设备在桌面应用离线时连接[远程桌面](remote-desktop.md)。
聊天、账号和项目功能仍需要电脑用户登录并运行 Remote AI。

## 启用

1. 自建服务按[后端部署指南](https://github.com/piperhex/remoteai-admin/blob/main/DEPLOYMENT.md)完成数据库迁移，
   更新 Go 服务和网关。使用 HTTPS 和 WSS，开启 `DESKTOP_SERVICE_ENABLED=true`。
2. 在电脑上[安装客户端](windows-installers.md)，登录要绑定的云端账号。
   在「远程桌面权限」中选择「启用无人值守」，确认 Windows 管理员提示。
3. 在手机或网页版登录同一账号，选择目标电脑，检查观看、输入和剪贴板权限。
   在测试设备上分别确认锁屏、注销和重启后的访问权限，以及撤销授权后能否阻止再次连接。

## 停用和撤销

`CodexSwitchRemoteDesktop` 服务以 LocalSystem 身份运行，绑定启用时的云端账号和 Windows 用户。
**退出应用、退出账号或卸载主程序都不会自动停用服务。**

更换账号或卸载主程序前，在电脑上选择「停用并卸载」。如果无法操作电脑，
在手机或网页版的设备菜单选择「撤销无人值守授权」，之后再到电脑上卸载服务。
