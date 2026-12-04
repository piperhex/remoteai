use crate::platform::screen_power::{self, Action, DisplayState};
use crate::remote_desktop::{
    self,
    displays::Bounds,
    monitors,
    permissions::Permissions,
    sessions::Options,
    stream::{
        capture_recovery, codec::CaptureMethod, encoder::Encoder, native::Stream, OpenRequest,
        Profile,
    },
};
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct Restore(String);

fn layout() -> Vec<(String, Bounds, bool)> {
    monitors::list()
        .unwrap()
        .into_iter()
        .map(|monitor| (monitor.info.id, monitor.bounds, monitor.info.primary))
        .collect()
}

async fn wait_for_stable_virtual_output() {
    // Check actual console notifications. The public device state correctly stays Off
    // while the virtual desktop is lit, even when a delayed power-off disrupts capture.
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut awake_since = Instant::now();
        loop {
            if screen_power::observed_console_state() != Some(DisplayState::On) {
                awake_since = Instant::now();
            } else if awake_since.elapsed() >= Duration::from_secs(4) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("virtual console stays awake through negotiation");
}

impl Drop for Restore {
    fn drop(&mut self) {
        if let Err(error) = screen_power::set(Action::On) {
            eprintln!("test display power restoration: {error}");
        }
        if let Err(error) = remote_desktop::close(&self.0) {
            eprintln!("test session cleanup: {error}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "changes monitor power and topology; requires an explicitly selected Windows host with a virtual display"]
async fn screen_off_session_captures_dxgi_and_restores_the_original_display() {
    assert!(!screen_power::is_off());
    assert_eq!(screen_power::state().unwrap(), DisplayState::On);
    let original = layout();
    // An elevated device test can exercise a package in an administrator-owned directory.
    let runtime = std::env::var_os("CSW_NATIVE_TEST_RUNTIME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/remote-desktop/runtime")
        });
    let path = runtime.join("ffmpeg.exe");
    let settings = tempfile::tempdir().unwrap();
    let opened = remote_desktop::open(
        None,
        Permissions {
            control: false,
            ..Default::default()
        },
        Options {
            expires_at: None,
            capture_group: None,
            settings_root: settings.path().into(),
        },
    )
    .unwrap();
    let _restore = Restore(opened.id.clone());
    let profile = Profile {
        codec: Default::default(),
        adaptive_fps: false,
        adaptive_resolution: false,
        width: 1920,
        fps: 60,
        bitrate: 8_000_000,
    };
    screen_power::set(Action::Off).unwrap();
    let (stream, offer) = Stream::open(
        path.clone(),
        OpenRequest {
            id: opened.id.clone(),
            profile,
            ice_servers: vec![],
            relay_standby: false,
            clipboard_channel: false,
        },
    )
    .await
    .unwrap();
    let state = offer
        .display_state
        .expect("virtual output in initial offer");
    assert!(!state.privacy_screen);
    assert_eq!(state.displays.len(), 1);
    assert_eq!(screen_power::state().unwrap(), DisplayState::Off);
    let display = capture_recovery::display(&opened.id).await.unwrap();
    // The real viewer negotiates ICE after the probe encoder exits. A delayed console-off
    // used to leave the replacement encoder with no first frame even though the probe passed.
    wait_for_stable_virtual_output().await;
    let start = Instant::now();
    let (mut encoder, frame) = Encoder::open(&path, profile, &display).await.unwrap();
    assert!(!frame.is_empty());
    assert!(matches!(
        encoder.info().capture_method,
        Some(CaptureMethod::Dxgi)
    ));
    println!(
        "isolated output {}: DXGI first frame {:?}, hardware={:?}",
        display.info.id,
        start.elapsed(),
        encoder.info().hardware_encoding
    );
    screen_power::set(Action::On).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        while screen_power::virtual_output_awake() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("guardian releases virtual-only power before the next media tick");
    let frame = capture_recovery::power_transition(&stream, &path, &mut encoder, profile)
        .await
        .unwrap();
    assert!(!frame.is_empty());
    assert_eq!(stream.display.borrow().info.id, opened.display_id);
    assert_eq!(layout(), original);
    encoder.stop().await;
    stream.close().await;
}
