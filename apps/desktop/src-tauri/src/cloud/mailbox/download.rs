use super::*;
use reqwest::header::{ACCEPT, CONTENT_RANGE, CONTENT_TYPE};
use url::Url;

const MIME: &str = "application/octet-stream";
const TOO_LARGE: &str = "client.mail.attachmentTooLarge";
const SIGN_IN: &str = "client.mail.signIn";

async fn worker<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| UNAVAILABLE)?
}

pub(super) async fn attachment(
    app: &tauri::AppHandle,
    identity: &GuiCloudIdentity,
    path: &str,
) -> Result<Value, String> {
    let (app_ref, who) = (app.clone(), identity.clone());
    let (settings, mut credentials) = worker(move || mail_session(&app_ref, &who)).await?;
    let url = Url::parse(&endpoint(&settings, path)?).map_err(|_| INVALID)?;
    let client = crate::system_proxy::apply_async(reqwest::Client::builder(), &url)
        .await
        .map_err(|_| UNAVAILABLE)?
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let mut response = fetch(&client, &url, &credentials).await?;
    if response.status() == StatusCode::UNAUTHORIZED {
        drop(response);
        let app = app.clone();
        credentials = worker(move || refresh(&app, settings, credentials)).await?;
        response = fetch(&client, &url, &credentials).await?;
    }
    let bytes = read(response).await?;
    let app = app.clone();
    worker(move || {
        let result = json!({ "size": bytes.len(), "dataBase64": BASE64_STANDARD.encode(bytes) });
        ensure_cloud_session(&app, &credentials).map_err(|_| SIGN_IN)?;
        Ok(result)
    })
    .await
}

fn refresh(
    app: &tauri::AppHandle,
    mut settings: AppSettings,
    mut credentials: CloudCredentials,
) -> Result<CloudCredentials, String> {
    // Shared token rotation must finish once it starts, even if an individual download is cancelled.
    let client = crate::system_proxy::apply(Client::builder())
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| UNAVAILABLE)?;
    refresh_cloud_token(app, &client, &mut settings, &mut credentials).map_err(|_| SIGN_IN)?;
    Ok(credentials)
}

async fn fetch(
    client: &reqwest::Client,
    url: &Url,
    credentials: &CloudCredentials,
) -> Result<reqwest::Response, String> {
    let token = credentials.access_token.as_deref().ok_or(SIGN_IN)?;
    let mut request = client
        .get(url.clone())
        .bearer_auth(token)
        .header(ACCEPT, MIME);
    if let Some(device) = &credentials.device_id {
        request = request.header("X-Device-ID", device);
    }
    request.send().await.map_err(|_| UNAVAILABLE.into())
}

async fn read(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return Err(TOO_LARGE.into());
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next());
    if response.status() != StatusCode::OK
        || response.headers().contains_key(CONTENT_RANGE)
        || !mime.is_some_and(|mime| mime.trim().eq_ignore_ascii_case(MIME))
    {
        return Err(UNAVAILABLE.into());
    }
    let size = response.content_length();
    if size.is_some_and(|size| size > MAX_ATTACHMENT_BYTES as u64) {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_ATTACHMENT_BYTES {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if size.is_some_and(|size| size != bytes.len() as u64) {
        return Err(UNAVAILABLE.into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;
