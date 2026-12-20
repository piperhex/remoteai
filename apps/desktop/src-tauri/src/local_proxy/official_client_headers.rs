//! Forward a single User-Agent and originator to the official Codex endpoint.
use super::{OfficialHttpRequest, ORIGINATOR};
use crate::official_models::MIN_CODEX_MODEL_CLIENT_VERSION;
use reqwest::{blocking::RequestBuilder, header, Url};
use tiny_http::Method;

const LEGACY_USER_AGENT: &str = "codex_cli_rs/0.1.0";
const ORIGINATOR_HEADER: &str = "originator";

pub(super) fn cli_version<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> String {
    crate::codex_gui::releases::installed_version(app)
        .or_else(|| {
            super::resolve_paths(app)
                .ok()
                .map(|paths| crate::official_models::cached_client_version(&paths))
        })
        .unwrap_or_else(|| MIN_CODEX_MODEL_CLIENT_VERSION.to_owned())
}

fn client_header<'a>(headers: &'a [(String, String)], key: &str) -> Option<&'a (String, String)> {
    headers.iter().find(|(name, value)| {
        name.eq_ignore_ascii_case(key)
            && !value.trim().is_empty()
            && header::HeaderValue::from_str(value).is_ok()
    })
}

pub(super) fn identity_headers(headers: &[(String, String)]) -> Vec<(String, String)> {
    [header::USER_AGENT.as_str(), ORIGINATOR_HEADER]
        .into_iter()
        .filter_map(|name| client_header(headers, name))
        .cloned()
        .collect()
}

pub(super) fn apply<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: RequestBuilder,
    upstream: &OfficialHttpRequest<'_>,
) -> RequestBuilder {
    apply_with_version(request, upstream, || cli_version(app))
}

fn apply_with_version(
    request: RequestBuilder,
    upstream: &OfficialHttpRequest<'_>,
    cli_version: impl FnOnce() -> String,
) -> RequestBuilder {
    // Originator is skipped by the generic pass. Set one agent and only use the selected
    // account's own turn state, even when the caller retries after an account switch.
    let forwarded = upstream.headers.iter().filter(|(name, _)| {
        !name.eq_ignore_ascii_case(header::USER_AGENT.as_str())
            && !name.eq_ignore_ascii_case(super::official_affinity::TURN_STATE)
    });
    let originator = client_header(upstream.headers, ORIGINATOR_HEADER)
        .map_or(ORIGINATOR, |(_, value)| value.as_str());
    let request = super::apply_forward_headers(request, forwarded, true)
        .header(ORIGINATOR_HEADER, originator);
    if let Some((_, value)) = client_header(upstream.headers, header::USER_AGENT.as_str()) {
        return request.header(header::USER_AGENT, value.as_str());
    }
    let version = match upstream.method {
        Method::Post if super::is_responses_url(upstream.url) => Some(cli_version()),
        Method::Get => model_version(upstream.url),
        _ => None,
    };
    match version {
        Some(version) => request.header(header::USER_AGENT, format!("codex_cli_rs/{version}")),
        None => request.header(header::USER_AGENT, LEGACY_USER_AGENT),
    }
}

fn model_version(upstream_url: &str) -> Option<String> {
    let url = Url::parse(upstream_url).ok()?;
    if !matches!(
        url.path(),
        "/models" | "/v1/models" | "/backend-api/codex/models"
    ) {
        return None;
    }
    let version = url
        .query_pairs()
        .filter(|(name, _)| name == "client_version")
        .find_map(|(_, value)| semver::Version::parse(&value).ok())
        .map(|version| format!("{}.{}.{}", version.major, version.minor, version.patch))
        .unwrap_or_else(|| MIN_CODEX_MODEL_CLIENT_VERSION.to_string());
    Some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(url: &str, forwarded: &[(String, String)]) -> reqwest::blocking::Request {
        let upstream = OfficialHttpRequest {
            method: &Method::Get,
            url,
            headers: forwarded,
            body: &[],
        };
        apply_with_version(reqwest::blocking::Client::new().get(url), &upstream, || {
            panic!("model discovery must not read the installed CLI")
        })
        .build()
        .unwrap()
    }

    #[test]
    fn generated_model_requests_use_the_query_version() {
        for version in ["0.170.0", "0.170.0-alpha.2"] {
            let url =
                format!("https://chatgpt.com/backend-api/codex/models?client_version={version}");
            let request = request(&url, &[]);
            assert_eq!(
                request.headers()[header::USER_AGENT],
                "codex_cli_rs/0.170.0"
            );
            assert_eq!(
                request.headers().get_all(header::USER_AGENT).iter().count(),
                1
            );
            assert_eq!(request.url().as_str(), url);
        }
    }

    #[test]
    fn responses_with_a_client_agent_skip_version_lookup() {
        let client = reqwest::blocking::Client::new();
        let headers = [("User-Agent".to_owned(), "client/1.0 (terminal)".to_owned())];
        for path in ["responses", "responses/compact"] {
            let url = format!("https://chatgpt.com/backend-api/codex/{path}");
            let upstream = OfficialHttpRequest {
                method: &Method::Post,
                url: &url,
                headers: &headers,
                body: &[],
            };
            let request = apply_with_version(client.post(&url), &upstream, || {
                panic!("an existing UA should bypass all CLI and cache lookups")
            })
            .build()
            .unwrap();
            assert_eq!(
                request.headers()[header::USER_AGENT],
                "client/1.0 (terminal)"
            );
        }
    }

    #[test]
    fn forwarded_cli_identity_is_preserved_without_duplicate_headers() {
        let user_agent = "codex_cli_rs/0.170.0 (Windows 11; x86_64) WindowsTerminal";
        let request = request(
            "https://chatgpt.com/backend-api/codex/models?client_version=0.170.0",
            &[
                ("User-Agent".into(), user_agent.into()),
                ("Originator".into(), "custom_client".into()),
                ("originator".into(), "ignored".into()),
            ],
        );
        assert_eq!(request.headers()["originator"], "custom_client");
        assert_eq!(request.headers().get_all("originator").iter().count(), 1);
        assert_eq!(request.headers()[header::USER_AGENT], user_agent);
        assert_eq!(
            request.headers().get_all(header::USER_AGENT).iter().count(),
            1
        );
    }

    #[test]
    fn invalid_query_versions_cannot_become_header_values() {
        let request = request(
            "https://chatgpt.com/backend-api/codex/models?client_version=bad%0D%0Avalue",
            &[],
        );
        assert_eq!(
            request.headers()[header::USER_AGENT],
            format!(
                "codex_cli_rs/{}",
                crate::official_models::MIN_CODEX_MODEL_CLIENT_VERSION
            )
        );
    }

    #[test]
    fn other_endpoints_keep_their_existing_identity() {
        let request = request(
            "https://chatgpt.com/backend-api/codex/usage?client_version=0.170.0",
            &[],
        );
        assert_eq!(request.headers()[header::USER_AGENT], "codex_cli_rs/0.1.0");
    }
}
