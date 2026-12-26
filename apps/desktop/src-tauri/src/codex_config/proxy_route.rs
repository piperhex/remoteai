//! The built-in provider sends the signed-in user's bearer. A distinct loopback
//! path lets the proxy authenticate it separately from ordinary API clients.
use super::*;

pub(crate) const OFFICIAL_PROXY_PREFIX: &str = "/codex-switch-official";
const OPENAI_BASE: &str = "openai_base_url";
const LOOPBACK_PREFIX: &str = "http://127.0.0.1:";

#[derive(Clone, Copy)]
pub(crate) struct ProxyRoute<'a> {
    pub(crate) port: u16,
    pub(crate) use_openai: bool,
    pub(crate) backup: Option<&'a str>,
}

pub(crate) fn local_base_url(port: u16) -> String {
    format!("{LOOPBACK_PREFIX}{port}/v1")
}

pub(crate) fn official_base_url(port: u16) -> String {
    format!("{LOOPBACK_PREFIX}{port}{OFFICIAL_PROXY_PREFIX}/v1")
}

fn port(url: &str) -> Option<u16> {
    let (port, _) = url.strip_prefix(LOOPBACK_PREFIX)?.split_once('/')?;
    port.parse().ok().filter(|port| *port != 0)
}

fn is_local_base_url(url: &str) -> bool {
    port(url).is_some_and(|port| local_base_url(port) == url)
}

fn is_official_base_url(url: &str) -> bool {
    port(url).is_some_and(|port| official_base_url(port) == url)
}

pub(crate) fn managed_alias(document: &DocumentMut) -> bool {
    let Some(table) = local_proxy_table(document) else {
        return false;
    };
    table
        .get("base_url")
        .and_then(Item::as_str)
        .is_some_and(is_local_base_url)
        && (table
            .get("http_headers")
            .and_then(|headers| headers.get(LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER))
            .and_then(Item::as_str)
            == Some(LOCAL_PROXY_TOKEN)
            || table
                .get("experimental_bearer_token")
                .and_then(Item::as_str)
                == Some(LOCAL_PROXY_TOKEN)
            || table
                .get("auth")
                .and_then(|auth| auth.get("args"))
                .and_then(|args| args.get(0))
                .and_then(Item::as_str)
                == Some(TOKEN_COMMAND_ARGUMENT))
}

pub(super) fn managed_base(document: &DocumentMut) -> bool {
    let Some(url) = document.get(OPENAI_BASE).and_then(Item::as_str) else {
        return false;
    };
    // Recognize the pre-fix manual workaround only alongside our matching proxy table.
    is_official_base_url(url)
        || (managed_alias(document)
            && local_proxy_table(document)
                .and_then(|table| table.get("base_url"))
                .and_then(Item::as_str)
                == Some(url))
}

pub(crate) fn uses_official_proxy(content: &str) -> bool {
    parse_document(content).is_ok_and(|doc| {
        doc.get("model_provider").and_then(Item::as_str) == Some(OFFICIAL_PROVIDER_ID)
            && doc
                .get(OPENAI_BASE)
                .and_then(Item::as_str)
                .is_some_and(is_official_base_url)
    })
}

pub(crate) fn remove_imported_proxy_base(document: &mut DocumentMut) {
    if managed_base(document) {
        document.remove(OPENAI_BASE);
    }
}

pub(super) fn release_base(document: &mut DocumentMut, backup: Option<&DocumentMut>) {
    if !managed_base(document) {
        return;
    }
    if let Some(item) = backup
        .filter(|doc| !managed_base(doc))
        .and_then(|doc| doc.get(OPENAI_BASE))
    {
        document[OPENAI_BASE] = item.clone();
    } else {
        document.remove(OPENAI_BASE);
    }
}

fn can_use_builtin(document: &DocumentMut, backup: Option<&DocumentMut>) -> bool {
    if document
        .get("model_providers")
        .and_then(|providers| providers.get(OFFICIAL_PROVIDER_ID))
        .is_some()
    {
        return false;
    }
    // Never overwrite an unbacked value or an edit made while the proxy was active.
    match document.get(OPENAI_BASE) {
        None => true,
        Some(_) if managed_base(document) => true,
        Some(item) => item.as_str().is_some_and(|url| {
            backup
                .and_then(|doc| doc.get(OPENAI_BASE))
                .and_then(Item::as_str)
                == Some(url)
        }),
    }
}

