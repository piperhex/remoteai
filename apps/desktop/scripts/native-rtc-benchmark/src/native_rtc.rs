// Tests deliberately compile the owning application's sources rather than maintain a second transport.
#[path = "../../../src-tauri/src/native_rtc/benchmark.rs"]
mod benchmark;
#[path = "../../../src-tauri/src/native_rtc/channel.rs"]
mod channel;
#[cfg(windows)]
#[path = "../../../src-tauri/src/native_rtc/send_metrics.rs"]
#[expect(dead_code, reason = "Only the full application exposes IPC snapshots")]
mod diagnostics;
#[path = "../../../src-tauri/src/native_rtc/events.rs"]
mod events;
#[path = "../../../src-tauri/src/native_rtc/hevc.rs"]
mod hevc;
#[path = "../../../src-tauri/src/native_rtc/media.rs"]
mod media;
#[path = "../../../src-tauri/src/native_rtc/model.rs"]
mod model;
#[path = "../../../src-tauri/src/native_rtc/peer.rs"]
mod peer;
#[path = "../../../src-tauri/src/native_rtc/state.rs"]
mod state;
#[path = "../../../src-tauri/src/native_rtc/tests.rs"]
mod tests;
#[path = "../../../src-tauri/src/native_rtc/turn_transport.rs"]
mod turn_transport;
#[path = "../../../src-tauri/src/native_rtc/udp.rs"]
mod udp;
pub(crate) use state::State;
#[path = "../../../src-tauri/src/native_rtc/bulk.rs"]
#[expect(
    dead_code,
    reason = "Raw diagnostics do not invoke native file transfer commands"
)]
mod bulk;
#[path = "../../../src-tauri/src/native_rtc/stream.rs"]
#[expect(
    dead_code,
    reason = "Raw diagnostics receive no conversation synchronization jobs"
)]
mod stream;
#[path = "video_perf.rs"]
mod video_perf;

// The fast transport target has no file services; full pipeline runs use the application's test executable.
mod encrypted_benchmark {
    pub(super) async fn samples(
        _: &super::peer::Peer,
        _: &super::channel::Channel,
        _: &serde_json::Value,
    ) -> Vec<serde_json::Value> {
        panic!("Encrypted pipeline benchmarks require the full desktop test target")
    }
}
