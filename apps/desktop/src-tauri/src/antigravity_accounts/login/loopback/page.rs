use super::copy;
use crate::storage::InterfaceLanguage;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Page {
    Ready,
    Incomplete,
}

impl Page {
    /// The browser gets only localized UI text. OAuth parameters stay in the address bar.
    pub(super) fn render(self, language: InterfaceLanguage) -> String {
        let text = copy::for_language(language);
        let (title, message, symbol, actions) = match self {
            Self::Ready => (
                text.title,
                text.instructions,
                r#"<rect x="8" y="8" width="13" height="13" rx="3"/>
                   <path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>"#,
                shortcuts(text.privacy),
            ),
            Self::Incomplete => (
                text.incomplete,
                text.retry,
                r#"<path d="M3 4v6h6M3 10a9 9 0 1 1 2.2 8"/>"#,
                String::new(),
            ),
        };
        format!(
            include_str!("page.html"),
            lang = text.lang,
            style = include_str!("page.css"),
            title = escape(title),
            message = escape(message),
            symbol = symbol,
            actions = actions,
        )
    }
}

fn shortcuts(privacy: &str) -> String {
    let key = if cfg!(target_os = "macos") {
        "⌘"
    } else {
        "Ctrl+"
    };
    format!(
        r#"<div class="keys" aria-hidden="true">
          <div><kbd>{key}L</kbd><span>→</span><kbd>{key}C</kbd></div>
          <span>→</span>
          <div>Remote AI<span>→</span><kbd>{key}V</kbd></div>
        </div>
        <p class="privacy">{}</p>"#,
        escape(privacy)
    )
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
