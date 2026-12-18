//! Report explicit Discover card activations independently of installation and daily activity.
use super::*;

const SIGNED_IN_PATH: &str = "/api/v1/discovery/clicks";
const GUEST_PATH: &str = "/api/v1/discovery/guest-clicks";
const UNAVAILABLE: &str = "discovery_click_unavailable";

/// Accept desktop navigation keys at the IPC boundary and send the same IDs as the mobile and web lists.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum DiscoveryCard {
    #[serde(alias = "remoteDesktop")]
    RemoteDesktop,
    #[serde(alias = "portMappings")]
    PortMappings,
    Ports,
    Ssh,
    #[serde(alias = "logDiagnostics")]
    LogDiagnostics,
    Coze,
    Sessions,
    #[serde(alias = "tokens")]
    TokenSummary,
    Totp,
    Mailbox,
    Notes,
    Workbooks,
    MindMap,
    Boards,
}

#[tauri::command]
pub(crate) async fn report_discovery_click<R: Runtime>(
    app: tauri::AppHandle<R>,
    card: DiscoveryCard,
) -> Result<(), String> {
    report(app, card, std::env::consts::OS).await
}

pub(crate) async fn report_hosted_discovery_click<R: Runtime>(
    app: tauri::AppHandle<R>,
    card: DiscoveryCard,
    mobile: bool,
) -> Result<(), String> {
    let platform = if mobile { "web-mobile" } else { "web-desktop" };
    report(app, card, platform).await
}

async fn report<R: Runtime>(
    app: tauri::AppHandle<R>,
    card: DiscoveryCard,
    platform: &'static str,
) -> Result<(), String> {
    if !telemetry_enabled() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || post_click(&app, card, platform))
        .await
        .map_err(|_| UNAVAILABLE.to_owned())?
        .map_err(|_| UNAVAILABLE.to_owned())
}

fn post_click<R: Runtime>(
    app: &tauri::AppHandle<R>,
    card: DiscoveryCard,
    platform: &str,
) -> Result<(), String> {
    let (mut settings, mut credentials) = cloud_snapshot(app)?;
    let client = api_client()?;
    let mut body = json!({ "card": card, "platform": platform });
    if cloud_state(&settings, &credentials).authenticated {
        cloud_request(
            app,
            &client,
            &mut settings,
            &mut credentials,
            Method::POST,
            SIGNED_IN_PATH,
            Some(body),
        )?
        .error_for_status()?;
        return Ok(());
    }
    body["deviceId"] = Value::String(read_or_create_installation_state(app)?.device_id);
    client
        .post(endpoint(&settings, GUEST_PATH)?)
        .json(&body)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| request_error("Discovery click", error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::credential_tests::Fixture;

    #[test]
    fn signed_in_click_uses_the_session_and_does_not_replay_as_guest_on_older_servers() {
        let fixture = Fixture::new();
        let app = fixture.app.handle().clone();
        let worker =
            std::thread::spawn(move || post_click(&app, DiscoveryCard::TokenSummary, "web-mobile"));
        let mut request = fixture.recv(SIGNED_IN_PATH);
        assert_eq!(request.method(), &tiny_http::Method::Post);
        assert!(request
            .headers()
            .iter()
            .any(|header| header.field.equiv("Authorization")
                && header.value.as_str() == "Bearer access-first"));
        let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
        assert_eq!(
            body,
            json!({"platform":"web-mobile", "card":"token-summary"})
        );
        request.respond(tiny_http::Response::empty(404)).unwrap();
        assert!(worker.join().unwrap().is_err());
        assert!(fixture.server.try_recv().unwrap().is_none());
    }

    #[test]
    fn guest_click_uses_the_current_installation_without_a_bearer_token() {
        let fixture = Fixture::new();
        let app = fixture.app.handle().clone();
        authentication_session::logout_local(&app).unwrap();
        let installation = read_or_create_installation_state(&app).unwrap();
        let worker = std::thread::spawn(move || {
            post_click(&app, DiscoveryCard::RemoteDesktop, std::env::consts::OS)
        });
        let mut request = fixture.recv(GUEST_PATH);
        assert_eq!(request.method(), &tiny_http::Method::Post);
        assert!(!request
            .headers()
            .iter()
            .any(|header| header.field.equiv("Authorization")));
        let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
        assert_eq!(
            body,
            json!({
                "deviceId":installation.device_id, "card":"remote-desktop", "platform":std::env::consts::OS
            })
        );
        request.respond(tiny_http::Response::empty(204)).unwrap();
        worker.join().unwrap().unwrap();
    }

    #[test]
    fn desktop_cards_use_canonical_discovery_ids_only() {
        for (page, id) in [
            ("remoteDesktop", "remote-desktop"),
            ("portMappings", "port-mappings"),
            ("logDiagnostics", "log-diagnostics"),
            ("tokens", "token-summary"),
            ("ports", "ports"),
            ("ssh", "ssh"),
            ("coze", "coze"),
            ("sessions", "sessions"),
            ("totp", "totp"),
            ("mailbox", "mailbox"),
            ("notes", "notes"),
            ("workbooks", "workbooks"),
            ("mind-map", "mind-map"),
            ("boards", "boards"),
        ] {
            let card = serde_json::from_value::<DiscoveryCard>(json!(page)).unwrap();
            assert_eq!(json!(card), id);
        }
        for invalid in ["pin", "discovery", "account", "file:///data", ""] {
            assert!(serde_json::from_value::<DiscoveryCard>(json!(invalid)).is_err());
        }
    }
}
