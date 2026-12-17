use super::*;
use std::io::Read;

mod download;
mod download_operations;
mod http;
pub(super) use http::MailHttp;

const UNAVAILABLE: &str = "client.mail.unavailable";
const INVALID: &str = "client.mail.invalid";
const MAX_BODY: usize = 2 * 1024 * 1024;
// Each alternative can contain 512 KiB of text. JSON escaping may use six bytes per source byte.
const MAX_MESSAGE_JSON: usize = 6 * (2 * 512 * 1024 + 8 * 1024);
const MAX_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
pub(crate) const MAX_MAIL_SEND_JSON: usize = MAX_MESSAGE_JSON + 16 * 1024 * 1024 + 64 * 1024;

fn is_attachment(segments: &[&str]) -> bool {
    matches!(segments, ["accounts", id, "messages", uid, "attachments", part]
        if valid_id(id) && valid_id(uid) && part.len() <= 128 && part.split('.').all(|n|
            !n.is_empty() && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit())))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct MailboxRequest {
    method: String,
    path: String,
    body: Option<Value>,
    operation_id: Option<Uuid>,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn validated_method(request: &MailboxRequest) -> Result<Method, String> {
    let path = request.path.strip_prefix("/api/mailbox/").ok_or(INVALID)?;
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    if path.len() > 8192 || path.contains(['#', '\\']) || path.chars().any(char::is_control) {
        return Err(INVALID.into());
    }
    let segments: Vec<_> = route.split('/').collect();
    let list = matches!(segments.as_slice(), ["accounts", id, "messages"] if valid_id(id));
    let detail = matches!(segments.as_slice(), ["accounts", id, "messages", uid] if valid_id(id) && valid_id(uid));
    let preview = matches!(segments.as_slice(), ["accounts", id, "messages", uid, "preview"]
        if valid_id(id) && valid_id(uid));
    let receipt = matches!(segments.as_slice(), ["accounts", id, "messages", uid, "read"]
        if valid_id(id) && valid_id(uid));
    let all_providers = request.method == "GET" && route == "accounts" && query == "include=other";
    let quick_folders =
        query == "counts=quick" && matches!(segments.as_slice(), ["accounts", _, "folders"]);
    let attachment = is_attachment(&segments);
    if request.operation_id.is_some() && !(attachment || preview) {
        return Err(INVALID.into());
    }
    if !(query.is_empty()
        || list
        || detail
        || preview
        || receipt
        || attachment
        || all_providers
        || quick_folders)
    {
        return Err(INVALID.into());
    }
    let method = match (request.method.as_str(), segments.as_slice()) {
        ("GET", ["accounts"] | ["providers"] | ["unread"]) => Method::GET,
        ("GET", ["accounts", id, "folders"]) if valid_id(id) => Method::GET,
        ("GET", _) if list || detail || preview || attachment => Method::GET,
        ("POST", _) if receipt => Method::POST,
        ("POST", ["recipients", "search"]) => Method::POST,
        ("DELETE", ["accounts", id]) if valid_id(id) => Method::DELETE,
        ("POST", ["accounts"] | ["settings"] | ["oauth", "start" | "finish"]) => Method::POST,
        ("POST", ["accounts", id, "send" | "read-all"]) if valid_id(id) => Method::POST,
        _ => return Err(INVALID.into()),
    };
    let body_limit = if matches!(segments.as_slice(), ["accounts", _, "send"]) {
        if request
            .body
            .as_ref()
            .and_then(|v| v["attachments"].as_array())
            .is_some()
        {
            MAX_MAIL_SEND_JSON
        } else {
            MAX_MESSAGE_JSON
        }
    } else {
        MAX_BODY
    };
    if request.body.is_some() != (method == Method::POST)
        || request
            .body
            .as_ref()
            .is_some_and(|v| !v.is_object() || v.to_string().len() > body_limit)
    {
        return Err(INVALID.into());
    }
    Ok(method)
}

fn read_mail_response(response: CloudResponse) -> Result<Value, String> {
    let status = response.status();
    let mut bytes = Vec::new();
    response
        .take(MAX_MESSAGE_JSON as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    decode_json(status, &bytes)
}

fn decode_json(status: StatusCode, bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() > MAX_MESSAGE_JSON {
        return Err(UNAVAILABLE.into());
    }
    if status.is_success() && bytes.is_empty() {
        return Ok(Value::Null);
    }
    let payload: Value = serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?;
    if status.is_success() {
        return Ok(payload);
    }
    let key = payload
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or(UNAVAILABLE);
    Err(if key.starts_with("client.mail.") && key.len() < 64 {
        key
    } else {
        UNAVAILABLE
    }
    .into())
}

fn mail_session(
    app: &tauri::AppHandle,
    identity: &GuiCloudIdentity,
) -> Result<(AppSettings, CloudCredentials), String> {
    let (settings, credentials) = cloud_snapshot(app).map_err(|_| UNAVAILABLE)?;
    if base_url(&settings).ok() != Some(identity.base_url.as_str())
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err("client.mail.signIn".into());
    }
    secure_server(&identity.base_url)?;
    Ok((settings, credentials))
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MailboxRequest,
) -> Result<Value, String> {
    let method = validated_method(&request)?;
    let (mut settings, mut credentials) = mail_session(app, &identity)?;
    let client = crate::system_proxy::apply(Client::builder())
        .timeout(Duration::from_secs(60))
        .gzip(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let response = cloud_request(
        app,
        &client,
        &mut settings,
        &mut credentials,
        method,
        &request.path,
        request.body,
    )
    .map_err(|_| UNAVAILABLE)?;
    read_mail_response(response)
}

fn secure_server(base: &str) -> Result<(), String> {
    let url = url::Url::parse(base).map_err(|_| INVALID)?;
    let loopback = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(host)) => host == "localhost",
        None => false,
    };
    if !url.username().is_empty()
        || url.password().is_some()
        || !(url.scheme() == "https" || url.scheme() == "http" && loopback)
    {
        return Err("client.errorsCodexGui.useAServerAddressWithASecureConnection".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn cloud_cancel_mail_attachment(
    identity: GuiCloudIdentity,
    operation_id: Uuid,
) -> Result<(), String> {
    cloud_cancel_mail_read(identity, operation_id).await
}

#[tauri::command]
pub(crate) async fn cloud_cancel_mail_read(
    identity: GuiCloudIdentity,
    operation_id: Uuid,
) -> Result<(), String> {
    download_operations::cancel(&identity, operation_id).await
}

#[tauri::command]
pub(crate) async fn cloud_mailbox(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MailboxRequest,
) -> Result<Value, String> {
    if request.method == "GET" {
        validated_method(&request)?;
        let route = request.path.split('?').next().unwrap_or_default();
        let binary = route
            .strip_prefix("/api/mailbox/")
            .is_some_and(|path| is_attachment(&path.split('/').collect::<Vec<_>>()));
        let read = http::get(&app, &identity, &request.path, binary);
        return if binary || request.operation_id.is_some() {
            download_operations::run(&identity, request.operation_id, read).await
        } else {
            read.await
        };
    }
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operation_ids_only_cancel_previews_and_attachments() {
        for (method, suffix, expected) in [
            ("GET", "/preview", true),
            ("GET", "/attachments/2", true),
            ("GET", "", false), // opening a message may mark it read
            ("POST", "/read", false),
        ] {
            let request = MailboxRequest {
                method: method.into(),
                path: format!("/api/mailbox/accounts/u/messages/1.7{suffix}?folder=INBOX"),
                body: (method == "POST").then(|| json!({})),
                operation_id: Some(Uuid::new_v4()),
            };
            assert_eq!(validated_method(&request).is_ok(), expected);
        }
    }

    #[test]
    fn permits_only_mailbox_operations() {
        for (method, path, expected) in [
            (
                "GET",
                "/accounts/u/messages/1.7?folder=%E9%82%AE%E4%BB%B6",
                true,
            ),
            ("POST", "/oauth/finish", true),
            (
                "GET",
                "/accounts/u/messages?folder=INBOX&order=date&q=%E9%80%9A%E7%9F%A5",
                true,
            ),
            ("GET", "/accounts?include=other", true),
            ("GET", "/accounts/u/folders?counts=quick", true),
            ("GET", "/accounts/u/folders?counts=unknown", false),
            ("GET", "/accounts/u/folders?counts=quick&url=other", false),
            ("GET", "/unread", true),
            ("POST", "/recipients/search", true),
            ("GET", "/recipients/search", false),
            ("POST", "/settings", true),
            ("GET", "/settings", false),
            ("POST", "/accounts/u/read-all", true),
            ("GET", "/accounts/u/read-all", false),
            ("POST", "/accounts/u/read-all?folder=Sent", false),
            ("GET", "/accounts/u/messages/1.7/preview?folder=INBOX", true),
            ("POST", "/accounts/u/messages/1.7/read?folder=INBOX", true),
            ("GET", "/accounts/u/messages/1.7/read?folder=INBOX", false),
            (
                "POST",
                "/accounts/u/messages/1.7/preview?folder=INBOX",
                false,
            ),
            ("POST", "/unread", false),
            ("POST", "/accounts?include=other", false),
            ("GET", "/accounts?include=unknown", false),
            ("GET", "/accounts/%2e%2e/folders", false),
            ("GET", "/accounts/../folders", false),
            ("POST", "/accounts/u/messages", false),
            (
                "GET",
                "/accounts/u/messages/1.7/attachments/2.1?folder=INBOX",
                true,
            ),
            ("POST", "/accounts/u/messages/1.7/attachments/2", false),
            (
                "GET",
                "/accounts/u/messages/1.7/attachments/../folders",
                false,
            ),
            ("GET", "/accounts/u/messages/1.7/attachments/2.0", false),
            ("GET", "/providers?url=https://example.org", false),
        ] {
            let request = MailboxRequest {
                method: method.into(),
                path: format!("/api/mailbox{path}"),
                body: (method == "POST").then(|| json!({})),
                operation_id: None,
            };
            assert_eq!(validated_method(&request).is_ok(), expected);
        }
    }

    #[test]
    fn accepts_escaped_plain_and_html_within_the_send_budget() {
        let text = "\u{1f}".repeat(512 * 1024);
        let mut request = MailboxRequest {
            method: "POST".into(),
            path: "/api/mailbox/accounts/u/send".into(),
            body: Some(json!({ "body": text, "html": text })),
            operation_id: None,
        };
        assert_eq!(validated_method(&request), Ok(Method::POST));
        request.path = "/api/mailbox/accounts".into();
        assert!(validated_method(&request).is_err());
    }
}
