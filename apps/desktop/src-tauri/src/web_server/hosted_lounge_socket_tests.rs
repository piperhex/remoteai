//! Exercise the Rust socket and the same channel buffer polled by the remote dashboard.
use super::*;
use std::net::TcpListener;
use tungstenite::protocol::Role;

fn sockets() -> (Socket, Socket) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (server, _) = listener.accept().unwrap();
    let make_socket = |socket: TcpStream, role| {
        let timeout = Some(Duration::from_secs(3));
        socket.set_read_timeout(timeout).unwrap();
        socket.set_write_timeout(timeout).unwrap();
        WebSocket::from_raw_socket(MaybeTlsStream::Plain(socket), role, None)
    };
    (
        make_socket(client, Role::Client),
        make_socket(server, Role::Server),
    )
}

fn image_frame(sequence: u8) -> Vec<u8> {
    let mut frame = b"CSF1\x01s".to_vec();
    let mut record = vec![0; 72 + 16 + 1];
    record[..8].copy_from_slice(b"RAB1\x01\x01\x00\x48");
    record[67] = 1;
    record[71] = sequence;
    frame.extend(record);
    frame
}

fn image_batch(records: &[Vec<u8>]) -> wire::Chunk {
    let mut bytes = b"CSFB".to_vec();
    bytes.push(records.len() as u8);
    for record in records {
        bytes.extend_from_slice(&(record.len() as u32).to_be_bytes());
        bytes.extend_from_slice(record);
    }
    wire::Chunk {
        binary: true,
        offset: 0,
        total: bytes.len(),
        data: STANDARD.encode(bytes),
    }
}

#[test]
fn hosted_images_survive_websocket_and_long_poll_boundaries_in_order() {
    let (mut host, mut gateway) = sockets();
    let stream = HostedStream::test_stream();
    let channel = stream.channel::<Value>("lounge");
    let weak = Arc::downgrade(&stream);
    let assembly = wire::Assembly::default();
    // Cross the 64-event long-poll boundary, using the browser's 15-record IPC batches.
    let records: Vec<_> = (1..=69).map(image_frame).collect();
    for batch in records.chunks(15) {
        send_records(&mut host, &assembly, image_batch(batch)).unwrap();
        for expected in batch {
            let frame = gateway.read().unwrap();
            assert_eq!(frame, Message::Binary(expected.clone().into()));
            gateway.send(frame).unwrap();
            assert!(read(&mut host, &channel, &weak, Mode::Images).unwrap());
        }
    }
    let mut all = stream.test_events(0);
    assert_eq!(all.len(), 64);
    all.extend(stream.test_events(64));
    assert_eq!(all.len(), records.len());
    for (i, event) in all.iter().enumerate() {
        assert_eq!(event["sequence"], i + 1);
        assert_eq!(event["channel"], "lounge");
        assert_eq!(event["payload"]["type"], "binary");
        assert_eq!(event["payload"]["data"], STANDARD.encode(&records[i]));
    }
    assert!(stream.test_events(69).is_empty());
}

#[test]
fn hosted_socket_rejects_unnegotiated_unknown_and_oversized_records() {
    for (mode, frame) in [
        (Mode::Text, image_frame(1)),
        (Mode::Pending, image_frame(1)),
        (Mode::Images, b"OTHER".to_vec()),
        (
            Mode::Images,
            [b"CSF1".as_slice(), &vec![0; MAX_BINARY_BYTES]].concat(),
        ),
    ] {
        let (mut host, mut gateway) = sockets();
        let stream = HostedStream::test_stream();
        let channel = stream.channel::<Value>("lounge");
        gateway.send(Message::Binary(frame.into())).unwrap();
        assert!(read(&mut host, &channel, &Arc::downgrade(&stream), mode).is_err());
        assert!(stream.test_events(0).is_empty());
    }
}
