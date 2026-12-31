use super::*;
use crate::control::Controls;
use crate::wire::{Event, Video};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[test]
fn server_is_the_pinned_release() {
    let bytes = include_bytes!("../assets/scrcpy-server-v5.2");
    assert_eq!(
        format!("{:x}", Sha256::digest(bytes)),
        "24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56"
    );
}

#[test]
fn parses_only_transport_rows_and_lan_endpoints() {
    assert!(adb::parse_device("List of devices attached").is_none());
    let device = adb::parse_device("usb123 device model:Test_Phone transport_id:2").unwrap();
    assert_eq!(device.name, "Test Phone");
    assert!(!device.wifi);
    assert!(adb::parse_device("192.168.1.1:5555 offline").unwrap().wifi);
    assert_eq!(
        adb::parse_device("abc unauthorized").unwrap().status,
        DeviceStatus::Unauthorized
    );
    assert!(adb::address("192.168.10.4:5555").is_ok());
    for invalid in [
        "8.8.8.8:5555",
        "127.0.0.1:5555",
        "192.168.1.4:0",
        "--help",
        "localhost",
    ] {
        assert!(adb::address(invalid).is_err());
    }
    for invalid in ["", "app; echo", "-s", "+org.example", "a/b"] {
        assert!(!assets::valid_package(invalid));
    }
}

#[test]
fn only_a_new_online_transport_for_the_same_phone_signals_a_fast_reconnect() {
    let parse = |row| adb::parse_device(row).unwrap();
    let phone = parse("phone device model:Test transport_id:3");
    assert!(!phone.reconnected(&[
        parse("another device transport_id:4"),
        parse("phone unauthorized transport_id:4"),
        parse("phone offline transport_id:4"),
        parse("phone device transport_id:3"),
        parse("phone device"),
    ]));
    let returned = parse("phone device transport_id:4 model:Test");
    assert!(phone.reconnected(std::slice::from_ref(&returned)));
    assert!(!parse("phone device").reconnected(&[returned]));
    assert_eq!(
        serde_json::to_value(phone).unwrap(),
        serde_json::json!({"serial":"phone","name":"Test","status":"online","wifi":false})
    );
}

#[test]
fn scrcpy_video_restarts_with_new_size_and_configuration() {
    let mut video = Video::default();
    let mut input = &[
        128, 0, 0, 1, 0, 0, 3, 0, 0, 0, 4, 0, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 8, 9, 32, 0, 0,
        0, 0, 0, 0, 5, 0, 0, 0, 1, 7, 128, 0, 0, 0, 0, 0, 4, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        255, 255, 255, 255,
    ][..];
    assert!(matches!(video.next(&mut input), Ok(Event::Size)));
    assert_eq!((video.width, video.height), (768, 1024));
    assert!(matches!(video.next(&mut input), Ok(Event::Config)));
    assert!(matches!(
        video.next(&mut input),
        Ok(Event::Frame { key: true, pts: 5 })
    ));
    assert_eq!(&video.packet(true, 5)[17..], &[8, 9, 7]);
    assert_eq!(&video.packet(false, 6)[17..], &[7]);
    assert!(matches!(video.next(&mut input), Ok(Event::Size)));
    assert!(video.config.is_empty());
    assert!(video.next(&mut input).is_err());
}

#[test]
fn frame_header_preserves_high_timestamp_bits_and_requires_all_three_words() {
    let mut video = Video {
        width: 720,
        height: 1280,
        ..Video::default()
    };
    let pts = 0x0012_3456_789a_bcde_u64;
    let mut bytes = (pts | (1 << 61)).to_be_bytes().to_vec();
    bytes.extend_from_slice(&2_u32.to_be_bytes());
    for count in 0..bytes.len() {
        assert!(matches!(
            video.next(&mut &bytes[..count]),
            Err(Error::Disconnected)
        ));
    }
    bytes.extend_from_slice(&[0x65, 0x81]);
    assert!(matches!(
        video.next(&mut bytes.as_slice()),
        Ok(Event::Frame { key: true, pts: value }) if value == pts
    ));
    assert_eq!(video.data, [0x65, 0x81]);
}

