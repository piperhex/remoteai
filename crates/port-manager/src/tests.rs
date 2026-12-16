use super::*;
use serde_json::json;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, UdpSocket};
use std::process::{Command, Stdio};
use std::time::Duration;

fn binding() -> Socket {
    Socket {
        port: 8080,
        pid: std::process::id() + 1,
        protocol: Protocol::Tcp,
        address: "127.0.0.1".to_owned(),
        listening: true,
    }
}

fn identity(started: Option<u64>) -> Identity {
    Identity {
        name: "listener".into(),
        started,
    }
}

#[test]
fn no_end_action_for_self_system_or_unverified_processes() {
    let mut socket = binding();
    for pid in [0, 1, std::process::id(), u32::MAX] {
        socket.pid = pid;
        assert!(signature(&socket, &identity(Some(123))).is_none());
        assert_eq!(
            end(EndTarget {
                pid,
                port: 8080,
                token: "a".repeat(64)
            }),
            Err(PortError::Denied)
        );
    }
    assert!(signature(&binding(), &identity(None)).is_none());
    assert!(signature(&binding(), &identity(Some(0))).is_none());
    let visible = owners(BTreeSet::from([binding()]), HashMap::new());
    assert!(visible[0].token.is_none());
    assert!(visible[0].name.is_empty());
}

#[test]
fn stale_confirmation_cannot_end_another_owner_or_binding() {
    let socket = binding();
    let info = identity(Some(42));
    let mac = signature(&socket, &info).unwrap();
    let target = EndTarget {
        pid: socket.pid,
        port: socket.port,
        token: hex::encode(mac.finalize().into_bytes()),
    };
    let entries = BTreeSet::from([socket.clone()]);
    assert_eq!(verify(&target, &entries, &info), Ok(42));
    assert_eq!(
        verify(&target, &entries, &identity(Some(43))),
        Err(PortError::Changed)
    );
    assert_eq!(
        verify(
            &target,
            &entries,
            &Identity {
                name: "renamed".into(),
                started: Some(42)
            }
        ),
        Err(PortError::Changed)
    );
    for changed in [
        Socket {
            port: 9000,
            ..socket.clone()
        },
        Socket {
            pid: socket.pid + 1,
            ..socket.clone()
        },
        Socket {
            address: "::".into(),
            ..socket.clone()
        },
        Socket {
            protocol: Protocol::Udp,
            ..socket.clone()
        },
        Socket {
            listening: false,
            ..socket
        },
    ] {
        assert_eq!(
            verify(&target, &BTreeSet::from([changed]), &info),
            Err(PortError::Changed)
        );
    }
}

#[test]
fn ipc_contract_omits_private_metadata_and_requires_a_specific_target() {
    let socket = binding();
    let pid = socket.pid;
    let entries = owners(
        BTreeSet::from([socket]),
        HashMap::from([(pid, identity(Some(12)))]),
    );
    let value = serde_json::to_value(&entries[0]).unwrap();
    assert_eq!(
        value,
        json!({
            "port": 8080, "protocol": "TCP", "address": "127.0.0.1", "listening": true,
            "pid": pid, "name": "listener", "token": value["token"],
        })
    );
    for invalid in [
        json!({"pid": pid}),
        json!({"pid": -1, "port": 8080, "token": "junk"}),
        json!({"pid": pid, "port": 65536, "token": "junk"}),
        json!({"pid": pid, "port": 8080, "token": "junk", "force": true}),
    ] {
        assert!(serde_json::from_value::<EndTarget>(invalid).is_err());
    }
}

// Only this disposable child is ever the target of a live termination test.
#[test]
fn listener_child() {
    if std::env::var_os("REMOTEAI_PORT_TEST_CHILD").is_none() {
        return;
    }
    // The Windows dynamic TCP range can overlap a long run of UDP reservations.
    // Try independent high loopback ports instead of walking a contiguous ephemeral range.
    let (tcp, _udp) = (0..32)
        .find_map(|_| {
            let tcp = TcpListener::bind(("127.0.0.1", rand::random_range(20_000..49_152))).ok()?;
            let udp = UdpSocket::bind(tcp.local_addr().ok()?).ok()?;
            Some((tcp, udp))
        })
        .expect("an available loopback port for both TCP and UDP");
    println!("PORT={}", tcp.local_addr().unwrap().port());
    std::io::stdout().flush().unwrap();
    std::thread::sleep(Duration::from_secs(30));
}

#[test]
fn observes_both_protocols_and_ends_only_the_confirmed_child() {
    let own = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "tests::listener_child", "--nocapture"])
        .env("REMOTEAI_PORT_TEST_CHILD", "1")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let port: u16 = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map_while(|line| line.ok())
        .find_map(|line| line.split_once("PORT=")?.1.trim().parse().ok())
        .unwrap();
    let entries = list().unwrap();
    let owned = |owner: &&Owner| owner.socket.pid == child.id() && owner.socket.port == port;
    assert!(entries
        .iter()
        .any(|entry| entry.socket.pid == std::process::id()
            && entry.socket.port == own.local_addr().unwrap().port()
            && entry.token.is_none()));
    assert!(entries
        .iter()
        .filter(owned)
        .any(|entry| entry.socket.protocol == Protocol::Udp));
    let owner = entries
        .iter()
        .filter(owned)
        .find(|entry| entry.socket.listening)
        .unwrap();
    assert!(!owner.name.is_empty());
    let pid = child.id();
    let token = owner
        .token
        .clone()
        .expect("the child must be a verified, user-owned process");
    assert_eq!(
        end(EndTarget {
            pid,
            port,
            token: "0".repeat(64)
        }),
        Err(PortError::Changed)
    );
    assert!(child.try_wait().unwrap().is_none());
    end(EndTarget {
        pid,
        port,
        token: token.clone(),
    })
    .unwrap();
    assert!(!child.wait().unwrap().success());
    assert_eq!(end(EndTarget { pid, port, token }), Err(PortError::Changed));
    assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
    assert!(UdpSocket::bind(("127.0.0.1", port)).is_ok());
}
