use super::*;

fn running_thread() -> Value {
    let mut source = history();
    source["status"]["type"] = json!("active");
    source["turns"][1]["status"] = json!("inProgress");
    source
}

#[tokio::test]
async fn replacement_interrupts_the_confirmed_turn_and_rereads_before_rewind() {
    let mut edit = edit();
    edit.interrupt_turn_id = Some("last".into());
    let mut reads = 0;
    let mut calls = Vec::new();
    replace_message(&edit, json!({}), |method, params| {
        calls.push(method);
        std::future::ready(Ok(match method {
            "thread/resume" => json!({}),
            "thread/read" => {
                reads += 1;
                json!({"thread": if reads == 1 { running_thread() } else { history() }})
            }
            "turn/interrupt" => {
                assert_eq!(params, json!({"threadId":"thread","turnId":"last"}));
                json!({})
            }
            "thread/rollback" => json!({"thread": {"id":"thread","turns":[]}}),
            "turn/start" => {
                assert_eq!(
                    params["input"],
                    json!(edited_input(&history(), &edit).unwrap())
                );
                json!({"turn": {"id":"replacement"}})
            }
            _ => panic!("unexpected {method}"),
        }))
    })
    .await
    .unwrap();
    assert_eq!(
        calls,
        [
            "thread/resume",
            "thread/read",
            "turn/interrupt",
            "thread/read",
            "thread/rollback",
            "turn/start"
        ]
    );
}

#[tokio::test]
async fn never_interrupts_a_stale_target_or_rewinds_a_changed_conversation() {
    for (expected, item, after_stop) in [
        ("other", "question", false),
        ("last", "old", false),
        ("last", "question", true),
    ] {
        let mut edit = edit();
        edit.interrupt_turn_id = Some(expected.into());
        edit.item_id = item.into();
        let mut stopped = false;
        let result = replace_message(&edit, json!({}), |method, _| {
            let mut thread = running_thread();
            if stopped {
                thread["turns"][1]["items"][0]["id"] = json!("new-user");
                thread["turns"][1]["status"] = json!("completed");
                thread["status"]["type"] = json!("idle");
            }
            if method == "turn/interrupt" {
                assert!(after_stop && !stopped);
                stopped = true;
            } else {
                assert!(matches!(method, "thread/resume" | "thread/read"));
            }
            std::future::ready(Ok(json!({"thread":thread})))
        })
        .await;
        assert!(result.is_err());
        assert_eq!(stopped, after_stop);
    }
}
