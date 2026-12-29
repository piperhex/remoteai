# Linux 安装与使用

从 [Releases](https://github.com/piperhex/remoteai/releases) 下载 Linux x64 安装包。
以下命令以 Ubuntu 24.04 为例。请替换为实际下载的文件名。源码构建见[开发指南](development.md)。

```bash
sudo apt update
sudo apt install "./codex-switch.deb"
csw
```

使用 AppImage 时，先运行 `chmod +x "./CodexSwitch.AppImage"`，再运行 `./CodexSwitch.AppImage`。
首次连接电脑时，请在 Linux 图形会话中按提示创建或解锁系统密钥环。

## 无桌面服务器

以日常使用的普通用户运行。无界面模式仍需要图形运行环境，纯命令行服务器可用 Xvfb。

```bash
sudo apt install xvfb xauth dbus-x11 xdg-utils
xvfb-run -a dbus-run-session -- csw --headless --port=18080
```

`--headless` 必须同时指定 `--port`。端口只对本次运行生效，默认监听 `127.0.0.1`。
要从另一台电脑访问，在那台电脑上启动 SSH 隧道，保持连接并打开 `http://127.0.0.1:18080`。

```bash
ssh -N -L 18080:127.0.0.1:18080 ubuntu@SERVER_IP
```

如需在局域网共享管理界面，参阅[网页访问与 HTTPS](hosted-web.md)。
网页访问密钥拥有管理权限。只调用模型时，请给设备单独分配代理 API Key。

## 可选的 systemd 服务

先退出手动启动的实例。将以下内容保存为 `/etc/systemd/system/codex-switch.service`，
把用户、组和家目录改为实际值。此示例使用 `.deb` 安装的可执行文件。

```ini
[Unit]
Description=Remote AI web interface
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/home/ubuntu
Environment=HOME=/home/ubuntu
Environment=XDG_RUNTIME_DIR=/run/codex-switch
RuntimeDirectory=codex-switch
RuntimeDirectoryMode=0700
ExecStart=/usr/bin/xvfb-run -a /usr/bin/dbus-run-session -- /usr/bin/csw --headless --port=18080
Restart=on-failure
RestartSec=5
LimitCORE=0

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now codex-switch.service
systemctl status codex-switch.service --no-pager
```

启动失败时，用 `journalctl -u codex-switch.service -n 100 --no-pager` 查看日志，并确认端口可用。
升级前请停止服务，备份应用数据目录（默认 `~/.local/share/dev.codex.switch`）和所有 Codex Home。
