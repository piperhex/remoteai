//! The connection pool lives only for this login. Credentials are supplied per request.
use super::*;
use reqwest::{header::ACCEPT, Proxy, Url};

const SIGN_IN: &str = "client.mail.signIn";

#[derive(Default)]
pub(in crate::cloud) struct MailHttp(Mutex<Option<(Option<Url>, reqwest::Client)>>);

impl std::fmt::Debug for MailHttp {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("MailHttp")
    }
}

impl MailHttp {
    fn client(&self, proxy: Option<Url>) -> Result<reqwest::Client, String> {
        let mut slot = self.0.lock().map_err(|_| UNAVAILABLE)?;
        if let Some((previous, client)) = &*slot {
            if previous == &proxy {
                return Ok(client.clone());
            }
        }
        // Re-resolve the full target for each GET, including PAC rules. Never follow redirects.
        let target = proxy.clone();
        let client = reqwest::Client::builder()
            .no_proxy()
            .proxy(Proxy::custom(move |_| target.clone()))
            .redirect(reqwest::redirect::Policy::none())
            .pool_idle_timeout(Duration::from_secs(45))
            .pool_max_idle_per_host(6)
            .gzip(true)
            .build()
            .map_err(|_| UNAVAILABLE)?;
        *slot = Some((proxy, client.clone()));
        Ok(client)
    }
}

async fn worker<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| UNAVAILABLE)?
}

pub(super) async fn get(
    app: &tauri::AppHandle,
    identity: &GuiCloudIdentity,
    path: &str,
    binary: bool,
) -> Result<Value, String> {
    let (app_ref, who, path) = (app.clone(), identity.clone(), path.to_owned());
    let prepare = worker(move || {
        let (settings, mut credentials) = mail_session(&app_ref, &who)?;
        let url = Url::parse(&endpoint(&settings, &path)?).map_err(|_| INVALID)?;
        let proxy = crate::system_proxy::proxy_for_target(&url);
        let session = credentials.session.as_ref().ok_or(SIGN_IN)?;
        let client = session.epoch.mail_http.client(proxy)?;
        prepare_cloud_request(&app_ref, &settings, &mut credentials).map_err(|_| SIGN_IN)?;
        Ok((settings, credentials, url, client))
    });
    let (settings, mut credentials, url, client) =
        tokio::time::timeout(Duration::from_secs(10), prepare)
            .await
            .map_err(|_| UNAVAILABLE)??;
    let mut response = fetch(&client, &url, &credentials, binary).await?;
    if response.status() == StatusCode::UNAUTHORIZED {
        drop(response);
        let app = app.clone();
        credentials = worker(move || refresh(&app, settings, credentials)).await?;
        response = fetch(&client, &url, &credentials, binary).await?;
    }
    let status = response.status();
    let bytes = if binary {
        download::read(response).await?
    } else {
        read_json(response).await?
    };
    let app = app.clone();
    worker(move || {
        let result = if binary {
            Ok(json!({ "size": bytes.len(), "dataBase64": BASE64_STANDARD.encode(bytes) }))
        } else {
            decode_json(status, &bytes)
        };
        ensure_cloud_session(&app, &credentials).map_err(|_| SIGN_IN)?;
        result
    })
    .await
}

fn refresh(
    app: &tauri::AppHandle,
    mut settings: AppSettings,
    mut credentials: CloudCredentials,
) -> Result<CloudCredentials, String> {
    // A shared token rotation must finish even if one preview or download is cancelled.
    let client = crate::system_proxy::apply(Client::builder())
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| UNAVAILABLE)?;
    refresh_cloud_token(app, &client, &mut settings, &mut credentials).map_err(|_| SIGN_IN)?;
    prepare_cloud_request(app, &settings, &mut credentials).map_err(|_| SIGN_IN)?;
    Ok(credentials)
}

async fn fetch(
    client: &reqwest::Client,
    url: &Url,
    credentials: &CloudCredentials,
    binary: bool,
) -> Result<reqwest::Response, String> {
    let token = credentials.access_token.as_deref().ok_or(SIGN_IN)?;
    let mut request = client
        .get(url.clone())
        .bearer_auth(token)
        .timeout(Duration::from_secs(if binary { 120 } else { 60 }))
        .header(
            ACCEPT,
            if binary {
                download::MIME
            } else {
                "application/json"
            },
        );
    if let Some(device) = &credentials.device_id {
        request = request.header("X-Device-ID", device);
    }
    request.send().await.map_err(|_| UNAVAILABLE.into())
}

async fn read_json(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_MESSAGE_JSON as u64)
    {
        return Err(UNAVAILABLE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_MESSAGE_JSON {
            return Err(UNAVAILABLE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;
