use super::*;

pub(in crate::codex_gui) mod official;

#[test]
fn retry_stream_preserves_earlier_requests_and_routes_only_explicit_cancel() {
    for (cancel, method) in [
        (None, "gui/retryStream"),
        (Some(true), "gui/cancelConnectionRetry"),
    ] {
        let mut params = json!({"operation":"retryStream", "threadId":"thread", "turnId":"turn","errorId":"error"});
        if let Some(value) = cancel {
            params["cancel"] = value.into();
        }
        let request: crate::codex_gui::protocol::GuiRequest =
            serde_json::from_value(params).unwrap();
        let (actual, data) = request.into_rpc().unwrap();
        assert_eq!(actual, method);
        assert_eq!(
            data,
            json!({"threadId":"thread","turnId":"turn","errorId":"error"})
        );
    }
}

// A real pair of pipes, with lifecycle events before the start acknowledgement.
const CONNECTION_SERVER: &str = r#"
const lines = require('node:readline').createInterface({input:process.stdin});
const send = value => console.log(JSON.stringify(value));
const event = (method,params) => send({method,params:{threadId:'thread',...params}});
const error = {message:JSON.stringify({error:{code:'upstream_disconnected',
  message:'client.proxyWebSocket.interrupted',type:'invalid_request_error'},status:400,type:'error'})};
let cwd, latest, queue = [], repeat = false;
const starts = [];
function fail(id, omit=false) {
  event('turn/started',{turn:{id,status:'inProgress'}});
  event('error',{turnId:id,error,willRetry:false});
  latest = {id,status:'failed',error:omit?null:error};
  event('turn/completed',{turn:latest});
}
lines.on('line', line => {
  const {id,method,params} = JSON.parse(line);
  const reply = result => send({id,result});
  if (method === 'test/fail') {
    cwd=params.cwd; queue=params.queue??[]; repeat=params.repeat;
    fail(params.turn,params.omit);
    if(params.duplicate) event('turn/completed',{turn:latest});
  }
  if (method === 'test/starts') return reply(starts);
  if (method === 'test/change') latest={id:'newer',status:'completed'};
  if (method === 'thread/read') return reply({thread:{id:'thread',cwd,turns:[latest],status:{type:'idle'}}});
  if (method === 'thread/turns/list') return reply({data:[latest]});
  if (method === 'thread/queue/list') return reply({data:queue});
  if (method === 'thread/resume') return reply({thread:{id:'thread',cwd,status:{type:'systemError'}},
    model:'fixture',reasoningEffort:'high',approvalPolicy:'on-request',cwd,sandbox:{type:'readOnly'}});
  if (method === 'thread/unsubscribe') return reply({status:'notLoaded'});
  if (method === 'turn/start') {
    const turn={id:'continued-'+starts.length,status:'inProgress'};
    starts.push({params,at:Date.now()});
    if(repeat) fail(turn.id);
    else {
      event('turn/started',{turn});
      latest={...turn,status:'completed'};
      event('turn/completed',{turn:latest});
    }
    return reply({turn});
  }
  reply({});
});
"#;

async fn start_failure(client: &Client, turn: &str, extra: Value) -> Value {
    let mut request = json!({"turn":turn, "cwd":client.home});
    for (key, value) in extra.as_object().unwrap() {
        request[key] = value.clone();
    }
    client.request_raw("test/fail", request).await.unwrap();
    let error_id = client.error_history_record("thread", |turn| {
        turn.unwrap()["connectionRetry"]["errorId"].clone()
    });
    assert!(error_id.is_string());
    json!({"threadId":"thread","turnId":turn,"errorId":error_id})
}

async fn starts(client: &Client) -> Vec<Value> {
    client
        .request_raw("test/starts", json!({}))
        .await
        .unwrap()
        .as_array()
        .unwrap()
        .clone()
}

