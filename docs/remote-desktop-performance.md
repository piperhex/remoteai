# Windows 远程桌面视频性能回归

2026-12-12 在同一台 Windows 电脑上使用合成图像和音调测试。下面区分真实解码、真实回环传输、
有控制变量的组件对照和反馈仿真。所有数值均为本地样本。没有使用真实用户、生产服务、屏幕采集或麦克风。
公网两机的冻结原因、实际显示器扫描时间和鼠标输入到另一台机器画面变化的完整延迟仍待实测。

## 解码和呈现

用 Playwright 自带 Chromium 153.0.8010.12 的 WebCodecs 解码 H.264。以父仓库 `3e227759f`
的 nativeRtc 源码为对照，使用同一个浏览器和相同的 1080p 滚动图案与移动窗口。
先建立关键帧参考，再把前 N 个差分帧一次交付，余下的逐帧发送，共 45 个差分帧。
记录浏览器合成器的 `presentedFrames` 增量。无输出时，最长停顿只算到活动观察期结束，是下界。

| 首批帧数 | 呈现帧数，旧 → 新 | 最长活动停顿，毫秒 | 超过 250 毫秒的次数 |
| --- | --- | --- | --- |
| 6 | 0 → 45 | 643.8 → 18.8 | 1 → 0 |
| 10 | 0 → 45 | 565.0 → 18.8 | 1 → 0 |
| 20 | 0 → 45 | 635.4 → 18.1 | 1 → 0 |
| 32 | 0 → 45 | 282.7 → 17.3 | 1 → 0 |
| 持续滚动和移动窗口 | 179 → 179 | 34.8 → 26.6 | 0 → 0 |

- 连续场景按 60 fps 投送约 3 秒，含 100 毫秒尾部观察期的平均呈现率为 57.7 → 58.0 fps。
  突发压缩了投送时间，不能把排空时的瞬时速率解释为持续帧率。
- 1080p 首个独立帧在旧版的 100 毫秒窗口内均未出现，新版为 8.9–25.2 毫秒。
  恢复参考链、停发 500 毫秒后再投一帧，新版到呈现回调耗时 1.1–2.3 毫秒。此处输入已完成组帧。
- 640×360 和 2560×1440 的 6、10、20、32 帧突发也均从 0/45 恢复到 45/45。
  三种分辨率的新版均无解码重置或超过 250 毫秒的停顿。
- 在桌面 Rust 依赖锁下单测 28 KB 差分帧末包到交付，原 SampleBuilder 等到 2 秒后的下一包。
  H.264 从 2.00095 秒变为 63.3 微秒，HEVC 从 2.00097 秒变为 56.1 微秒。
  新组帧器在序号与分片完整时直接交付，遇到缺口最多等待 100 毫秒，丢弃损坏画面并触发恢复。

## 真实 WebRTC 回环和强制 TURN

两个 Windows WebRTC 端点使用 DTLS、SRTP 和 SCTP，单次发送 360 个合成视频访问单元和 60 个控制回声请求。
按 8 Mbps、60 fps 生成负载，每 120 帧插入约 100 KB 的大帧。单元内的时间戳用于测量发出到
Rust 收到组帧结果的时间。传输对照不解码画面。双方都使用新版组帧器，旧列关闭发包节奏控制并逐包计量，
新列启用发包节奏控制和批量计量。两种计量方式均使用当前 Go 中继及断流处理。

| 链路 | 接收 fps，旧 → 新 | 交付 P95，毫秒 | 最长交付间隔，毫秒 | 控制往返 P95，毫秒 |
| --- | --- | --- | --- | --- |
| 直连 | 58.8 → 58.5 | 4.1 → 4.2 | 30.2 → 41.6 | 3.4 → 3.2 |
| TURN UDP | 57.6 → 58.6 | 16.4 → 8.3 | 166.1 → 39.7 | 21.4 → 5.8 |
| TURN TCP | 58.7 → 58.4 | 13.3 → 8.9 | 39.9 → 43.5 | 8.9 → 4.8 |
| TURN TLS | 58.7 → 58.5 | 13.4 → 9.1 | 44.1 → 38.6 | 8.2 → 5.2 |

