# Windows 到 Android 远程桌面真机回归

2026-12-12 在一台 Android 15、内屏 120 Hz 的手机上测试。使用独立测试应用、
react-native-webrtc 124.0.8、RTCView 和 Windows 生产代码中的 WebRTC Peer、RTCP 处理、
重传、发包调度和码率控制器。视频为 FFmpeg 预编码的合成动态图。码率变化时选择每帧预算
最接近的预编码档位，从 IDR 开始。没有采集用户屏幕、音频或连接正式会话。

## 口径

- 直连为 Windows 有线局域网到手机 Wi-Fi 的 host/host UDP。ADB 只传递本地测试信令和统计。
- 强制中继为 relay/relay，手机通过 USB 的 ADB reverse 使用本机隔离的 TURN TCP 入口，
  包含真实的加密媒体、Go 计量、coturn、Redis 和 PostgreSQL。这组不测公网或无线链路。
- 手机每秒读取 WebRTC 统计。解码率取有解码输出的第三个样本至末样本的累计差值。
  呈现率按 Android SurfaceFlinger 独立视频层实际呈现时间去重，忽略首帧后 1.5 秒预热。
  统计中相邻呈现时间差大于 250 毫秒计一次停顿。首帧前等待和最后一帧后的停顿另计。
  首次解码样本相对第一个 answer 到达计时，精度受一秒采样周期限制。无画面时不计算帧间停顿。
- 发送端以约 500 毫秒的窗口记录目标与实发码率、帧率、视频反馈对应的发送时间和未确认字节数。
  该时间差包括反馈回程，不能换算为端到端显示延迟。实发码率按压缩帧长度计算，不含传输头。
- 夹具用本地信令替代账号、桌面设置 RPC 和重连调度。Android 调用产品中的
  `DesktopDecoderRecovery` 判定和选择兼容画质，设置通过夹具交给 Windows 切换测试码流。
  正式应用的设置串行化、自动重连和保留偏好另有单元测试。没有覆盖实际屏幕捕获、
  硬件编码器实时重配置或用户安装包的厂商调度策略。

## 手机 Wi-Fi 直连

手动指定 1080p、120 fps 和 8 Mbps 目标，允许根据网络反馈控制实际码率。每轮在
首次观察到解码后继续采样约 18 秒。对照组用父仓库 `4fd7d8384` 的速率控制算法，
测量代码和手机相同。表中丢包为手机末次统计的视频丢包数，待确认量按十进制 KB 计算。

| H.264 输入和版本 | 呈现 fps | 最长停顿 ms | 超过 250 ms | 丢包 | 待确认峰值 KB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 单切片，对照 1 | 45.05 | 1319.29 | 5 | 0 | 959.13 |
| 单切片，对照 2 | 45.71 | 1286.31 | 5 | 0 | 934.87 |
| 单切片，对照 3 | 45.95 | 1327.75 | 4 | 0 | 949.80 |
| 单切片，修复后 1 | 112.40 | 98.95 | 0 | 0 | 168.52 |
| 单切片，修复后 2 | 114.96 | 140.48 | 0 | 0 | 59.24 |
| 单切片，修复后 3 | 115.25 | 90.66 | 0 | 0 | 107.29 |
| 多切片，对照 | 45.43 | 6640.45 | 1 | 4610 | 1426.21 |
| 多切片，仅启动保护 | 54.37 | 1830.32 | 4 | 1130 | 171.83 |
| 多切片，含合包和升档保护 | 85.39 | 99.04 | 0 | 0 | 93.27 |

