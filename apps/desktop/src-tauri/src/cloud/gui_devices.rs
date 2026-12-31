use super::*;

/// Public computer information; cloud credentials never leave the native backend.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuiDevice {
    pub(crate) device_id: String,
    pub(crate) name: String,
    pub(crate) platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    capabilities: Option<Vec<String>>,
    ip_address: Option<std::net::IpAddr>,
    pub(crate) online: bool,
}

#[derive(Default, Deserialize)]
pub(super) struct DevicesResponse {
    devices: Vec<GuiDevice>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuiCloudIdentity {
    pub(crate) base_url: String,
    pub(crate) user_id: String,
}

/// Resolve both ends of a project connection from native state, never from a chat payload.
pub(crate) fn project_identity<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(GuiCloudIdentity, String), String> {
    let (settings, credentials) = cloud_snapshot(app)?;
    if !cloud_state(&settings, &credentials).authenticated {
        return Err(DirectoryError::Authentication.to_string());
    }
    let identity = GuiCloudIdentity {
        base_url: base_url(&settings)?.to_owned(),
        user_id: settings
            .cloud_user_id
            .ok_or_else(|| DirectoryError::Authentication.to_string())?,
    };
    Ok((identity, read_or_create_installation_state(app)?.device_id))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuiDeviceDirectory {
    pub(crate) identity: Option<GuiCloudIdentity>,
    current_device_id: String,
    current_device_name: Option<String>,
    current_device_platform: String,
    current_device_ip_address: Option<std::net::IpAddr>,
    pub(crate) devices: Vec<GuiDevice>,
    phones: Vec<GuiDevice>,
}

#[derive(Debug, thiserror::Error)]
pub(super) enum DirectoryError {
    #[error("请重新登录后查看其他电脑。")]
    Authentication,
    #[error("暂时无法读取电脑列表，请重试。")]
    Unavailable,
}

/// Ask the routing table which IPv4 interface it would use. UDP connect sends no packets.
pub(crate) fn local_device_ip() -> Option<std::net::IpAddr> {
    use std::net::{IpAddr, Ipv4Addr, UdpSocket};
    let routed = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .ok()
        .and_then(|socket| {
            socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
            Some(socket.local_addr().ok()?.ip())
        });
    routed
        .filter(|ip| !ip.is_loopback() && !ip.is_unspecified())
        .or_else(|| {
            csw_chat_connectivity::local_addresses()
                .ok()?
                .into_iter()
                .filter_map(|address| address.parse::<IpAddr>().ok())
                .min_by_key(|ip| !ip.is_ipv4())
        })
}

fn read_directory<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<GuiDeviceDirectory, DirectoryError> {
    let (mut settings, mut credentials) =
        cloud_snapshot(app).map_err(|_| DirectoryError::Unavailable)?;
    let response = if cloud_state(&settings, &credentials).authenticated {
        Some(load_devices(app, &mut settings, &mut credentials)?)
    } else {
        None
    };
    device_directory(app, &settings, response)
}

/// Use the same platform split and local device metadata for HTTP and pushed directories.
pub(super) fn device_directory<R: Runtime>(
    app: &tauri::AppHandle<R>,
    settings: &AppSettings,
    response: Option<DevicesResponse>,
) -> Result<GuiDeviceDirectory, DirectoryError> {
    let installation =
        read_or_create_installation_state(app).map_err(|_| DirectoryError::Unavailable)?;
    let mut directory = GuiDeviceDirectory {
        identity: None,
        current_device_id: installation.device_id,
        current_device_name: None,
        current_device_platform: installation.platform,
        current_device_ip_address: local_device_ip(),
        devices: Vec::new(),
        phones: Vec::new(),
    };
    let Some(response) = response else {
        return Ok(directory);
    };
    directory.identity = Some(GuiCloudIdentity {
        base_url: base_url(settings)
            .map_err(|_| DirectoryError::Authentication)?
            .to_owned(),
        user_id: settings
            .cloud_user_id
            .clone()
            .ok_or(DirectoryError::Authentication)?,
    });
    for device in response.devices {
        // Android hosts accept #@ requests, never desktop workspaces or desktop control sessions.
        if device.platform.trim().eq_ignore_ascii_case("android") {
            directory.phones.push(device);
            continue;
        }
        if device.device_id == directory.current_device_id {
            directory.current_device_name = Some(device.name);
        } else {
            directory.devices.push(device);
        }
    }
    Ok(directory)
}

fn load_devices<R: Runtime>(
    app: &tauri::AppHandle<R>,
    settings: &mut AppSettings,
    credentials: &mut CloudCredentials,
) -> Result<DevicesResponse, DirectoryError> {
    let client = api_client().map_err(|_| DirectoryError::Unavailable)?;
    let response = cloud_request(
        app,
        &client,
        settings,
        credentials,
        Method::GET,
        "/devices",
        None,
    )
    .map_err(|_| DirectoryError::Unavailable)?;
    if matches!(
        response.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ) {
        return Err(DirectoryError::Authentication);
    }
    response
        .error_for_status()
        .map_err(|_| DirectoryError::Unavailable)?
        .json()
        .map_err(|_| DirectoryError::Unavailable)
}

#[tauri::command]
pub(crate) async fn codex_gui_devices<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<GuiDeviceDirectory, String> {
    tauri::async_runtime::spawn_blocking(move || read_directory(&app))
        .await
        .map_err(|_| DirectoryError::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}
