// Generated from packages/i18n/platform/desktop/src-tauri/src/local_proxy/responses_ws/copy.rs. Do not edit.
use crate::storage::{interface_language, InterfaceLanguage};

/// The standalone CLI displays the proxy message directly, without the app's error formatter.
pub(super) fn interrupted() -> &'static str {
    match interface_language() {
        InterfaceLanguage::Zh => "连接中断，无法自动继续。请先检查对话和操作结果，再决定是否重试。",
        InterfaceLanguage::En => {
            "The connection dropped. Check the conversation and any actions taken before retrying."
        }
        InterfaceLanguage::Ja => {
            "接続が切れ、自動で続行できません。再試行する前に、会話と操作結果を確認してください。"
        }
        InterfaceLanguage::Ru => {
            "Связь прервалась. Перед повторной попыткой проверьте чат и результаты действий."
        }
    }
}
