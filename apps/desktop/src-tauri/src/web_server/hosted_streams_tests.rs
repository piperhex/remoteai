use super::*;

impl HostedStream {
    pub(crate) fn test_stream() -> Arc<Self> {
        Arc::new(Self::new())
    }

    pub(crate) fn test_events(&self, cursor: u64) -> Vec<Value> {
        self.poll(cursor, Duration::ZERO)
            .unwrap()
            .events
            .into_iter()
            .map(|frame| serde_json::to_value(frame).unwrap())
            .collect()
    }
}

#[test]
fn ssh_monitor_derives_its_session_from_the_parent_and_stops_on_close() {
    let (id, token, parent) = registry::create().unwrap();
    let child = Arc::new(HostedStream::new());
    let proof = json!({"parent":{"id":id,"token":token},"id":"unrelated"});
    assert!(attach_ssh_monitor(&proof, &child).is_err());
    parent.set_resource("ssh", "owned".into()).unwrap();
    assert!(attach_ssh_monitor(&json!({"parent":{"id":id,"token":"wrong"}}), &child).is_err());
    assert_eq!(attach_ssh_monitor(&proof, &child).unwrap(), "owned");
    parent.close(CLOSED);
    assert!(child.poll(0, Duration::ZERO).unwrap().closed);
    registry::remove(&id);
}

#[test]
fn child_paths_require_parent_capability_and_close_with_the_parent() {
    let (id, token, parent) = registry::create().unwrap();
    parent.set_resource("remote", "relay-owner".into()).unwrap();
    let child = Arc::new(HostedStream::new());
    assert!(attach_remote_child(&json!({"parent":{"id":id,"token":"wrong"}}), &child).is_err());
    let proof = json!({"parent":{"id":id,"token":token}});
    assert!(attach_remote_child(&proof, &parent).is_err());
    assert_eq!(attach_remote_child(&proof, &child).unwrap(), "relay-owner");
    child.set_resource("tcp", "group".into()).unwrap();
    parent.close(CLOSED);
    assert!(child.resource_id("tcp").is_err());
    assert!(attach_remote_child(&proof, &Arc::new(HostedStream::new())).is_err());
    // Late successful socket creation is also cleaned when its parent closed during open.
    let (send, receive) = std::sync::mpsc::channel();
    child.set_cleanup(Box::new(move || send.send(()).unwrap()));
    receive.recv_timeout(Duration::from_secs(2)).unwrap();
    registry::remove(&id);
}

#[test]
fn child_limit_is_reclaimed_after_old_ice_generations_close() {
    let (id, token, parent) = registry::create().unwrap();
    let proof = json!({"parent":{"id":id,"token":token}});
    let children: Vec<_> = (0..MAX_CHILDREN)
        .map(|_| Arc::new(HostedStream::new()))
        .collect();
    assert!(attach_remote_child(&proof, &children[0]).is_err());
    parent.set_resource("remote", "relay-owner".into()).unwrap();
    for child in &children {
        attach_remote_child(&proof, child).unwrap();
    }
    let next = Arc::new(HostedStream::new());
    assert!(attach_remote_child(&proof, &next).is_err());
    children[0].close(CLOSED);
    attach_remote_child(&proof, &next).unwrap();
    registry::remove(&id);
    assert!(next.poll(0, Duration::ZERO).unwrap().closed);
}

#[test]
fn producer_waits_for_acknowledgement_without_growing_the_buffer() {
    let stream = Arc::new(HostedStream::new());
    for _ in 0..MAX_EVENTS {
        stream
            .push("events", InvokeResponseBody::Json("null".into()))
            .unwrap();
    }
    assert!(stream.wait_for_capacity(4, Duration::ZERO).is_err());
    assert!(stream
        .wait_for_capacity(MAX_FRAME_BYTES + 1, Duration::ZERO)
        .is_err());
    let first = stream.poll(0, Duration::ZERO).unwrap();
    let cursor = first.events.last().unwrap().sequence;
    let producer = stream.clone();
    let waiting = std::thread::spawn(move || producer.wait_for_capacity(4, Duration::from_secs(1)));
    stream.poll(cursor, Duration::ZERO).unwrap();
    assert!(waiting.join().unwrap().is_ok());
    stream.close(CLOSED);
    assert!(stream.wait_for_capacity(4, Duration::from_secs(1)).is_err());
}
use serde_json::json;

fn push(stream: &HostedStream, value: Value) {
    stream
        .push("onEvent", InvokeResponseBody::Json(value.to_string()))
        .unwrap();
}

