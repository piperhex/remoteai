use super::*;
use std::io::Read;

const UNAVAILABLE: &str = "client.mail.unavailable";
const INVALID: &str = "client.mail.invalid";
const MAX_BODY: usize = 2 * 1024 * 1024;
const MAX_REPLY: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MailboxRequest {
    method: String,
    path: String,
    body: Option<Value>,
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
    let all_providers = request.method == "GET" && route == "accounts" && query == "include=other";
    if !(query.is_empty() || list || detail || all_providers) {
        return Err(INVALID.into());
    }
    let method = match (request.method.as_str(), segments.as_slice()) {
        ("GET", ["accounts"] | ["providers"]) => Method::GET,
        ("GET", ["accounts", id, "folders"]) if valid_id(id) => Method::GET,
        ("GET", _) if list || detail => Method::GET,
        ("DELETE", ["accounts", id]) if valid_id(id) => Method::DELETE,
        ("POST", ["accounts"] | ["oauth", "start" | "finish"]) => Method::POST,
        ("POST", ["accounts", id, "send"]) if valid_id(id) => Method::POST,
        _ => return Err(INVALID.into()),
    };
    if request.body.is_some() != (method == Method::POST)
        || request
            .body
            .as_ref()
            .is_some_and(|v| !v.is_object() || v.to_string().len() > MAX_BODY)
    {
        return Err(INVALID.into());
    }
    Ok(method)
}

fn read_mail_response(response: CloudResponse) -> Result<Value, String> {
    let status = response.status();
    let mut bytes = Vec::new();
    response
        .take(MAX_REPLY + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > MAX_REPLY {
        return Err(UNAVAILABLE.into());
    }
    if status.is_success() && bytes.is_empty() {
        return Ok(Value::Null);
    }
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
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

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MailboxRequest,
) -> Result<Value, String> {
    let method = validated_method(&request)?;
    let (mut settings, mut credentials) = cloud_snapshot(app).map_err(|_| UNAVAILABLE)?;
    if base_url(&settings).ok() != Some(identity.base_url.as_str())
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err("client.mail.signIn".into());
    }
    secure_server(&identity.base_url)?;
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
pub(crate) async fn cloud_mailbox(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MailboxRequest,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permits_only_mailbox_operations() {
        for (method, path, expected) in [
            (
                "GET",
                "/accounts/u/messages/1.7?folder=%E9%82%AE%E4%BB%B6",
                true,
            ),
            ("POST", "/oauth/finish", true),
            ("GET", "/accounts?include=other", true),
            ("POST", "/accounts?include=other", false),
            ("GET", "/accounts?include=unknown", false),
            ("GET", "/accounts/%2e%2e/folders", false),
            ("GET", "/accounts/../folders", false),
            ("POST", "/accounts/u/messages", false),
            ("GET", "/providers?url=https://example.org", false),
        ] {
            let request = MailboxRequest {
                method: method.into(),
                path: format!("/api/mailbox{path}"),
                body: (method == "POST").then(|| json!({})),
            };
            assert_eq!(validated_method(&request).is_ok(), expected);
        }
    }
}
