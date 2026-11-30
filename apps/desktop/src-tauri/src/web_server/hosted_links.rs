use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const OPEN_ERROR: &str = "client.conversation.couldNotOpenTheLinkPleaseTryAgainShortly";
const MAX_URL_BYTES: usize = 8192;

fn validate_url(value: &str) -> Result<url::Url, String> {
    if value.len() > MAX_URL_BYTES || value.chars().any(char::is_control) {
        return Err(OPEN_ERROR.to_owned());
    }
    let url = url::Url::parse(value).map_err(|_| OPEN_ERROR.to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(OPEN_ERROR.to_owned());
    }
    Ok(url)
}

/// Called only by the authenticated HTTP request worker, away from the desktop UI thread.
pub(super) fn open(app: &AppHandle, value: String) -> Result<(), String> {
    let url = validate_url(&value)?;
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|_| OPEN_ERROR.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_web_links_but_rejects_local_execution_and_embedded_credentials() {
        for value in [
            "https://example.test/path?q=hello#section",
            "http://127.0.0.1:8080/",
        ] {
            assert!(validate_url(value).is_ok());
        }
        for value in [
            "file:///C:/private",
            "javascript:alert(1)",
            "shell:AppsFolder",
            "https://user:secret@example.test",
            "https://example.test/\nsecret",
        ] {
            assert!(validate_url(value).is_err());
        }
        assert!(validate_url(&format!(
            "https://example.test/{}",
            "a".repeat(MAX_URL_BYTES)
        ))
        .is_err());
    }
}