所有组均收到 360/360 帧和 60/60 个回包，超过 250 毫秒的间隔为零。程序断言双方选中的 ICE 候选
均为 Host 或均为 Relay。大帧主动分散发送增加了低负载直连和该次 TCP 的最大间隔。
普通不超过 28,800 字节的帧没有额外定时等待。单次最大值受机器负载影响。

另在 Windows Tauri 测试窗口运行实际播放器和音频解码器。用预编码 1920×1080、60 fps、8 Mbps
图案和 Opus 音调，预热 75 帧后测量 5 秒。下表为新版独立验收，每格依次为 H.264 / HEVC。

| 链路 | 实际呈现 fps | 最长活动停顿，毫秒 | 超过 250 毫秒的次数 | 浏览器累计呈现丢帧 |
| --- | --- | --- | --- | --- |
| 直连 | 60.16 / 59.95 | 29.9 / 32.1 | 0 / 0 | 2 / 5 |
| TURN UDP | 59.94 / 59.97 | 32.4 / 32.3 | 0 / 0 | 6 / 5 |
| TURN TCP | 59.95 / 59.93 | 38.6 / 42.0 | 0 / 0 | 6 / 5 |
| TURN TLS | 59.93 / 59.94 | 33.5 / 46.6 | 0 / 0 | 5 / 5 |

八组均有一个有效音轨，解码重置为零。丢帧计数含预热，取自浏览器的播放质量统计。
TCP 和 TLS 使用既有本地 UDP 转接，窗口可能显示 UDP 中继。实际外层传输由唯一允许的 TURN URI、
监听端口和临时证书约束。截图中的键盘和剪贴板提示源于测试端没有声明这些能力。

## 拥塞和丢包

- 发送端仿真使用 2560 宽、60 fps、12 Mbps 上限。对比此前 `cc71dd169` 的同参数记录，
  每 2 秒报告一次 8% 丢包时首次保护从 6 秒提前到 4 秒。活动画面实发 6 Mbps、可用 4 Mbps 时，
  旧版 30 秒内没有降档，新版在第 4 秒调至 3.6 Mbps、50 fps。随后每秒一份健康报告，
  18 份后逐步恢复 12 Mbps、60 fps。以上均为仿真时间。
- 连续两个 500 毫秒窗口出现写阻塞或明显重传压力即可保护。两帧各阻塞 210 毫秒也能触发。
  单次静止刷新、低流量、重复反馈不会单凭低可用带宽触发。手动分辨率保持，手动帧率作为上限。
- 真实本机 WebRTC 丢失 1 个 Opus 包，视频 PLI 为零。制造视频缺片并丢失第一次恢复响应，
  收到 2 个针对视频 SSRC 的 PLI、合并 8 次请求，完整关键帧到达后停止。重传按序号、
  年龄和字节预算限制，音频、控制和 RTCP 不经过视频发包定时器。

## 计量边界

本地 Go 网关连接隔离的 coturn、Redis 7.4.7 和 PostgreSQL 16。传输对照核对 77,517,301 字节，
最终 WebView2 运行核对 87,953,659 字节。两次均先核对已结算和开放额度的确认值、
待确认值，再重复执行恢复并核对月账。最终两次均无不确定写入。
早期一次关流后总账断言失败，当时没有记录分项，无法唯一归因。针对断流增加了写入前退款、
结算等待与单独的断连、部分写入和恢复测试。已经进入写入且结果不确定的包仍按原策略保守恢复。

单独在存储调用增加 2 毫秒的 UDP 对照中，每 16 毫秒发送 20 个 1200 字节包，共 600 包。
两轮 P95 从 2223.6 / 2220.7 毫秒降至 9.9 / 14.8 毫秒。单向计量吞吐从约 2 提高到约 22 Mbps。
同一账号双向合计约 21–22 Mbps，仍低于两路同时满载所需的 24 Mbps。
详见 [Go 计量测试及限制](../apps/admin/internal/mediarelay/METERING.md)。