#[tokio::test]
async fn connection_retries_are_host_owned_and_cancellable_across_viewers() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let client = attach_server(app.handle(), home.path(), CONNECTION_SERVER).await;
    let cancelled = start_failure(&client, "cancel", json!({"omit":true})).await;
    let cancel = "gui/cancelConnectionRetry";
    assert_eq!(
        client.request(cancel, cancelled.clone()).await.unwrap(),
        true
    );
    assert_eq!(
        client.request(cancel, cancelled.clone()).await.unwrap(),
        false
    );
    assert!(
        client.error_history_record("thread", |turn| turn.unwrap()["connectionRetry"].is_null())
    );
    let manual = start_failure(&client, "manual", json!({})).await;
    assert_eq!(client.request(cancel, cancelled).await.unwrap(), false);
    let (one, two) = tokio::join!(
        client.request("gui/retryStream", manual.clone()),
        client.request("gui/retryStream", manual)
    );
    assert_ne!(one.unwrap(), two.unwrap());
    assert_eq!(starts(&client).await.len(), 1);
    let stopped = start_failure(&client, "stop", json!({})).await;
    client.request("turn/interrupt", stopped).await.unwrap();
    let queued = start_failure(&client, "queued", json!({"queue":[{"text":"new"}]})).await;
    assert_eq!(
        client.request("gui/retryStream", queued).await.unwrap(),
        false
    );
    let stale = start_failure(&client, "stale", json!({})).await;
    client.request_raw("test/change", json!({})).await.unwrap();
    assert_eq!(
        client.request("gui/retryStream", stale).await.unwrap(),
        false
    );
    let before = chrono::Utc::now().timestamp_millis();
    start_failure(&client, "auto", json!({"duplicate":true})).await;
    let calls = timeout(Duration::from_secs(8), async {
        loop {
            let calls = starts(&client).await;
            if calls.len() > 1 {
                return calls;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(calls.len(), 2);
    assert!(calls[1]["at"].as_i64().unwrap() - before >= 950);
    for call in calls {
        let params = &call["params"];
        assert_eq!(
            params["input"],
            json!([{"type":"text","text":"请继续完成刚才中断的任务。"}])
        );
        assert_eq!(params["effort"], "high");
        assert_eq!(params["approvalPolicy"], "on-request");
    }
    assert!(!client.connection_retries.pending().await);
    client.stop().await;
}

#[tokio::test]
#[ignore = "waits for five real Agent Hub continuation timers (26 seconds)"]
async fn connection_retries_stop_after_five_real_delays() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let client = attach_server(app.handle(), home.path(), CONNECTION_SERVER).await;
    let cursor = json!(web::poll(app.handle(), None, None).unwrap())["cursor"].clone();
    let mut previous = chrono::Utc::now().timestamp_millis();
    start_failure(&client, "first", json!({"repeat":true})).await;
    timeout(Duration::from_secs(50), async {
        while client.connection_retries.pending().await
            || !client.active_turns.lock().await.is_empty()
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let calls = starts(&client).await;
    assert_eq!(calls.len(), 5);
    for (call, delay) in calls.iter().zip([1, 3, 5, 7, 10]) {
        let time = call["at"].as_i64().unwrap();
        assert!(time - previous >= delay * 1000 - 50);
        previous = time;
    }
    let events = events(app.handle(), &cursor);
    let attempts: Vec<_> = events
        .iter()
        .filter(|event| event["method"] == "turn/completed")
        .map(|event| event["params"]["turn"]["connectionRetry"]["attempt"].clone())
        .collect();
    assert_eq!(json!(attempts), json!([1, 2, 3, 4, 5, null]));
    let alerts: Vec<_> = events
        .iter()
        .filter(|event| event["method"] == "turn/completed")
        .filter_map(|event| event["params"]["notificationEventId"].as_str())
        .collect();
    assert_eq!(alerts, ["continued-4"]);
    assert_eq!(
        events
            .iter()
            .filter(|event| event["method"] == "turn/connectionRetry/cleared")
            .count(),
        5
    );
    client.stop().await;
}
