//! Agent Hub can bridge accepted turn/steer RPCs for models without a native interrupt.
use super::*;
use gui_runtime::PendingSteer;

pub(super) fn request(thread: &str, kind: &str) -> Value {
    let mut request = create(None, question());
    request["client_metadata"] = json!({
        "x-codex-turn-metadata":json!({
            "thread_id":thread,"turn_id":"turn-1","request_kind":kind
        }).to_string()
    });
    request
}

fn params() -> Value {
    json!({"threadId":"fixture-thread","expectedTurnId":"turn-1"})
}

#[test]
fn confirmed_steering_waits_for_the_wire_id_and_cannot_stop_a_later_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    let frame = request("fixture-thread", "turn");
    let capture = || PendingSteer::capture(fixture.app.handle(), "turn/steer", &params()).unwrap();
    let ack = json!({"turnId":"turn-1"});
    send(&mut client, frame.clone());
    let mut upstream = accept(&server, "sk-upstream");
    assert_eq!(read(&mut upstream)["input"], question());
    let delayed = capture();
    capture().accepted(&ack);
    steer::assert_quiet(&mut upstream);
    let created = events(1, false)[0].clone();
    send(&mut upstream, created.clone());
    assert_eq!(read(&mut client), created);
    send(&mut client, steer::interrupt("resp_1"));
    assert_eq!(read(&mut upstream), steer::interrupt("resp_1"));
    steer::assert_quiet(&mut upstream);
    for event in [steer::accepted("resp_1"), steer::interrupted("resp_1")] {
        send(&mut upstream, event.clone());
        assert_eq!(read(&mut client), event);
    }
    send(&mut client, frame);
    assert_eq!(read(&mut upstream)["input"], question());
    delayed.accepted(&ack);
    capture().accepted(&json!({"turnId":"wrong"}));
    capture().accepted(&json!({}));
    drop(capture());
    let reply = events(2, false);
    send(&mut upstream, reply[0].clone());
    assert_eq!(read(&mut client), reply[0]);
    steer::assert_quiet(&mut upstream);
    for event in reply.into_iter().skip(1) {
        send(&mut upstream, event.clone());
        assert_eq!(read(&mut client), event);
    }
}

#[test]
fn only_unambiguous_gui_turns_match_acknowledged_rpcs() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let external = configure(&fixture);
    let app = fixture.app.handle();
    let capture = |params: &Value| PendingSteer::capture(app, "turn/steer", params);
    let frame = request("fixture-thread", "turn");
    for (url, request) in [
        (&external, frame.clone()),
        (&fixture.base_url, request("different", "turn")),
        (&fixture.base_url, request("fixture-thread", "compact")),
        (&fixture.base_url, create(None, question())),
    ] {
        let mut client = connect(url, GUI_TOKEN).unwrap();
        send(&mut client, request);
        let mut upstream = accept(&server, "sk-upstream");
        read(&mut upstream);
        assert!(capture(&params()).is_none());
        finish(&mut upstream, &mut client, 1);
    }
    let open = || {
        let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
        send(&mut client, frame.clone());
        let mut upstream = accept(&server, "sk-upstream");
        read(&mut upstream);
        (client, upstream)
    };
    let (mut client, mut first) = open();
    assert!(capture(&params()).is_some());
    assert!(capture(&json!({"threadId":"fixture-thread","expectedTurnId":"other"})).is_none());
    assert!(capture(&json!({"threadId":"other","expectedTurnId":"turn-1"})).is_none());
    assert!(PendingSteer::capture(app, "turn/start", &params()).is_none());
    let (mut other, mut second) = open();
    assert!(capture(&params()).is_none());
    finish(&mut first, &mut client, 2);
    finish(&mut second, &mut other, 3);
}
