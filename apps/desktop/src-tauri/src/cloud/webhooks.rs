//! Account-wide inbox and hook administration. The renderer never receives account credentials.
use super::{base_url, cloud_request, cloud_snapshot, GuiCloudIdentity};
use reqwest::{blocking::Client, redirect::Policy, Method};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use uuid::Uuid;

const UNAVAILABLE: &str = "webhooks_unavailable";

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum HookRequest {
    Create {
        name: String,
        device_id: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
    },
    CreateUnbound {
        name: String,
    },
    SetTarget {
        id: Uuid,
        device_id: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
    },
    ClearTarget {
        id: Uuid,
    },
    Pending,
    InboxIndex {
        #[serde(skip_serializing_if = "Option::is_none")]
        cursor: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        search: Option<String>,
    },
    InboxHeaders {
        ids: Vec<Uuid>,
    },
    InboxStatuses {
        ids: Vec<Uuid>,
    },
    Older {
        id: Uuid,
    },
    Projects {
        device_id: Uuid,
        search: Option<String>,
        cursor: Option<String>,
    },
    SetProject {
        id: Uuid,
        cwd: String,
    },
    Rotate {
        id: Uuid,
    },
    Enable {
        id: Uuid,
    },
    Disable {
        id: Uuid,
    },
    Delete {
        id: Uuid,
    },
    Open {
        id: Uuid,
    },
    Resolve {
        id: Uuid,
    },
    Reopen {
        id: Uuid,
    },
    Remove {
        id: Uuid,
    },
    Conversations {
        id: Uuid,
        search: Option<String>,
        cursor: Option<String>,
    },
    TargetConversations {
        id: Uuid,
        device_id: Uuid,
        cwd: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        search: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cursor: Option<String>,
    },
    ForwardTo {
        id: Uuid,
        device_id: Uuid,
        cwd: String,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        thread_id: Option<String>,
    },
    Forward {
        id: Uuid,
        message: String,
        cwd: Option<String>,
        thread_id: Option<String>,
    },
}

impl HookRequest {
    fn valid_inbox_read(&self) -> bool {
        match self {
            Self::InboxIndex { search, cursor } => {
                cursor.as_ref().is_none_or(|s| s.len() <= 128)
                    && search
                        .as_ref()
                        .is_none_or(|s| s.len() <= 1024 && !s.contains('\0'))
            }
            Self::InboxHeaders { ids } | Self::InboxStatuses { ids } => {
                let limit = if matches!(self, Self::InboxHeaders { .. }) {
                    50
                } else {
                    200
                };
                (1..=limit).contains(&ids.len())
                    && !ids.iter().any(Uuid::is_nil)
                    && ids.iter().collect::<std::collections::HashSet<_>>().len() == ids.len()
            }
            _ => true,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct HookResponse {
    status: u16,
    data: Value,
}

/// Permit plain HTTP only for an isolated local server.
pub(crate) fn secure_endpoint(value: &str, socket: bool) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    let local = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(name)) => name == "localhost",
        None => return false,
    };
    let (secure, plain) = if socket {
        ("wss", "ws")
    } else {
        ("https", "http")
    };
    url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && (socket || url.query().is_none())
        && (url.scheme() == secure || url.scheme() == plain && local)
}

fn client() -> Result<Client, String> {
    // The relay waits up to 25 seconds for the PC. Never follow redirects with an inbox draft.
    crate::system_proxy::apply(Client::builder())
        .gzip(true)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(35))
        .build()
        .map_err(|_| UNAVAILABLE.to_owned())
}

fn exchange<R: Runtime>(
    app: &AppHandle<R>,
    identity: GuiCloudIdentity,
    request: Option<HookRequest>,
) -> Result<HookResponse, String> {
    let (mut settings, mut credentials) = cloud_snapshot(app)?;
    if base_url(&settings)? != identity.base_url
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !secure_endpoint(&identity.base_url, false)
        || request.as_ref().is_some_and(|r| !r.valid_inbox_read())
    {
        return Err(UNAVAILABLE.into());
    }
    let body = request
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| UNAVAILABLE)?;
    if body
        .as_ref()
        .is_some_and(|body| body.to_string().len() > 128 * 1024)
    {
        return Err(UNAVAILABLE.into());
    }
    let (method, path) = if body.is_some() {
        (Method::POST, "/api/v1/account/webhooks")
    } else {
        (Method::GET, "/api/v1/account/webhooks?inbox=index")
    };
    let response = cloud_request(
        app,
        &client()?,
        &mut settings,
        &mut credentials,
        method,
        path,
        body,
    )?;
    let status = response.status().as_u16();
    // Older hosts can return a text 404. Preserve its status without exposing a proxy error page.
    let data = match response.json::<Value>() {
        Ok(data) => data,
        Err(_) if status >= 400 => Value::Null,
        Err(_) => return Err(UNAVAILABLE.into()),
    };
    Ok(HookResponse { status, data })
}