## 诊断口径

接收端在现有统计采样中提供 `videoReceiver` 数值和关键帧等待标志。依次查看收包、
组帧和丢弃、PLI、IPC 队龄、解码积压与重置、输出写入和实际呈现。
`videoSender` 提供视频包、重传请求和执行次数、写入与整帧峰值时间及可用的 RTT。
未增加屏幕内容、用户文字、地址或设备标识的采集。保留原界面帧率语义。

`presentedFps` 来源为浏览器合成器提交数。页面隐藏时暂停，只有持续收到视频输入才累计
`activeFreezeCount` 和 `maxActiveGapMs`。静止后单帧刷新不会计入冻结。
完全没有输入时需对照发送、网络和组帧计数判断，无法仅凭呈现区分静止与断流。
浏览器原生 RTC 和 React Native 缺少对应信号时，部分指标留空。

## 复现

从父仓库根目录运行，先准备 shared、i18n、admin 子模块及项目依赖。需要 Windows、
FFmpeg、Playwright 自带 Chromium、Rust、Go、Docker Desktop Linux 容器和 WebView2。
脚本仅读取历史源码，无需切换分支。禁止在生产存储运行计量夹具。

```powershell
node apps/desktop/scripts/benchmark-desktop-video.mjs 3e227759f 1920x1080
node apps/desktop/scripts/benchmark-desktop-video.mjs 3e227759f 640x360
node apps/desktop/scripts/benchmark-desktop-video.mjs 3e227759f 2560x1440
$manifest = 'apps/desktop/src-tauri/Cargo.toml'
$env:CARGO_PROFILE_TEST_DEBUG = '0'
$env:CARGO_PROFILE_DEV_DEBUG = '0'
cargo test --locked --manifest-path $manifest --test codex_switch_lib_tests -- native_rtc:: remote_desktop::
cargo test --locked --manifest-path $manifest --test codex_switch_lib_tests -- compare_last_change --ignored --nocapture
cargo test --locked --manifest-path $manifest --test codex_switch_lib_tests -- tests::delivery audio_gap --nocapture
cargo test --locked --manifest-path apps/desktop/scripts/native-rtc-benchmark/Cargo.toml
node apps/desktop/scripts/native-rtc-benchmark/relay.mjs
```

两个中继测试依次运行，均独占本机 33479–33482 端口。每次自动生成测试凭据和证书，
创建独立容器并在结束后清理。WebView2 需要在另一终端从 `apps/desktop` 启动 Vite。

```powershell
node ../../node_modules/vite/bin/vite.js --config scripts/vite.native-rtc.config.ts `
  --host 127.0.0.1 --port 18787 --strictPort
```

回到已编译测试目标的父仓库终端执行下面的命令。

```powershell
$env:NATIVE_RTC_FIXTURES = Join-Path (Get-Location) '.artifacts/desktop-perf/fixtures'
node apps/desktop/scripts/create-native-rtc-fixtures.mjs $env:NATIVE_RTC_FIXTURES 1920x1080 60 8000000
$test = Get-ChildItem apps/desktop/src-tauri/target/debug/deps/codex_switch_lib_tests*.exe |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
node apps/desktop/scripts/native-rtc-benchmark/relay.mjs $test.FullName
```

播放截图和 JSON 位于 `.codex-tmp/native-rtc/video-track/1920x1080-60fps/{direct,udp,tcp,tls}/`。
结束后停止该测试 Vite。桌面本地与托管远程的混合批次测试在 `nativeRtc/mediaBurst.test.ts`，
托管通道使用模拟接口。Web 的三种视口由 `test:remote-desktop:e2e` 覆盖。
后续的 [Windows 到 Android 真机测试](android-desktop-performance.md) 另列直连和中继结果。
macOS 和 Linux 桌面仍未进行真实播放验收。