pub(super) fn select_provider(
    document: &mut DocumentMut,
    options: &LocalProxyConfig<'_>,
) -> Result<(), ConfigError> {
    let route = options.route;
    let backup = route.backup.map(parse_document).transpose()?;
    let use_openai = route.use_openai
        && options.requires_openai_auth
        && can_use_builtin(document, backup.as_ref());
    let id = if use_openai {
        set_root_value(
            document,
            OPENAI_BASE,
            Value::from(official_base_url(route.port)),
        );
        OFFICIAL_PROVIDER_ID
    } else {
        release_base(document, backup.as_ref());
        LOCAL_PROXY_PROVIDER_ID
    };
    set_root_value(document, "model_provider", Value::from(id));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(current: &str, backup: Option<&str>, port: u16, use_openai: bool) -> String {
        let options = LocalProxyConfig {
            route: ProxyRoute {
                port,
                use_openai,
                backup,
            },
            requires_openai_auth: true,
            ..super::super::tests::proxy_options()
        };
        apply_local_proxy(current, &options).unwrap()
    }

    #[test]
    fn official_round_trip_preserves_custom_provider_url_and_user_edits() {
        let source = r#"model_provider = 'acme'
openai_base_url = 'https://company.example/v1' # custom endpoint
model = 'my-model'
model_catalog_json = 'mine.json'
[model_providers.acme]
name = 'Acme'
base_url = 'https://acme.example/v1'
[features]
js_repl = true
"#;
        let backup = Some(source);
        let first = apply(source, backup, 15432, true);
        assert!(uses_official_proxy(&first));
        assert!(contains_local_proxy(&first));
        assert!(!first.contains("company.example"));
        assert_eq!(apply(&first, backup, 15432, true), first);
        let switched = apply(&first, backup, 15433, false);
        assert!(!uses_official_proxy(&switched));
        assert!(
            switched.contains("openai_base_url = 'https://company.example/v1' # custom endpoint")
        );
        assert!(!switched.contains("15432"));
        let restarted = apply(&switched, backup, 18765, true);
        assert!(restarted.contains(&official_base_url(18765)));
        assert!(restarted.contains(&local_base_url(18765)));
        assert!(!restarted.contains("15433"));
        let edited = restarted.replace("js_repl = true", "js_repl = false");
        let stopped = restore_official(&edited, backup, Some("default")).unwrap();
        assert!(!contains_local_proxy(&stopped));
        assert!(stopped.contains("js_repl = false"));
        let doc = parse_document(&stopped).unwrap();
        assert_eq!(doc["model_provider"].as_str(), Some("acme"));
        assert_eq!(doc["model"].as_str(), Some("my-model"));
        assert_eq!(doc["model_catalog_json"].as_str(), Some("mine.json"));
        assert_eq!(
            doc[OPENAI_BASE].as_str(),
            Some("https://company.example/v1")
        );
        assert_eq!(
            doc["model_providers"]["acme"]["name"].as_str(),
            Some("Acme")
        );
    }

    #[test]
    fn builtin_does_not_take_over_a_shadowed_provider_or_an_unbacked_url() {
        let shadowed =
            "[model_providers.openai]\nname = 'Existing'\nbase_url = 'https://acme.example/v1'\n";
        let current = apply(shadowed, Some(shadowed), 15722, true);
        assert!(!uses_official_proxy(&current));
        assert!(current.contains(shadowed));
        let custom = "openai_base_url = 'https://custom.example/v1'\n";
        let current = apply(custom, None, 15722, true);
        assert!(!uses_official_proxy(&current));
        assert!(current.contains(custom));
        let current = apply("", None, 15722, true)
            .replace(&official_base_url(15722), "https://edited.example/v1");
        let reapplied = apply(&current, Some(custom), 15723, true);
        assert!(!uses_official_proxy(&reapplied));
        let restored = restore_official(&reapplied, Some(custom), None).unwrap();
        assert!(restored.contains("https://edited.example/v1"));
    }

    #[test]
    fn adopts_the_manual_loopback_workaround_only_for_a_matching_managed_provider() {
        let first = apply("", None, 15722, true);
        let manual = first.replace(&official_base_url(15722), &local_base_url(15722));
        let updated = apply(&manual, None, 15999, true);
        assert!(updated.contains(&official_base_url(15999)));
        assert!(!updated.contains("15722"));
        for current in [&manual, &updated] {
            let restored = restore_official(current, None, None).unwrap();
            assert!(!restored.contains(OPENAI_BASE));
            assert!(!contains_local_proxy(&restored));
        }
        let own = "model_provider = 'codex-switch-local'\nopenai_base_url = 'http://127.0.0.1:15722/v1'\n\
            [model_providers.codex-switch-local]\nname = 'Mine'\nbase_url = 'http://127.0.0.1:15722/v1'\n";
        assert!(!contains_local_proxy(own));
        let current = apply(own, Some(own), 15999, true);
        let restored = restore_official(&current, Some(own), None).unwrap();
        assert!(restored.contains("name = 'Mine'"));
        assert!(!contains_local_proxy(&restored));
        assert_eq!(
            parse_document(&restored).unwrap()[OPENAI_BASE].as_str(),
            Some(local_base_url(15722).as_str())
        );
    }
}
