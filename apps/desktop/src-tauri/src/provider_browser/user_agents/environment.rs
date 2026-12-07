use super::*;
use sha2::{Digest, Sha256};
use tauri::webview::WebviewBuilder;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Device {
    pub platform: String,
    pub viewport: Option<Viewport>,
    pub touch: Option<bool>,
    pub hardware_concurrency: Option<u16>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Viewport {
    pub width: u32,
    pub height: u32,
    pub dpr: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Environment {
    pub desktop: Device,
    pub mobile: Device,
    pub language: String,
    pub timezone: String,
    pub storage: String,
    pub proxy: String,
}
impl Environment {
    #[cfg(windows)]
    pub fn device(&self, mobile: bool) -> &Device {
        if mobile {
            &self.mobile
        } else {
            &self.desktop
        }
    }
    pub fn valid(&self) -> bool {
        matches!(
            self.storage.as_str(),
            "" | "shared" | "temporary" | "isolated"
        ) && (self.proxy.is_empty() || endpoint(&self.proxy).is_ok())
    }
}
fn endpoint(input: &str) -> Result<url::Url> {
    let url = url::Url::parse(input).map_err(|_| BrowserError::Invalid)?;
    if !matches!(url.scheme(), "http" | "socks5")
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.path(), "" | "/")
        || url.query().is_some()
        || url.fragment().is_some()
        || matches!(url.port_or_known_default(), None | Some(0))
        || url.host().is_none()
    {
        return Err(BrowserError::Invalid);
    }
    Ok(url)
}

/// WebView2 binds the proxy to the browser process. Distinct proxy arguments need distinct user data folders.
pub(in crate::provider_browser) fn builder(
    owner: &Webview,
    builder: WebviewBuilder<tauri::Wry>,
    private: bool,
) -> Result<WebviewBuilder<tauri::Wry>> {
    let cache = catalog::current(owner.app_handle())?;
    let Some(profile) = cache.active() else {
        return Ok(builder);
    };
    let env = &profile.environment;
    let isolated =
        matches!(env.storage.as_str(), "isolated" | "temporary") || !env.proxy.is_empty();
    if !isolated {
        return Ok(builder);
    }
    let hash = Sha256::digest(
        serde_json::to_vec(&(&cache.base, &cache.owner, &profile.id, &env.proxy, private))
            .map_err(|_| BrowserError::Invalid)?,
    );
    let dir = owner
        .path()
        .app_data_dir()
        .map_err(|_| BrowserError::Unavailable)?
        .join("browser-profiles")
        .join(hex::encode(hash));
    let builder = builder.data_directory(dir);
    #[cfg(target_os = "macos")]
    let builder = {
        if !objc2::available!(macos = 14.0) {
            return Err(BrowserError::Unavailable);
        }
        builder.data_store_identifier(hash[..16].try_into().map_err(|_| BrowserError::Invalid)?)
    };
    let temporary = private || env.storage == "temporary";
    let builder = builder
        .incognito(temporary)
        .browser_extensions_enabled(!temporary);
    if env.proxy.is_empty() {
        return Ok(builder);
    }
    #[cfg(windows)]
    {
        // Wry omits its proxy argument when the host supplies additional browser arguments.
        let proxy = endpoint(&env.proxy)?;
        let args = crate::webview_windows::browser_arguments(owner.config()).unwrap_or("");
        let host = proxy.host().ok_or(BrowserError::Invalid)?;
        let port = proxy.port_or_known_default().ok_or(BrowserError::Invalid)?;
        Ok(builder.additional_browser_args(&format!(
            "{args} --proxy-server={}://{host}:{port}",
            proxy.scheme()
        )))
    }
    #[cfg(target_os = "macos")]
    return Ok(builder); // Installed on the WKWebsiteDataStore before navigation.
    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(builder.proxy_url(endpoint(&env.proxy)?))
}