单切片对照的收包反馈滞后峰值为 3.45–3.56 秒，即使没有丢包也会停画。
新版在高流量启动时先控制发送量，根据视频接收报告中的序号判断积压增长，
只在收到新的健康反馈时逐步提高码率。末段约 5 秒实发 119.87–120.02 fps、
1.30–1.71 Mbps，画质可能随降码率下降。结果不代表始终能以 8 Mbps 持续显示 120 fps。
多切片场景还会按 [RFC 6184 §5.7.1](https://www.rfc-editor.org/rfc/rfc6184#section-5.7.1)
合并同一帧中的小切片，减少包数。最终一轮多切片收到 7,070 包，末段实发 109.90 fps、1.60 Mbps。

中间版本的单切片 `proof2` 仍有两次超过 250 毫秒的停顿，最长 346.23 毫秒，
随后补充了升档过载时的即时保护。合包后的三个中间版本多切片结果为 78.25–85.84 fps，
最长间隔 65.99–115.46 毫秒。早期一次采样选中了上轮遗留的图层，未取得有效呈现数据，
已排除启动前存在的图层并重测。表中修复后结果均来自最后一次编译的版本。

同版本直连请求 1440p120 时，3.06 秒请求限制分辨率，7.08 秒重连，
10.53 秒首次采样到解码输出。最终为 1080p，解码 117.10 fps，呈现 116.22 fps，
最长间隔 74.18 毫秒，无超过 250 毫秒的帧间停顿。该等待时间包含失败检测和重新连接。

## 硬解码器启动

独立探针使用 `c2.qti.avc.decoder`、Surface、AVC MIME 和尺寸，不向解码器提交任何帧。
正序、逆序各执行一次，每次结束释放资源。尽管系统声明支持这四个尺寸，两次实测均为
1920×1080 和 2048×1152 启动成功，2304×1296 和 2560×1440 在 `MediaCodec.start` 返回
[1100，无法分配所需资源](https://developer.android.com/reference/android/media/MediaCodec.CodecException#ERROR_INSUFFICIENT_RESOURCE)。
这说明当时资源条件下，失败早于输入码流，无法据此断定设备的永久上限。测试未关闭其他应用或释放其资源。
兼容策略只在 Android 观看期间生效，出现持续解码故障时请求 1080p 上限，保留手动帧率及本地偏好。
若切换码流后仍无输出，允许发起一次额外的重连。下次打开重新使用原设置。

### 真实手机，隔离 TURN TCP

| 请求 | 最终输出 | 解码 fps | 呈现 fps | 最长停顿 ms | 超过 250 ms | 首次解码样本 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 1440p60，无恢复 | 无 | 0 | 0 | 无画面 | 无画面 | 13 秒内无 |
| 1440p60，自动恢复 | 1080p | 59.73 | 59.61 | 57.71 | 0 | 11.52 秒 |
| 1440p120，无恢复 | 无 | 0 | 0 | 无画面 | 无画面 | 13 秒内无 |
| 1440p120，自动恢复 | 1080p | 118.02 | 118.06 | 41.36 | 0 | 11.46 秒 |
| 直接请求 1080p120 | 1080p | 118.55 | 118.45 | 49.44 | 0 | 3.04 秒 |

两组无恢复对照分别收到 11,521 和 37,025 个视频包，零丢包，零解码。120 帧对照使用旧控制器，
60 帧对照使用加入启动保护的控制器。两组自动恢复均在约 4 秒请求切换到 1080p，
8 秒时仍未出图，随后各重建一次连接。直接请求 1080p 时未触发降档或重连。
自动恢复组末段约 5 秒分别实发 59.93 和 119.77 帧/秒，6.37 和 7.11 Mbps。
同一次运行中的三个开启恢复的用例及 60 帧无恢复对照共核对 92,281,436 字节，
其中已结算 81,011,996 字节，开放额度已用 11,269,440 字节，待确认和不确定写入均为零。

补充升档保护后，再用最终版本重测 1440p60 和 1440p120。两轮均在 11.54 秒首次采样到
1080p 解码输出，分别呈现 59.48 和 118.04 fps，最长间隔 49.54 和 41.26 毫秒，
无超过 250 毫秒的帧间停顿。另核对 42,689,144 字节，待确认、跳过和不确定写入均为零。

### Windows 本机传输回归

另运行 `node apps/desktop/scripts/native-rtc-benchmark/relay.mjs` 验证传输和控制回包。
直连、TURN UDP、TCP、TLS 开启发包调度后均收到 360/360 帧、60/60 个控制回包，
交付间隔峰值依次为 41.6、42.0、41.5、40.8 毫秒，控制往返 P95 为 3.8、4.8、6.1、4.8 毫秒。
包含对照的八组计量共 77,517,408 字节，无待确认或不确定写入。这是两个本机端点，
手机只参与了上一节的 TURN TCP 和 Wi-Fi UDP 直连测试。

## 复现

在有 FFmpeg、Android SDK、Rust 和项目构建环境的 Windows 机器上，从父仓库根目录执行。
先按 Native 子仓库说明准备依赖和 Android 工程。使用已授权的测试设备，明确选择 ADB 目标。
测试程序只使用专用包名，测试前确认此包名未占用。脚本不修改刷新率和系统设置。

```powershell
$env:ANDROID_SERIAL = (adb get-serialno).Trim()  # 仅连接一台测试设备时
$bench = 'apps/desktop/scripts/native-rtc-benchmark'
node "$bench/phone-patterns.mjs"
node "$bench/phone-patterns.mjs" --multi-slice
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_PROFILE_TEST_DEBUG = '0'
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests --no-run
$exe = (Get-ChildItem apps/desktop/src-tauri/target/debug/deps/codex_switch_lib_tests*.exe |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
Push-Location apps/native/android
$env:NODE_ENV = 'production'
$env:NODE_PATH = (Resolve-Path '../node_modules').Path
.\gradlew.bat :app:assembleRelease -I ../scripts/rtchz/rtchz.init.gradle '-PreactNativeArchitectures=arm64-v8a'
Pop-Location
$apk = 'apps/native/android/app/build-rtc-hz/outputs/apk/release/rtc-hz-fixture.apk'
$pkg = 'com.codexswitch.mobile.rtchztest'
$info = & "$env:ANDROID_HOME/build-tools/35.0.1/aapt.exe" dump badging $apk
if (!$info[0].StartsWith("package: name='$pkg' ") -or (adb shell pm path $pkg)) { throw 'Check test package' }
adb install --no-streaming $apk
if ($LASTEXITCODE) { throw 'Install failed' }
try {
  $env:RTC_PHONE_DURATION = '18000'
  node "$bench/phone.mjs" $exe 1080-120-last1 1080-120-last2 1080-120-last3 1080-120-multilast 1440-120-last
  $env:RTC_PHONE_DURATION = '13200'
  node "$bench/relay.mjs" --phone $exe 1440-60-beforepack 1440-60-verified 1440-120-verified 1080-120-verified
  $env:RTC_PHONE_DURATION = '11000'
  node "$bench/relay.mjs" --phone $exe 1440-60-check 1440-120-check
} finally {
  $base = (adb shell pm path $pkg).Trim().Replace('package:', '')
  if ((adb shell sha256sum $base).Split(' ')[0] -eq (Get-FileHash $apk).Hash) { adb uninstall $pkg }
}
```

仅当本地已构建 Native 所需的两个 Rust 库时，可在隔离测试 Gradle 命令末尾加
`-x :app:buildDirectSsh -x :app:buildChatConnectivity`。中继测试需要 Docker、Go 和本机空闲的
33479–33482 端口。测试驱动使用 127.0.0.1:18796，退出后移除本次 ADB 端口映射。
结果写入 `.artifacts/desktop-perf/phone-fix/`。每轮使用不同的字母数字标签避免覆盖数据。
标签以 `before` 开头时只关闭 Android 兼容恢复，1080p 标签中含 `multi` 时使用多切片码流。

Windows 对照组使用父仓库 `4fd7d8384` 的速率控制算法，保留相同的序号测量、发包和关键帧响应。
如需复现，在独立临时检出中将该版本的 `remote_desktop/stream/rate_control.rs` 放入同目录
`baseline.rs`，排除文件末尾的测试模块。在 `stream/mod.rs` 以 `#[cfg(all(test, windows))]`
声明 `mod baseline;`，将 `phone_test.rs` 的 RateController 和 SAMPLE_PERIOD 引用改为来自
`baseline`，去掉对 `state.rate.startup_frame` 的调用和对应的更新代码。用同一组图案及专用 APK。
多切片对照还需用 `4fd7d8384` 版本的 `stream/sample.rs` 关闭小切片合包。
重新编译测试目标并运行 `1080-120-before1`、`1080-120-before2`、`1080-120-before3` 和
`1080-120-beforemulti`。再用 `relay.mjs --phone` 和该测试目标运行 `1440-120-before1`。
这是控制器对照，不能代表完整旧版客户端。

## 单独复查解码器资源

停止专用测试包后，可选用与上述测试相同的已授权设备，在没有输入视频的条件下复查硬解码器。
此探针针对上述 Qualcomm 解码器，其他设备需要先确认本机实现名称。

```powershell
$out = '.artifacts/desktop-perf/phone-fix'
$sdk = "$env:ANDROID_HOME/platforms/android-35/android.jar"
New-Item -ItemType Directory -Force "$out/codec-classes" | Out-Null
javac --release 11 -classpath $sdk -d "$out/codec-classes" apps/native/scripts/rtchz/CodecProbe.java
& "$env:ANDROID_HOME/build-tools/35.0.1/d8.bat" --min-api 29 --lib $sdk --output "$out/codec-probe.jar" `
  "$out/codec-classes/CodecProbe.class"
if ($LASTEXITCODE) { throw 'Probe build failed' }
$probe = '/data/local/tmp/remoteai-rtc-' + [guid]::NewGuid().ToString('N') + '.jar'
adb push "$out/codec-probe.jar" $probe
if ($LASTEXITCODE) { throw 'Probe transfer failed' }
try { adb shell "CLASSPATH=$probe app_process /system/bin CodecProbe" }
finally { adb shell rm $probe }
```