#[tauri::command]
pub(crate) async fn cloud_webhooks<R: Runtime>(
    app: AppHandle<R>,
    identity: GuiCloudIdentity,
    request: Option<HookRequest>,
) -> Result<HookResponse, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| UNAVAILABLE.to_owned())?
        .map_err(|_| UNAVAILABLE.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::credential_tests::{respond, rotated_tokens, Fixture};
    use crate::cloud::HookSession;
    use serde_json::json;

    #[test]
    fn webhook_dashboard_opts_into_the_status_index() {
        let fixture = Fixture::new();
        let app = fixture.app.handle().clone();
        let identity = GuiCloudIdentity {
            base_url: fixture.url(),
            user_id: "first".to_owned(),
        };
        let task = std::thread::spawn(move || exchange(&app, identity, None));
        let request = fixture.recv("/api/v1/account/webhooks?inbox=index");
        assert_eq!(request.method(), &tiny_http::Method::Get);
        respond(request, 200, json!({"index":[]}));
        assert_eq!(task.join().unwrap().unwrap().data, json!({"index":[]}));
    }

    #[test]
    fn webhook_index_and_header_requests_are_bounded() {
        let id = Uuid::new_v4();
        for body in [
            json!({"action":"inboxIndex","search":"review"}),
            json!({"action":"inboxIndex","cursor":"next"}),
            json!({"action":"inboxHeaders","ids":[id]}),
            json!({"action":"inboxStatuses","ids":(0..200).map(|_| Uuid::new_v4()).collect::<Vec<_>>()}),
        ] {
            let request: HookRequest = serde_json::from_value(body.clone()).unwrap();
            assert!(request.valid_inbox_read());
            assert_eq!(serde_json::to_value(request).unwrap(), body);
        }
        for body in [
            json!({"action":"inboxIndex","search":"界".repeat(342)}),
            json!({"action":"inboxIndex","cursor":"x".repeat(129)}),
            json!({"action":"inboxHeaders","ids":[]}),
            json!({"action":"inboxStatuses","ids":[]}),
            json!({"action":"inboxStatuses","ids":[id,id]}),
            json!({"action":"inboxStatuses","ids":[Uuid::nil()]}),
            json!({"action":"inboxStatuses","ids":[id],"handled":true}),
            json!({"action":"inboxStatuses","ids":(0..201).map(|_| Uuid::new_v4()).collect::<Vec<_>>()}),
            json!({"action":"inboxHeaders","ids":[id,id]}),
            json!({"action":"inboxHeaders","ids":(0..51).map(|_| Uuid::new_v4()).collect::<Vec<_>>()}),
            json!({"action":"inboxHeaders","ids":[id],"deviceId":id}),
        ] {
            assert!(
                !serde_json::from_value::<HookRequest>(body).is_ok_and(|r| r.valid_inbox_read())
            );
        }
    }

    #[test]
    fn webhook_socket_survives_refresh_but_cannot_outlive_a_login() {
        let fixture = Fixture::new();
        let app = fixture.app.handle();
        let credentials = fixture.credentials();
        let session = HookSession::capture(&credentials).unwrap();
        assert!(session.current(app));
        let request = fixture.request("/protected");
        respond(fixture.recv("/protected"), 401, json!({}));
        respond(fixture.recv("/auth/refresh"), 200, rotated_tokens());
        respond(fixture.recv("/protected"), 200, json!({}));
        request.join().unwrap().unwrap();
        assert!(session.current(app));
        fixture.login("first");
        assert!(!session.current(app));
        let next = HookSession::capture(&fixture.credentials()).unwrap();
        fixture.login("second");
        assert!(!next.current(app));
    }

    #[test]
    fn webhook_creation_uses_the_owners_session_and_rejects_a_late_secret() {
        let fixture = Fixture::new();
        let device = Uuid::new_v4();
        let start = || {
            let app = fixture.app.handle().clone();
            let identity = GuiCloudIdentity {
                base_url: fixture.url(),
                user_id: "first".to_owned(),
            };
            std::thread::spawn(move || {
                tauri::async_runtime::block_on(cloud_webhooks(
                    app,
                    identity,
                    Some(HookRequest::Create {
                        name: "Dot".into(),
                        device_id: device,
                        cwd: None,
                    }),
                ))
            })
        };
        for changed in [false, true] {
            let task = start();
            let mut req = fixture.recv("/api/v1/account/webhooks");
            assert_eq!(req.method(), &tiny_http::Method::Post);
            assert!(req.headers().iter().any(
                |h| h.field.equiv("Authorization") && h.value.as_str() == "Bearer access-first"
            ));
            let data: Value = serde_json::from_reader(req.as_reader()).unwrap();
            assert_eq!(
                data,
                json!({"action": "create", "name": "Dot","deviceId":device})
            );
            if changed {
                fixture.login("second");
            }
            respond(req, 201, json!({"id": Uuid::new_v4(), "key": "test-only"}));
            let reply = task.join().unwrap();
            if changed {
                assert!(reply.is_err());
            } else {
                let response = reply.unwrap();
                assert_eq!(response.status, 201);
                assert_eq!(response.data["key"], "test-only");
            }
        }
    }

    #[test]
    fn never_send_secrets_over_unencrypted_remote_links() {
        for (url, socket, accepted) in [
            ("https://app.test", false, true),
            ("wss://app.test/device-switch", true, true),
            ("http://127.0.0.1:1234", false, true),
            ("ws://[::1]/device-switch", true, true),
            ("http://192.168.0.1", false, false),
            ("http://localhost.test", false, false),
            ("https://user:pass@example.com", false, false),
            ("https://example.com?device=other", false, false),
            ("https://example.com/#settings", false, false),
            ("ws://example.com", true, false),
            ("file:///test", false, false),
            ("wss://example.test", false, false),
        ] {
            assert_eq!(secure_endpoint(url, socket), accepted, "{url}");
        }
    }

    #[test]
    fn webhook_target_changes_are_explicit_and_typed() {
        let id = Uuid::new_v4();
        let device = Uuid::new_v4();
        for value in [
            json!({"action":"createUnbound","name":"Dot"}),
            json!({"action":"setTarget","id":id,"deviceId":device}),
            json!({"action":"setTarget","id":id,"deviceId":device,"cwd":"/repo"}),
            json!({"action":"clearTarget","id":id}),
        ] {
            let request: HookRequest = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), value);
        }
        for value in [
            json!({"action":"create","name":"Dot"}),
            json!({"action":"createUnbound","name":"Dot","cwd":"/repo"}),
            json!({"action":"setTarget","id":id}),
            json!({"action":"setTarget","id":id,"deviceId":"not-a-pc"}),
            json!({"action":"clearTarget","id":id,"deviceId":device}),
            json!({"action":"forward","id":id,"message":"go","deviceId":device}),
        ] {
            assert!(serde_json::from_value::<HookRequest>(value).is_err());
        }
    }

    #[test]
    fn webhook_forwarding_requires_an_explicit_entry_computer_and_project_scope() {
        let id = Uuid::new_v4();
        let device = Uuid::new_v4();
        for value in [
            json!({"action":"targetConversations","id":id,"deviceId":device,"cwd":""}),
            json!({"action":"targetConversations","id":id,"deviceId":device,"cwd":"/repo","search":"a","cursor":"b"}),
            json!({"action":"forwardTo","id":id,"deviceId":device,"cwd":"","message":"go"}),
            json!({"action":"forwardTo","id":id,"deviceId":device,"cwd":"/repo","threadId":"t","message":"more"}),
        ] {
            let request: HookRequest = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), value);
        }
        for value in [
            json!({"action":"targetConversations","deviceId":device,"cwd":""}),
            json!({"action":"targetConversations","id":id,"deviceId":device}),
            json!({"action":"forwardTo","id":id,"message":"go","cwd":"/repo"}),
            json!({"action":"forwardTo","id":id,"deviceId":"invalid","message":"go","cwd":""}),
            json!({"action":"forwardTo","id":id,"deviceId":device,"message":"go","cwd":null}),
            json!({"action":"forwardTo","id":id,"deviceId":device,"message":"go","cwd":"","owner":"other"}),
        ] {
            assert!(serde_json::from_value::<HookRequest>(value).is_err());
        }
    }

    #[test]
    fn admin_requests_cannot_escape_the_account_endpoint() {
        for value in [
            json!({"action":"create","name":"Dot","owner":"other"}),
            json!({"action":"rotate","id":"../another"}),
            json!({"action":"conversation.stop","turnId":"t"}),
            json!({"action":"get","url":"https://other.test"}),
            json!({"action":"conversations","deviceId":Uuid::new_v4()}),
            json!({"action":"projects","deviceId":"../pc"}),
            json!({"action":"setProject","id":Uuid::new_v4(),"cwd":"/code","deviceId":Uuid::new_v4()}),
        ] {
            assert!(serde_json::from_value::<HookRequest>(value).is_err());
        }
        let forward =
            json!({"action":"forward","id":Uuid::new_v4(),"message":"review","threadId":"thread"});
        let body: HookRequest = serde_json::from_value(forward).unwrap();
        assert_eq!(serde_json::to_value(body).unwrap()["threadId"], "thread");
    }
}