#[test]
fn retries_stale_inputs_and_global_keys_cannot_cross_bindings() {
    let mut controls = Controls::default();
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let mut output = Vec::new();
    let press = [Input::Key {
        code: 4,
        down: true,
        meta: 0,
    }];
    controls.bind(&mut output, Some(first)).unwrap();
    controls.input(&mut output, first, (1, &press)).unwrap();
    controls.input(&mut output, first, (1, &press)).unwrap();
    assert_eq!(output.len(), 14);
    controls.bind(&mut output, Some(second)).unwrap();
    assert_eq!(output[15], 1);
    assert_eq!(
        controls.input(&mut output, first, (2, &press)),
        Err(Error::Replaced)
    );
    for code in [3, 24, 25, 26, 187] {
        let global = [Input::Key {
            code,
            down: true,
            meta: 0,
        }];
        assert_eq!(
            controls.input(&mut output, second, (1, &global)),
            Err(Error::Invalid)
        );
    }
    assert_eq!(output.len(), 28);
}

#[test]
fn computer_input_is_opt_in_and_preserves_legacy_messages() {
    let mut json = serde_json::json!({
        "width": 720, "height": 1280, "dpi": 300, "fps": 60, "bitrate": 6_000_000,
        "fit": false, "codec": "h264"
    });
    let old: Config = serde_json::from_value(json.clone()).unwrap();
    assert!(!old.computer_input);
    assert_eq!(serde_json::to_value(old).unwrap(), json);
    json["computerInput"] = true.into();
    let enabled: Config = serde_json::from_value(json.clone()).unwrap();
    assert!(enabled.computer_input);
    assert_eq!(serde_json::to_value(enabled).unwrap(), json);
    let legacy: App = serde_json::from_value(serde_json::json!({
        "package":"org.app", "name":"App", "icon":"", "version":"1", "audio":false
    }))
    .unwrap();
    assert!(!legacy.supports_computer_input);
}

#[test]
fn committed_text_is_bound_ordered_and_never_injected_as_key_events() {
    let mut control = Controls::default();
    let id = Uuid::new_v4();
    let mut data = Vec::new();
    control.bind(&mut data, Some(id)).unwrap();
    let edit = |text: &str| Input::Commit { text: text.into() };
    let text = "北京🚉";
    let batch = [edit(text)];
    for invalid in [
        vec![edit("")],
        vec![edit("a\0b")],
        vec![edit(&"中".repeat(1366))],
        vec![edit(text), edit(text)],
        vec![Input::Text { text: "A".into() }, edit(text)],
    ] {
        assert_eq!(
            control.input(&mut data, id, (1, &invalid)),
            Err(Error::Invalid)
        );
    }
    assert_eq!(
        control.input(&mut data, id, (2, &batch)),
        Err(Error::Invalid)
    );
    assert_eq!(control.input(&mut data, id, (1, &batch)), Ok(Some(text)));
    assert_eq!(control.input(&mut data, id, (1, &batch)), Ok(None));
    let max = "🚉".repeat(1024);
    assert_eq!(
        control.input(&mut data, id, (2, &[edit(&max)])),
        Ok(Some(max.as_str()))
    );
    control.bind(&mut data, Some(Uuid::new_v4())).unwrap();
    assert_eq!(
        control.input(&mut data, id, (3, &batch)),
        Err(Error::Replaced)
    );
    assert!(data.is_empty());
}

