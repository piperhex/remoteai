use super::*;

#[test]
fn old_actions_or_untrusted_mapping_parameters_are_rejected() {
    for message in [
        r#"{"action":"open"}"#,
        r#"{"action":"overview"}"#,
        r#"{"action":"disconnect"}"#,
        r#"{"action":"end"}"#,
        r#"{"action":"start","policy":"auto","model":"pad"}"#,
        r#"{"action":"start","model":"pad","expiresAt":1234,"policy":"relay"}"#,
        r#"{"action":"start","model":"pad","expiresAt":1234,"policy":"usb","address":"127.0.0.1:4444"}"#,
        r#"{"action":"start","model":"pad","expiresAt":1234,"policy":"usb","port":6666}"#,
    ] {
        assert!(serde_json::from_str::<Request>(message).is_err());
    }
}

#[test]
fn lease_never_outlives_controller_or_viewer_authorization() {
    let mut grant = Grant {
        expires_at: now_ms() + 15_000,
        touched: Instant::now(),
    };
    assert_eq!(grant.expiry().ok(), Some(grant.expires_at));
    grant.expires_at = now_ms();
    assert_eq!(grant.expiry(), Err(Failure::Ended));
    grant.expires_at = u64::MAX;
    grant.touched -= GRACE + Duration::from_secs(1);
    assert_eq!(grant.expiry(), Err(Failure::Ended));
}

#[test]
fn only_the_selected_mode_or_its_rotation_is_accepted() {
    let mode = Mode {
        width: 3200,
        height: 2136,
        fps: 144,
    };
    assert!(worker::lease_mode(mode, mode));
    assert!(worker::lease_mode(
        mode,
        Mode {
            width: 2136,
            height: 3200,
            ..mode
        }
    ));
    assert!(!worker::lease_mode(mode, Mode { fps: 120, ..mode }));
    assert!(!worker::lease_mode(
        mode,
        Mode {
            width: 1920,
            ..mode
        }
    ));
}

/// The opt-in local driver owns both stdio pipes and sends the result directly to a disposable
/// receiver. Set CSW_TABLET_FIXTURE_SERVICE=1 to exercise the installed display lease.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires a display-capable host, isolated controller and physical tablet"]
async fn physical_receiver() {
    use std::{
        env,
        io::{BufRead, Write},
    };
    let runtime = std::path::PathBuf::from(env::var_os("CSW_TABLET_FIXTURE_RUNTIME").unwrap());
    let model = env::var("CSW_TABLET_FIXTURE_MODEL").unwrap();
    let policy = match env::var("CSW_TABLET_FIXTURE_ROUTE").unwrap().as_str() {
        "usb" => Policy::Usb,
        "lan" => Policy::Lan,
        "auto" => Policy::Auto,
        _ => panic!("unknown route"),
    };
    let root = tempfile::tempdir().unwrap();
    let host = lease::Host {
        #[cfg(windows)]
        runtime: runtime.join("ffmpeg.exe"),
        #[cfg(all(test, windows))]
        fixture: (env::var("CSW_TABLET_FIXTURE_SERVICE").as_deref() != Ok("1"))
            .then(|| root.path().to_owned()),
        #[cfg(target_os = "macos")]
        runtime: runtime.join("desktop-video-macos"),
        #[cfg(target_os = "macos")]
        settings_root: root.path().to_owned(),
    };
    let expiry = now_ms() + 300_000;
    let mode = match env::var("CSW_TABLET_FIXTURE_MODE").as_deref() {
        Ok("phone") => Mode {
            width: 2400,
            height: 1080,
            fps: 60,
        },
        Ok("wide") => Mode {
            width: 3200,
            height: 1440,
            fps: 120,
        },
        Ok("1080p") => Mode {
            width: 1920,
            height: 1080,
            fps: 60,
        },
        Ok("120") => Mode {
            width: 3200,
            height: 2136,
            fps: 120,
        },
        Ok("60") => Mode {
            width: 3200,
            height: 2136,
            fps: 60,
        },
        _ => Mode {
            width: 3200,
            height: 2136,
            fps: 144,
        },
    };
    let Reply::Start { id, offer } = start(host, policy, model, mode, expiry).await.unwrap() else {
        unreachable!()
    };
    {
        let mut output = std::io::stdout().lock();
        output.write_all(b"\nTABLET_OFFER ").unwrap();
        serde_json::to_writer(&mut output, &offer).unwrap();
        output.write_all(b"\n").unwrap();
        output.flush().unwrap();
    }
    let mut finish = tokio::task::spawn_blocking(|| std::io::stdin().lock().lines().next());
    let mut connected = false;
    loop {
        tokio::select! {
            _ = &mut finish => break,
            _ = tokio::time::sleep(Duration::from_secs(1)) => {
                let Ok(value) = status(&id, expiry).await else { break };
                connected |= value.state == State::Connected;
                println!("TABLET_STATS {}", serde_json::to_string(&value).unwrap());
                if value.state == State::Ended { break; }
            }
        }
    }
    end(Some(&id)).await;
    assert!(connected);
}