#[test]
fn poll_replays_until_acknowledged_and_rejects_forged_cursor() {
    let stream = HostedStream::new();
    push(&stream, json!({ "type": "output", "data": [65] }));
    assert!(stream.poll(1, Duration::ZERO).is_err());
    let first = stream.poll(0, Duration::ZERO).unwrap();
    let replay = stream.poll(0, Duration::ZERO).unwrap();
    assert_eq!(first.events[0].sequence, replay.events[0].sequence);
    assert_eq!(first.events[0].payload, replay.events[0].payload);
    assert!(stream.poll(1, Duration::ZERO).unwrap().events.is_empty());
    assert!(stream.poll(0, Duration::ZERO).is_err());
}

#[test]
fn output_is_bounded_and_overflow_ends_the_session() {
    let stream = HostedStream::new();
    for _ in 0..MAX_EVENTS {
        push(&stream, json!(1));
    }
    assert!(stream
        .push("onEvent", InvokeResponseBody::Json("1".into()))
        .is_err());
    assert_eq!(stream.buffer.lock().unwrap().events.len(), MAX_EVENTS);
    assert!(stream.buffer.lock().unwrap().reason.is_some());
    let mut cursor = 0;
    for _ in 0..MAX_EVENTS / MAX_POLL_EVENTS {
        let batch = stream.poll(cursor, Duration::ZERO).unwrap();
        cursor = batch.events.last().unwrap().sequence;
    }
    assert!(stream.poll(cursor, Duration::ZERO).unwrap().closed);
}

#[test]
fn binary_channel_is_named_and_payload_is_bounded() {
    let stream = Arc::new(HostedStream::new());
    let channel = stream.channel::<tauri::ipc::Response>("bulk");
    channel
        .send(tauri::ipc::Response::new(vec![0, 255, 65]))
        .unwrap();
    let batch = stream.poll(0, Duration::ZERO).unwrap();
    assert_eq!(batch.events[0].channel, "bulk");
    assert_eq!(batch.events[0].binary.as_deref(), Some("AP9B"));
    assert!(channel
        .send(tauri::ipc::Response::new(vec![0; MAX_FRAME_BYTES]))
        .is_err());
    assert!(stream.buffer.lock().unwrap().reason.is_some());
}

#[test]
fn stream_rejects_other_owners_and_resource_kinds() {
    let (id, token, stream) = registry::create().unwrap();
    assert!(registry::owned(&id, "wrong-owner").is_err());
    assert!(registry::owned(&id, &token).is_ok());
    stream.set_resource("ssh", "ssh-session-a".into()).unwrap();
    assert_eq!(stream.resource_id("ssh").unwrap(), "ssh-session-a");
    assert!(stream.resource_id("terminal").is_err());
    assert!(stream.set_resource("ssh", "ssh-session-b".into()).is_err());
    registry::remove(&id);
    assert!(registry::owned(&id, &token).is_err());
    assert!(stream.resource_id("ssh").is_err());
}

#[test]
fn cleanup_runs_once_even_when_open_finishes_after_close() {
    let stream = HostedStream::new();
    stream.close(CLOSED);
    let (send, receive) = std::sync::mpsc::channel();
    stream.set_cleanup(Box::new(move || {
        send.send(()).unwrap();
    }));
    receive.recv_timeout(Duration::from_secs(2)).unwrap();
    stream.close(CLOSED);
    assert!(receive.try_recv().is_err());
}

#[test]
fn abandoned_streams_expire_without_output_refreshing_the_lease() {
    let stream = HostedStream::new();
    stream.buffer.lock().unwrap().touched = Instant::now() - IDLE_LEASE;
    push(&stream, json!("still producing output"));
    assert!(stream.expired());
    stream.poll(0, Duration::ZERO).unwrap();
    assert!(!stream.expired());
}

#[test]
fn only_one_poll_and_a_bounded_number_of_operations_are_admitted() {
    let stream = HostedStream::new();
    stream.polling.store(true, Ordering::Release);
    assert!(stream.poll(0, Duration::ZERO).unwrap().retry);
    stream.polling.store(false, Ordering::Release);
    let guards = (0..MAX_OPERATIONS)
        .map(|_| stream.operation().unwrap())
        .collect::<Vec<_>>();
    assert!(stream.operation().is_err());
    assert_eq!(stream.operations.load(Ordering::Acquire), MAX_OPERATIONS);
    drop(guards);
    assert!(stream.operation().is_ok());
}