#[test]
fn unknown_input_consumes_sequences_without_writing_until_a_new_focus() {
    let mut controls = Controls::default();
    let mut bytes = Vec::new();
    let id = Uuid::new_v4();
    let edit = [Input::Commit {
        text: "word".into(),
    }];
    let tap = |action| Input::Touch {
        action,
        x: 20,
        y: 20,
        width: 720,
        height: 1280,
    };
    controls.bind(&mut bytes, Some(id)).unwrap();
    assert_eq!(controls.input(&mut bytes, id, (1, &edit)), Ok(Some("word")));
    controls.require_refocus();
    for sequence in [1, 2, 2] {
        assert_eq!(controls.input(&mut bytes, id, (sequence, &edit)), Ok(None));
        assert_eq!(
            serde_json::to_value(controls.reply(&edit)).unwrap(),
            serde_json::json!({ "editUnconfirmed": true })
        );
    }
    assert!(bytes.is_empty());
    let home = [Input::Key {
        code: 122,
        down: true,
        meta: 0,
    }];
    controls.input(&mut bytes, id, (3, &home)).unwrap();
    assert!(matches!(controls.reply(&home), Reply::Done));
    assert_eq!(controls.input(&mut bytes, id, (4, &edit)), Ok(None));
    assert_eq!(
        controls.input(&mut bytes, id, (5, &[tap(1)])),
        Err(Error::Invalid)
    );
    assert_eq!(controls.input(&mut bytes, id, (5, &edit)), Ok(None));
    controls
        .input(&mut bytes, id, (6, &[tap(0), tap(1)]))
        .unwrap();
    assert_eq!(controls.input(&mut bytes, id, (5, &edit)), Ok(None));
    assert_eq!(controls.input(&mut bytes, id, (7, &edit)), Ok(Some("word")));
    assert!(serde_json::to_value(controls.reply(&edit))
        .unwrap()
        .is_null());
    controls.require_refocus();
    let next = Uuid::new_v4();
    controls.bind(&mut bytes, Some(next)).unwrap();
    assert_eq!(
        controls.input(&mut bytes, id, (8, &edit)),
        Err(Error::Replaced)
    );
    assert_eq!(
        controls.input(&mut bytes, next, (1, &edit)),
        Ok(Some("word"))
    );
}

#[test]
fn media_retries_are_idempotent_and_rebinding_drops_old_audio() {
    let stream = stream::Stream::default();
    let reader = Reader {
        id: Uuid::new_v4(),
        binding: Uuid::new_v4(),
        sequence: 1,
    };
    stream.bind(Some(reader.binding), None);
    assert!(stream.pcm(reader.binding, &[1, 2]));
    let batch = stream.read(reader).unwrap();
    assert_eq!(stream.read(reader).unwrap(), batch);
    stream.bind(Some(Uuid::new_v4()), None);
    assert!(!stream.pcm(reader.binding, &[1, 2]));
    assert_eq!(stream.read(reader), Err(Error::Replaced));
    stream.end();
    assert_eq!(stream.read(reader), Err(Error::Disconnected));
}

#[test]
fn invalid_batches_are_atomic_and_rebinding_releases_a_held_touch() {
    let mut control = Controls::default();
    let id = Uuid::new_v4();
    let mut data = Vec::new();
    control.bind(&mut data, Some(id)).unwrap();
    let touch = |x| Input::Touch {
        action: 0,
        x,
        y: 20,
        width: 720,
        height: 1280,
    };
    assert_eq!(
        control.input(&mut data, id, (1, &[touch(0), touch(720)])),
        Err(Error::Invalid)
    );
    assert!(data.is_empty());
    control.input(&mut data, id, (1, &[touch(400)])).unwrap();
    assert_eq!(&data[..2], &[2, 0]);
    assert_eq!(data.len(), 32);
    control.bind(&mut data, None).unwrap();
    assert_eq!(&data[32..34], &[2, 1]);
    assert_eq!(&data[34..54], &data[2..22]);
    assert_eq!(&data[54..56], &[0, 0]);
}

