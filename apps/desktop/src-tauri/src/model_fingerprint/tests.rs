use super::*;
use jobs::Phase;
use serde_json::json;

fn selection() -> Selection {
    Selection {
        kind: Kind::Official,
        id: "one".into(),
        model: "model".into(),
    }
}

#[test]
fn never_accepts_a_prompt_endpoint_or_key_from_an_ipc_caller() {
    let mut body = json!({"action":"start", "runId":Uuid::new_v4(),
        "target":{"kind":"provider","id":"abc","model":"model"}});
    assert!(serde_json::from_value::<Request>(body.clone()).is_ok());
    for field in ["prompt", "baseUrl", "apiKey", "messages", "headers"] {
        let mut extra = body.clone();
        extra["target"][field] = json!("unexpected");
        assert!(serde_json::from_value::<Request>(extra).is_err());
    }
    body["dataUrl"] = json!("https://example.test");
    assert!(serde_json::from_value::<Request>(body).is_err());
}

#[test]
fn reads_json_and_streams_without_scoring_metadata_or_duplicate_events() {
    let responses = br#"data: {"type":"response.reasoning_text.delta","delta":"2,3"}
data: {"type":"response.output_text.delta","delta":"41,"}
data: {"type":"response.output_text.delta","delta":"51"}
data: {"type":"response.output_text.done","text":"41,51"}
data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"41,51"}]}]}}
"#;
    let chat = br#"data: {"choices":[{"delta":{"content":"41,"}}]}
data: {"choices":[{"delta":{"content":"51"}}]}
data: [DONE]
"#;
    for bytes in [
        responses.as_slice(),
        chat.as_slice(),
        br#"{"output":[{"type":"message","content":[{"type":"output_text","text":"41,51"}]}]}"#,
        br#"{"choices":[{"message":{"content":"41,51"}}]}"#,
    ] {
        assert_eq!(reply::parse(bytes).unwrap(), "41,51");
    }
}

#[test]
fn rejects_truncation_and_error_envelopes() {
    for bytes in [
        br#"{"error":{"message":"private"},"output_text":"42"}"#.as_slice(),
        br#"data: {"type":"response.output_text.delta","delta":"42"}"#,
        br#"{"status":"incomplete","output_text":"42"}"#,
        br#"{"choices":[{"finish_reason":"length","message":{"content":"42"}}]}"#,
        br#"data: {"type":"error"}"#,
        b"data: [DONE]",
        b"malformed",
        b"",
    ] {
        assert_eq!(reply::parse(bytes), Err(Failure::InvalidReply));
    }
}

#[test]
fn rejects_invalid_or_unbounded_job_inputs_before_reserving_the_host() {
    let state = Registry::default();
    assert!(matches!(
        state.begin(Uuid::nil(), &selection()),
        Err(Failure::Unavailable)
    ));
    for target in [
        Selection {
            id: "../account".into(),
            ..selection()
        },
        Selection {
            id: "a".repeat(257),
            ..selection()
        },
        Selection {
            model: "m".repeat(513),
            ..selection()
        },
        Selection {
            model: "   ".into(),
            ..selection()
        },
    ] {
        assert!(matches!(
            state.begin(Uuid::new_v4(), &target),
            Err(Failure::Unavailable)
        ));
    }
    assert!(state.begin(Uuid::new_v4(), &selection()).unwrap().1);
}

#[test]
fn invalid_sample_or_service_failure_stops_a_round_immediately() {
    for (reply, expected) in [
        (Err(Failure::Quota), Failure::Quota),
        (Ok("7".to_string()), Failure::Insufficient),
    ] {
        let state = Registry::default();
        let id = Uuid::new_v4();
        state.begin(id, &selection()).unwrap();
        let mut calls = 0;
        let result = round::run(&state, id, |_| {
            calls += 1;
            reply.clone()
        });
        state.finish(id, result);
        let progress = state.status(id).unwrap();
        assert_eq!(calls, 1);
        assert_eq!(progress.phase, Phase::Failed);
        assert_eq!(progress.failure, Some(expected));
        assert_eq!(progress.samples.len(), 1);
        assert!(progress.analysis.is_none());
    }
}

#[test]
fn running_round_is_single_flight_and_idempotent() {
    let state = Registry::default();
    let id = Uuid::new_v4();
    let mut target = selection();
    assert!(state.begin(id, &target).unwrap().1);
    assert!(!state.begin(id, &target).unwrap().1);
    assert!(matches!(
        state.begin(Uuid::new_v4(), &target),
        Err(Failure::Busy)
    ));
    target.id = "other".into();
    assert!(matches!(
        state.begin(id, &target),
        Err(Failure::Unavailable)
    ));
    assert_eq!(state.cancel(id).unwrap().phase, Phase::Cancelling);
    let result = round::run(&state, id, |_| panic!("cancelled run submitted a probe"));
    state.finish(id, result);
    assert_eq!(state.status(id).unwrap().phase, Phase::Cancelled);
    assert!(state.begin(Uuid::new_v4(), &target).unwrap().1);
}

#[test]
fn successful_round_exposes_only_aggregate_metrics_and_five_candidates() {
    let state = Registry::default();
    let id = Uuid::new_v4();
    state.begin(id, &selection()).unwrap();
    let samples: Vec<remoteai_dubias::Output> = serde_json::from_str(include_str!(
        "../../../../../packages/dubias/tests/haiku.json"
    ))
    .unwrap();
    let mut calls = 0;
    let result = round::run(&state, id, |prompt| {
        assert!(!prompt.contains("example.test"));
        assert_eq!(state.status(id).unwrap().samples.len(), calls);
        let reply = samples[calls].text.clone();
        calls += 1;
        Ok(reply)
    });
    state.finish(id, result);
    let progress = state.status(id).unwrap();
    assert_eq!(calls, 3);
    assert_eq!(progress.phase, Phase::Complete);
    let value = serde_json::to_value(progress).unwrap();
    assert_eq!(value["analysis"]["candidates"].as_array().unwrap().len(), 5);
    assert_eq!(value["analysis"]["usedSamples"], 3);
    assert!(value["samples"][0].get("text").is_none());
    assert!(value.get("target").is_none());
    assert!(!state.begin(id, &selection()).unwrap().1);
}

#[test]
fn cancellation_during_sample_prevents_further_requests() {
    let state = Registry::default();
    let id = Uuid::new_v4();
    state.begin(id, &selection()).unwrap();
    let mut calls = 0;
    let result = round::run(&state, id, |_| {
        calls += 1;
        state.cancel(id)?;
        Ok("42, ".repeat(310))
    });
    state.finish(id, result);
    assert_eq!(calls, 1);
    assert_eq!(state.status(id).unwrap().phase, Phase::Cancelled);
}
