use super::*;
use crate::{
    antigravity_accounts::{client, login, tests::oauth},
    storage::InterfaceLanguage,
};
use reqwest::{blocking::Client, Version};
use std::time::Instant;

struct Pending {
    root: tempfile::TempDir,
    id: String,
    redirect: String,
    state: String,
    http: Client,
}

impl Pending {
    fn start() -> Self {
        let root = tempfile::tempdir().unwrap();
        let result = login::start(root.path(), None, oauth()).unwrap();
        let auth = url::Url::parse(result["authorizationUrl"].as_str().unwrap()).unwrap();
        let params = auth
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        assert!(params["redirect_uri"].starts_with("http://127.0.0.1:"));
        Self {
            root,
            id: result["loginId"].as_str().unwrap().to_owned(),
            redirect: params["redirect_uri"].to_string(),
            state: params["state"].to_string(),
            http: Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(6))
                .build()
                .unwrap(),
        }
    }

    fn url(&self, query: &str) -> String {
        format!("{}?state={}&{query}", self.redirect, self.state)
    }

    fn terminal_page(&self, url: &str) -> String {
        let response = self.http.get(url).send().unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.version(), Version::HTTP_10);
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["referrer-policy"], "no-referrer");
        assert_eq!(
            response.headers()["content-type"],
            "text/html; charset=utf-8"
        );
        assert!(response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("default-src 'none'"));
        let page = response.text().unwrap();
        assert!(page.contains("Remote AI"));
        assert!(!page.contains(&self.state));
        assert!(!page.contains("<script"));
        // The browser's pool must discard the socket, even if the request asked for keep-alive.
        // Wait until the port closes to avoid racing tiny_http's asynchronous accept thread.
        let address = url::Url::parse(url).unwrap().socket_addrs(|| None).unwrap()[0];
        let deadline = Instant::now() + Duration::from_secs(3);
        while std::net::TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                Instant::now() < deadline,
                "listener still accepting connections"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let error = self.http.get(url).send().unwrap_err();
        assert!(
            error.is_connect() && !error.is_timeout(),
            "reload must fail promptly"
        );
        page
    }
}

#[test]
fn only_the_matching_callback_gets_instructions_and_never_consumes_the_verifier() {
    let pending = Pending::start();
    let input = pending.url("code=private-test-code");
    let http = &pending.http;
    for request in [
        http.get(&input).header("Host", "wrong.test"),
        http.get(format!("{}?state=wrong&code=bad", pending.redirect)),
        http.get(input.replace("/callback?", "/other?")),
        http.post(&input),
        http.head(&input),
        http.get(pending.url("code=%20")),
        http.get(format!("{input}&code=duplicate")),
    ] {
        assert_eq!(request.send().unwrap().status(), 404);
    }
    let page = pending.terminal_page(&input);
    assert!(page.contains("<kbd>"));
    assert!(!page.contains("private-test-code"));
    let session = login::find(pending.root.path(), &pending.id).unwrap();
    assert!(session.lock().unwrap().verifier.is_some());
    assert!(callback(&input, &pending.state, client::REDIRECT).is_err());
    login::cancel(pending.root.path(), &pending.id).unwrap();
}

#[test]
fn only_an_unambiguous_matching_error_ends_the_session_and_shows_retry_instructions() {
    let pending = Pending::start();
    let denial = pending.url("error=access_denied&error_description=private-detail");
    for url in [
        denial.replace(&pending.state, "wrong"),
        format!("{denial}&state={}", pending.state),
        format!("{denial}&code=ambiguous"),
        format!("{denial}&error=duplicate"),
        pending.url("error="),
        pending.url("error=%20"),
    ] {
        assert_eq!(pending.http.get(url).send().unwrap().status(), 404);
    }
    let page = pending.terminal_page(&denial);
    assert!(page.contains(copy::for_language(InterfaceLanguage::Zh).retry));
    assert!(!page.contains("<kbd>"));
    assert!(!page.contains("access_denied"));
    assert!(!page.contains("private-detail"));
    assert!(matches!(
        login::find(pending.root.path(), &pending.id),
        Err(Error::Expired)
    ));
}

#[test]
fn callback_pages_use_each_released_language_and_follow_the_browser_theme() {
    for (language, tag) in [
        (InterfaceLanguage::En, "en"),
        (InterfaceLanguage::Zh, "zh-CN"),
        (InterfaceLanguage::Ja, "ja"),
        (InterfaceLanguage::Ru, "ru"),
    ] {
        let text = copy::for_language(language);
        let ready = Page::Ready.render(language);
        let incomplete = Page::Incomplete.render(language);
        for html in [&ready, &incomplete] {
            assert!(html.contains(&format!(r#"<html lang="{tag}">"#)));
            assert!(html.contains(r#"<meta name="color-scheme" content="light dark">"#));
            assert!(html.contains("prefers-color-scheme: dark"));
        }
        assert!(ready.contains(text.instructions) && ready.contains(text.privacy));
        assert!(incomplete.contains(text.incomplete) && incomplete.contains(text.retry));
        assert!(!incomplete.contains(text.instructions));
        if language == InterfaceLanguage::En {
            assert!(![
                text.title,
                text.instructions,
                text.privacy,
                text.incomplete,
                text.retry
            ]
            .iter()
            .any(|s| s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))));
        }
    }
}
