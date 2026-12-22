//! A local landing page for the manual Google callback. Never exchange codes on a browser GET.
use super::{callback, Session, TTL};
use std::{
    sync::{Mutex, Weak},
    time::Duration,
};
use tiny_http::{Header, Method, Request, Response, Server};

pub(super) fn bind() -> Option<(Server, String)> {
    let server = Server::http(("127.0.0.1", 0)).ok()?;
    let address = server.server_addr().to_ip()?;
    Some((server, format!("http://{address}/callback")))
}

pub(super) fn serve(server: Server, session: Weak<Mutex<Session>>) {
    let _ = std::thread::Builder::new()
        .name("antigravity-callback".into())
        .spawn(move || {
            while let Ok(request) = server.recv_timeout(Duration::from_millis(250)) {
                let Some(session) = session.upgrade() else {
                    break;
                };
                let Ok(login) = session.lock() else { break };
                if login.cancelled || login.verifier.is_none() || login.started.elapsed() >= TTL {
                    break;
                }
                let Some(request) = request else { continue };
                let valid = matches_login(&request, &login);
                drop(login);
                if valid {
                    respond(request);
                    break;
                }
                let _ = request.respond(Response::empty(404));
            }
        });
}

fn matches_login(request: &Request, login: &Session) -> bool {
    let Some(query) = request.url().strip_prefix("/callback?") else {
        return false;
    };
    let mut hosts = request.headers().iter().filter(|h| h.field.equiv("Host"));
    let Some(host) = hosts.next() else {
        return false;
    };
    request.method() == &Method::Get
        && hosts.next().is_none()
        && format!("http://{}/callback", host.value.as_str()) == login.redirect
        && callback(
            &format!("{}?{query}", login.redirect),
            &login.state,
            &login.redirect,
        )
        .is_ok()
}

fn respond(request: Request) {
    let page = crate::storage::callback_page_copy(
        "Antigravity · Remote AI",
        "请回到 Remote AI 继续操作。",
    );
    let key = if cfg!(target_os = "macos") {
        "⌘"
    } else {
        "Ctrl+"
    };
    // Only trusted application copy goes into the page. Keep the code in the address bar.
    let body = format!(
        r#"<!doctype html><html lang="{}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>{}</title>
<style>body{{font:16px system-ui;margin:15vh auto;text-align:center;color-scheme:light dark}}
kbd{{display:inline-block;padding:.4em;border:1px solid;border-radius:6px}}</style>
<main><h1>{}</h1><p>{}</p><p><kbd>{key}L</kbd> → <kbd>{key}C</kbd> → Remote AI → <kbd>{key}V</kbd></p></main></html>"#,
        page.lang, page.title, page.title, page.message
    );
    let mut response = Response::from_string(body);
    for (name, value) in [
        ("Content-Type", "text/html; charset=utf-8"),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
        (
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        ),
    ] {
        response.add_header(Header::from_bytes(name, value).unwrap());
    }
    let _ = request.respond(response);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::antigravity_accounts::{login, tests::oauth};
    use reqwest::blocking::Client;

    #[test]
    fn only_the_matching_callback_gets_instructions_and_never_consumes_the_verifier() {
        let root = tempfile::tempdir().unwrap();
        let result = login::start(root.path(), None, oauth()).unwrap();
        let id = result["loginId"].as_str().unwrap();
        let auth = url::Url::parse(result["authorizationUrl"].as_str().unwrap()).unwrap();
        let params = auth
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        let redirect = &params["redirect_uri"];
        assert!(redirect.starts_with("http://127.0.0.1:"));
        let state = &params["state"];
        let input = format!("{redirect}?code=private-test-code&state={state}");
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        for request in [
            http.get(&input).header("Host", "wrong.test"),
            http.get(format!("{redirect}?state=wrong&code=bad")),
            http.post(&input),
            http.get(format!("{input}&code=duplicate")),
        ] {
            assert_eq!(request.send().unwrap().status(), 404);
        }
        let response = http.get(&input).send().unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["referrer-policy"], "no-referrer");
        assert!(response.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("text/html"));
        let page = response.text().unwrap();
        assert!(page.contains("Remote AI"));
        assert!(!page.contains("private-test-code"));
        assert!(!page.contains(state.as_ref()));
        assert!(login::find(root.path(), id)
            .unwrap()
            .lock()
            .unwrap()
            .verifier
            .is_some());
        assert!(callback(&input, state, super::super::client::REDIRECT).is_err());
        login::cancel(root.path(), id).unwrap();
    }
}
