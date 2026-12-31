use super::*;
use serde_json::json;
use tauri::ipc::InvokeResponseBody;

struct Session(Reader, Arc<HostedStream>);
impl Session {
    fn new() -> Self {
        let (id, token, stream) = registry::create().unwrap();
        Self(
            Reader {
                id,
                token,
                cursor: 0,
            },
            stream,
        )
    }
    fn reader(&self, cursor: u64) -> Reader {
        Reader {
            id: self.0.id.clone(),
            token: self.0.token.clone(),
            cursor,
        }
    }
    fn push(&self, value: serde_json::Value) {
        self.1
            .push("events", InvokeResponseBody::Json(value.to_string()))
            .unwrap();
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        registry::remove(&self.0.id);
    }
}

#[tokio::test]
async fn push_notifies_owners_and_stops_replaying_frames_after_a_browser_ack() {
    let session = Session::new();
    let mut pushes = pushed();
    assert!(push_batch(&[session.reader(0)]).unwrap().is_none());
    session.push(json!("first"));
    assert!(pushes.has_changed().unwrap());
    pushes.borrow_and_update();
    let replies = push_batch(&[session.reader(0)]).unwrap().unwrap();
    let events = &replies[0].poll.as_ref().unwrap().events;
    assert_eq!(events[0].sequence, 1);
    assert_eq!(events[0].payload, Some(json!("first")));
    assert!(push_batch(&[session.reader(1)]).unwrap().is_none());
    session.push(json!("second"));
    let replies = push_batch(&[session.reader(1)]).unwrap().unwrap();
    let events = &replies[0].poll.as_ref().unwrap().events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].sequence, 2);
}

#[test]
fn multiplexes_more_than_six_channels_and_wakes_for_the_last_reader() {
    let sessions: Vec<_> = (0..8).map(|_| Session::new()).collect();
    let readers = sessions.iter().map(|session| session.reader(0)).collect();
    let waiting = std::thread::spawn(move || poll(readers).unwrap());
    sessions[7].push(json!("ready"));
    let replies = waiting.join().unwrap();
    assert_eq!(replies.len(), 8);
    assert_eq!(
        replies[7].poll.as_ref().unwrap().events[0].payload,
        Some(json!("ready"))
    );
    assert!(replies[..7]
        .iter()
        .all(|reply| reply.poll.as_ref().unwrap().events.is_empty()));
}

#[test]
fn aggregate_payload_is_bounded_and_omitted_frames_remain_replayable() {
    let sessions = [Session::new(), Session::new()];
    for session in &sessions {
        session.push(json!("a".repeat(MAX_FRAME_BYTES - 2)));
    }
    let replies = poll(sessions.iter().map(|session| session.reader(0)).collect()).unwrap();
    let bytes: usize = replies
        .iter()
        .flat_map(|reply| &reply.poll.as_ref().unwrap().events)
        .map(|frame| frame.bytes)
        .sum();
    assert_eq!(bytes, MAX_FRAME_BYTES);
    assert_eq!(replies[0].poll.as_ref().unwrap().events.len(), 1);
    assert!(replies[1].poll.as_ref().unwrap().events.is_empty());
    assert!(sessions[1].1.poll(1, Duration::ZERO).is_err());
    let next = poll(vec![sessions[1].reader(0), sessions[0].reader(1)]).unwrap();
    assert_eq!(next[0].poll.as_ref().unwrap().events.len(), 1);
    assert!(next[1].poll.as_ref().unwrap().events.is_empty());
}

#[test]
fn owner_and_cursor_errors_do_not_drop_other_channels() {
    let sessions = [Session::new(), Session::new(), Session::new()];
    sessions[2].push(json!("healthy"));
    let mut wrong_owner = sessions[0].reader(0);
    wrong_owner.token = "wrong-owner".into();
    let replies = poll(vec![
        wrong_owner,
        sessions[1].reader(1),
        sessions[2].reader(0),
    ])
    .unwrap();
    assert_eq!(replies[0].error.as_deref(), Some(CLOSED));
    assert_eq!(replies[1].error.as_deref(), Some(CLOSED));
    assert_eq!(replies[2].poll.as_ref().unwrap().events.len(), 1);
    assert_eq!(sessions[0].1.buffer.lock().unwrap().acknowledged, 0);
}

#[test]
fn rejects_empty_oversized_or_duplicate_batches_before_acknowledging() {
    let session = Session::new();
    session.push(json!("output"));
    session.1.poll(0, Duration::ZERO).unwrap();
    assert!(poll(Vec::new()).is_err());
    assert!(poll((0..=MAX_STREAMS).map(|_| session.reader(1)).collect()).is_err());
    assert!(poll(vec![session.reader(1), session.reader(1)]).is_err());
    assert_eq!(session.1.buffer.lock().unwrap().acknowledged, 0);
}

#[test]
fn closed_and_busy_readers_keep_their_individual_status() {
    let sessions = [Session::new(), Session::new()];
    sessions[0].1.close(CLOSED);
    sessions[1]
        .1
        .polling
        .store(true, std::sync::atomic::Ordering::Release);
    let replies = poll(sessions.iter().map(|session| session.reader(0)).collect()).unwrap();
    assert!(replies[0].poll.as_ref().unwrap().closed);
    assert!(replies[1].poll.as_ref().unwrap().retry);
}
