use super::*;

const FAILED: &str = "client.projectBrowser.unableToCompleteTheActionPleaseTryAgain";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DeviceAction {
    ScreenStatus,
    ScreenOff,
    ScreenOn,
    Revoke,
    Remove,
}

impl DeviceAction {
    fn request(self, device_id: &str) -> Result<(Method, String, Option<Value>), String> {
        if device_id.is_empty()
            || device_id.len() > 128
            || !device_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(FAILED.into());
        }
        let device = format!("/devices/{device_id}");
        let screen = format!("{device}/screen-power");
        Ok(match self {
            Self::ScreenStatus => (Method::GET, screen, None),
            Self::ScreenOff => (Method::POST, screen, Some(json!({ "action": "off" }))),
            Self::ScreenOn => (Method::POST, screen, Some(json!({ "action": "on" }))),
            Self::Revoke => (Method::DELETE, format!("{device}/service-credential"), None),
            Self::Remove => (Method::DELETE, device, None),
        })
    }
}

fn exchange<R: Runtime>(
    app: &tauri::AppHandle<R>,
    identity: GuiCloudIdentity,
    device_id: String,
    action: DeviceAction,
) -> Result<Value, String> {
    let (method, path, body) = action.request(&device_id)?;
    let (mut settings, mut credentials) = cloud_snapshot(app)?;
    if base_url(&settings)? != identity.base_url
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err("client.app.pleaseSignInFirst".into());
    }
    let response = cloud_request(
        app,
        &api_client()?,
        &mut settings,
        &mut credentials,
        method,
        &path,
        body,
    )?;
    if !response.status().is_success() {
        let error = response.json::<Value>().unwrap_or_default();
        return Err(match error["message"].as_str() {
            Some("client.deviceScreen.updateRequired") => "client.deviceScreen.updateRequired",
            Some("client.deviceScreen.openComputerApp") => "client.deviceScreen.openComputerApp",
            _ => FAILED,
        }
        .into());
    }
    if matches!(action, DeviceAction::ScreenStatus) {
        let result: Value = response.json()?;
        return match result["state"].as_str() {
            Some(state @ ("on" | "off")) => Ok(json!({ "state": state })),
            _ => Err("client.deviceScreen.failed".into()),
        };
    }
    Ok(Value::Null)
}

#[tauri::command]
pub(crate) async fn cloud_device_action<R: Runtime>(
    app: tauri::AppHandle<R>,
    identity: GuiCloudIdentity,
    device_id: String,
    action: DeviceAction,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, device_id, action))
        .await
        .map_err(|_| FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::credential_tests::{respond, Fixture};

    #[test]
    fn actions_address_only_the_selected_device() {
        use DeviceAction::*;
        for (action, method, suffix, body) in [
            (ScreenStatus, Method::GET, "/screen-power", None),
            (
                ScreenOff,
                Method::POST,
                "/screen-power",
                Some(json!({"action":"off"})),
            ),
            (
                ScreenOn,
                Method::POST,
                "/screen-power",
                Some(json!({"action":"on"})),
            ),
            (Revoke, Method::DELETE, "/service-credential", None),
            (Remove, Method::DELETE, "", None),
        ] {
            assert_eq!(
                action.request("test-pc").unwrap(),
                (method, format!("/devices/test-pc{suffix}"), body)
            );
            assert!(action.request("../other").is_err());
        }
    }

    #[test]
    fn native_command_uses_the_selected_account_and_reads_the_host_state() {
        let fixture = Fixture::new();
        let identity = GuiCloudIdentity {
            base_url: fixture.url(),
            user_id: "first".into(),
        };
        let send = |action, identity| {
            let app = fixture.app.handle().clone();
            std::thread::spawn(move || {
                tauri::async_runtime::block_on(cloud_device_action(
                    app,
                    identity,
                    "fixture-pc".into(),
                    action,
                ))
            })
        };
        let read = send(DeviceAction::ScreenStatus, identity.clone());
        let request = fixture.recv("/devices/fixture-pc/screen-power");
        assert!(request
            .headers()
            .iter()
            .any(|h| h.field.equiv("Authorization") && h.value.as_str() == "Bearer access-first"));
        respond(request, 200, json!({"state":"off"}));
        assert_eq!(read.join().unwrap().unwrap(), json!({"state":"off"}));

        let restore = send(DeviceAction::ScreenOn, identity.clone());
        let mut command = fixture.recv("/devices/fixture-pc/screen-power");
        assert_eq!(command.method(), &tiny_http::Method::Post);
        let body: Value = serde_json::from_reader(command.as_reader()).unwrap();
        assert_eq!(body, json!({"action":"on"}));
        respond(command, 204, Value::Null);
        assert_eq!(restore.join().unwrap().unwrap(), Value::Null);

        let denied = send(
            DeviceAction::Remove,
            GuiCloudIdentity {
                user_id: "other".into(),
                ..identity
            },
        );
        assert_eq!(
            denied.join().unwrap().unwrap_err(),
            "client.app.pleaseSignInFirst"
        );
    }
}
