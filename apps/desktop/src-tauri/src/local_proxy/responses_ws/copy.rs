// Generated from packages/i18n/platform/desktop/src-tauri/src/local_proxy/responses_ws/copy.rs. Do not edit.
use crate::storage::{interface_language, InterfaceLanguage};

/// The standalone CLI displays the proxy message directly, without the app's error formatter.
pub(super) fn interrupted() -> &'static str {
    match interface_language() {
        InterfaceLanguage::Zh => "与上游的连接已断开。请求可能已执行，为避免重复提交，代理没有自动重试。",
        InterfaceLanguage::En => "The upstream connection closed. The request may have run, so the proxy did not retry it.",
        InterfaceLanguage::Ja => "接続が切れました。リクエストが実行された可能性があるため、プロキシは自動で再試行しませんでした。",
        InterfaceLanguage::Ru => "Соединение с сервером прервано. Запрос мог быть выполнен, поэтому прокси не отправил его повторно.",
    }
}
