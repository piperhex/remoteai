//! Opt-in ADB test. Use a phone on which launching the specified two applications is safe.
use remoteai_android_display::*;
use std::time::{Duration, Instant};

fn open(manager: &Manager, serial: &str, package: &str, config: Config) -> Tab {
    let Reply::Tab(tab) = manager
        .request(Request::Open {
            serial: serial.into(),
            package: package.into(),
            config,
        })
        .unwrap()
    else {
        panic!("expected a tab")
    };
    tab
}

fn viewer(manager: &Manager, tab: &Tab) -> Reader {
    let Reply::Viewer { binding } = manager
        .request(Request::Attach {
            id: tab.id,
            audio: true,
        })
        .unwrap()
    else {
        panic!("expected a binding")
    };
    Reader {
        id: tab.id,
        binding,
        sequence: 0,
    }
}

fn frame(manager: &Manager, reader: &mut Reader, portrait: bool) {
    let start = Instant::now();
    let mut buffer = Vec::new();
    while start.elapsed() < Duration::from_secs(8) {
        reader.sequence += 1;
        let batch = manager.read(*reader).unwrap();
        if batch[0] != 0 {
            buffer.clear();
        }
        buffer.extend_from_slice(&batch[1..]);
        while buffer.len() >= 17 {
            let length = u32::from_be_bytes(buffer[1..5].try_into().unwrap()) as usize;
            if buffer.len() < 17 + length {
                break;
            }
            let width = u16::from_be_bytes([buffer[5], buffer[6]]);
            let height = u16::from_be_bytes([buffer[7], buffer[8]]);
            if buffer[0] == 1 && (height > width) == portrait {
                println!(
                    "key frame {width}x{height}, {length} bytes after {:?}",
                    start.elapsed()
                );
                return;
            }
            buffer.drain(..17 + length);
        }
    }
    panic!("no key frame");
}

/// Deliver an old viewer's release after its successor attaches. The stale token
/// must neither detach the new controller nor admit input into the live display.
fn repeat_handoffs(manager: &Manager, tab: &Tab, reader: &mut Reader) {
    let Ok(value) = std::env::var("REMOTEAI_ANDROID_HANDOFF_ROUNDS") else {
        return;
    };
    let rounds: u32 = value.parse().expect("expected a handoff count");
    assert!((1..=100).contains(&rounds));
    for _ in 0..rounds {
        let stale = *reader;
        *reader = viewer(manager, tab);
        manager
            .request(Request::Detach {
                id: tab.id,
                binding: stale.binding,
            })
            .unwrap();
        assert_eq!(manager.read(stale), Err(Error::Replaced));
        let late_input = Request::Input {
            id: tab.id,
            binding: stale.binding,
            sequence: 1,
            events: Vec::new(),
        };
        assert!(matches!(manager.request(late_input), Err(Error::Replaced)));
        frame(manager, reader, true);
    }
    let Reply::State(state) = manager.request(Request::State).unwrap() else {
        unreachable!()
    };
    assert!(state.sessions.iter().any(|entry| {
        entry.connected && entry.id == tab.id && entry.display_id == tab.display_id
    }));
}

#[test]
#[ignore = "requires an authorized Android phone and two explicitly selected launcher packages"]
fn independent_displays() {
    let serial = std::env::var("REMOTEAI_ANDROID_SERIAL").unwrap();
    let first = std::env::var("REMOTEAI_ANDROID_FIRST").unwrap();
    let second = std::env::var("REMOTEAI_ANDROID_SECOND").unwrap();
    let manager = Manager::default();
    let config = Config {
        width: 720,
        height: 1280,
        dpi: 300,
        fps: 60,
        bitrate: 4_000_000,
        fit: false,
        computer_input: false,
        codec: if std::env::var_os("REMOTEAI_ANDROID_VP8").is_some() {
            Codec::Vp8
        } else {
            Codec::H264
        },
    };
    let a = open(&manager, &serial, &first, config);
    let mut original = viewer(&manager, &a);
    frame(&manager, &mut original, true);
    manager
        .request(Request::Detach {
            id: a.id,
            binding: original.binding,
        })
        .unwrap();
    let b = open(&manager, &serial, &second, config);
    let mut other = viewer(&manager, &b);
    assert_ne!(a.display_id, b.display_id);
    println!("virtual displays {} and {}", a.display_id, b.display_id);
    frame(&manager, &mut other, true);
    manager
        .request(Request::Resize {
            id: b.id,
            width: 1280,
            height: 720,
            fit: false,
        })
        .unwrap();
    frame(&manager, &mut other, false);
    assert_eq!(open(&manager, &serial, &first, config).id, a.id);
    let mut resumed = viewer(&manager, &a);
    frame(&manager, &mut resumed, true);
    repeat_handoffs(&manager, &a, &mut resumed);
    assert_eq!(manager.read(original), Err(Error::Replaced));
    manager.request(Request::Close { id: a.id }).unwrap();
    assert_eq!(manager.read(resumed), Err(Error::Closed));
    let Reply::State(state) = manager.request(Request::State).unwrap() else {
        unreachable!()
    };
    assert_eq!(state.sessions.len(), 1);
    assert!(state.sessions[0].connected);
    assert_eq!(state.sessions[0].id, b.id);
    manager.shutdown();
    assert_eq!(manager.read(other), Err(Error::Closed));
}