#[test]
fn pinch_writes_two_ordered_fingers_and_releases_both_on_replacement() {
    let mut controls = Controls::default();
    let id = Uuid::new_v4();
    let mut data = Vec::new();
    controls.bind(&mut data, Some(id)).unwrap();
    let pinch = |action, x| Input::Pinch {
        action,
        x,
        y: 640,
        x2: 720 - x,
        y2: 640,
        width: 720,
        height: 1280,
    };
    controls
        .input(&mut data, id, (1, &[pinch(0, 300), pinch(2, 230)]))
        .unwrap();
    controls
        .input(&mut data, id, (1, &[pinch(0, 300)]))
        .unwrap();
    controls.bind(&mut data, None).unwrap();
    let (packets, trailing) = data.as_chunks::<32>();
    assert!(trailing.is_empty());
    let frames = packets
        .iter()
        .map(|chunk| {
            assert_eq!(chunk[0], 2);
            assert_eq!(
                &chunk[22..24],
                if chunk[1] == 1 { &[0, 0] } else { &[255, 255] }
            );
            (
                chunk[1],
                u64::from_be_bytes(chunk[2..10].try_into().unwrap()),
                u32::from_be_bytes(chunk[10..14].try_into().unwrap()),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        frames,
        [
            (0, 0, 300),
            (0, 1, 420),
            (2, 0, 230),
            (2, 1, 490),
            (1, 1, 490),
            (1, 0, 230)
        ]
    );
    assert_eq!(
        controls.input(&mut data, id, (2, &[pinch(2, 200)])),
        Err(Error::Replaced)
    );
}

#[test]
fn invalid_or_interleaved_contacts_do_not_commit_half_a_gesture() {
    let mut controls = Controls::default();
    let id = Uuid::new_v4();
    let mut data = Vec::new();
    controls.bind(&mut data, Some(id)).unwrap();
    let pinch = |action, x2| {
        serde_json::from_value::<Input>(serde_json::json!({
            "kind": "pinch", "action": action, "width": 720, "height": 1280,
            "x": 10, "y": 10, "x2": x2, "y2": 10
        }))
        .unwrap()
    };
    let tap = || Input::Touch {
        action: 0,
        x: 1,
        y: 1,
        width: 720,
        height: 1280,
    };
    for bad in [
        vec![pinch(2, 100)],
        vec![pinch(0, 720)],
        vec![pinch(0, 100), tap()],
        vec![tap(), pinch(0, 100)],
        vec![pinch(0, 100), pinch(2, 720)],
    ] {
        assert_eq!(
            controls.input(&mut data, id, (1, &bad)),
            Err(Error::Invalid)
        );
        assert!(data.is_empty());
    }
    controls
        .input(&mut data, id, (1, &[pinch(0, 100), pinch(1, 100), tap()]))
        .unwrap();
    assert_eq!(data.len(), 5 * 32);
}

#[test]
fn invalid_configuration_and_extra_commands_never_reach_adb() {
    let config = Config {
        width: 720,
        height: 1280,
        dpi: 300,
        fps: 60,
        bitrate: 6_000_000,
        fit: false,
        computer_input: false,
        codec: Codec::H264,
    };
    for value in [
        Config { width: 0, ..config },
        Config {
            width: 4096,
            height: 4096,
            ..config
        },
        Config { dpi: 900, ..config },
        Config { fps: 0, ..config },
        Config {
            bitrate: u32::MAX,
            ..config
        },
    ] {
        assert_eq!(value.validate(), Err(Error::Invalid));
    }
    assert!(serde_json::from_str::<Request>(r#"{"action":"shell","command":"id"}"#).is_err());
    assert!(serde_json::from_str::<Request>(
        r#"{"action":"connect","address":"10.0.0.2:1","path":"a"}"#
    )
    .is_err());
    let host = Manager::default();
    host.shutdown();
    assert!(matches!(host.request(Request::State), Err(Error::Closed)));
}

#[test]
fn codec_mismatch_missing_size_and_truncated_config_fail_closed() {
    assert_eq!(wire::handshake(&mut &b"\0vp8"[..], Codec::Vp8), Ok(()));
    assert_eq!(
        wire::handshake(&mut &b"h264"[..], Codec::Vp8),
        Err(Error::Start)
    );
    let mut video = Video::default();
    let mut frame = &[32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 5][..];
    assert!(matches!(video.next(&mut frame), Err(Error::Disconnected)));
    let mut input = &[
        128, 0, 0, 0, 0, 0, 2, 208, 0, 0, 5, 0, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 1,
    ][..];
    assert!(matches!(video.next(&mut input), Ok(Event::Size)));
    assert!(matches!(video.next(&mut input), Err(Error::Disconnected)));
}
