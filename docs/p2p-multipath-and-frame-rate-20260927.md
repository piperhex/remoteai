# 远程桌面 48 帧修复

## 连接路径

聊天直连使用 WebRTC 和 EasyTier，直连不可用时保留加密 WebSocket 中转。
当前支持的客户端、直连设置及重试策略见 [P2P 连接能力](p2p-transports.md)。
下文记录的是 Windows 桌面采集与编码的帧率测试结果。

## 48 帧原因

Windows 原生 WGC 采集未设置 `GraphicsCaptureSession.MinUpdateInterval`。
在本机 144Hz 变化画面下，原路径稳定输出 48 FPS；仅修复输出节拍后仍为 48 FPS。
强制重复帧的诊断基线能输出 60 FPS，说明编码器吞吐足够。
原生采集改为按目标帧率的两倍请求更新，再由输出节拍限制实际发送率。
同时修复损伤门控按“上次实际提交时刻”重算间隔造成的刷新周期取整，改用固定截止时间，
跳过错过的时隙，不在暂停恢复后补发突发帧。

该配置对应 [Microsoft MinUpdateInterval API](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.minupdateinterval?view=winrt-26100)，
本项目 FFmpeg 兼容路径已经采取相同的超采样策略。具体 48 帧结论来自本机前后对照实测。

持续变化测试窗口每秒更新 144 次，目标 60 FPS，测量稳定的六秒区间：

| 路径 | 修复前 | 修复后 | 实际解码 |
| --- | --- | --- | --- |
| 原生 WGC + NVENC | 48 FPS | 60 FPS | 480 / 480 帧，8 秒 |
| GDI + 软件编码 | 波动，约 49–54 FPS | 一次测量约 56.7 FPS | 452 / 452 帧，8 秒 |

GDI 属于兼容路径，不能保证所有机器满帧。静止桌面仍按损伤检测减少发送，并每两秒保留恢复帧；
没有用重复画面填满帧率。回归用例还检查 120/144/165Hz 来源、微小更新、擦除恢复和空闲恢复。

完整原生采集 → WebRTC → Edge 播放测试在 1920×1080 下测得 59.99 FPS，五秒播放 300 帧，
候选类型为 `prflx`，并强制要求损伤采集后端，避免兼容路径掩盖问题。

## 可复验命令

```powershell
node scripts/test-desktop-frame-rate.mjs
node scripts/test-desktop-damage.mjs
$env:CSW_NATIVE_TEST_REQUIRE_DAMAGE='1'
$env:CSW_NATIVE_TEST_MOVING='1'
$env:CSW_NATIVE_TEST_MIN_FPS='55'
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests native_capture_reaches_a_real_browser_decoder -- --ignored --nocapture
```

常规验证包括 Go 全套测试及 vet、Rust 格式/测试/严格 Clippy、桌面和原生单测、
桌面/Web 生产构建、Android 四 ABI release APK 构建、Web 九项横竖屏/桌面远程桌面用例。
