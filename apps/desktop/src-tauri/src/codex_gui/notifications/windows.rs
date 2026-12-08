use windows::{
    core::HSTRING,
    Data::Xml::Dom::XmlDocument,
    UI::Notifications::{ToastNotification, ToastNotificationManager},
};

use crate::codex_gui::notification_navigation;
use crate::winrt_apartment::RuntimeGuard;

const COMPLETION_BODY: &str = "本轮回复已完成，点击查看。";

pub(super) fn show(
    app: &tauri::AppHandle,
    thread_id: &str,
    title: &str,
) -> windows::core::Result<()> {
    let _runtime = RuntimeGuard::initialize()?;
    let document = toast_document(thread_id, title)?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        &app.config().identifier,
    ))?;
    notifier.Show(&toast)
}

fn toast_document(thread_id: &str, title: &str) -> windows::core::Result<XmlDocument> {
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(
        "<toast activationType=\"protocol\"><visual><binding template=\"ToastGeneric\">\
         <text/><text/></binding></visual></toast>",
    ))?;
    document.DocumentElement()?.SetAttribute(
        &HSTRING::from("launch"),
        &HSTRING::from(notification_navigation::thread_url(thread_id)),
    )?;
    let text = document.GetElementsByTagName(&HSTRING::from("text"))?;
    // DOM text nodes preserve Unicode titles and escape XML metacharacters.
    text.Item(0)?
        .AppendChild(&document.CreateTextNode(&HSTRING::from(title))?)?;
    text.Item(1)?
        .AppendChild(&document.CreateTextNode(&HSTRING::from(completion_body()))?)?;
    Ok(document)
}

fn completion_body() -> &'static str {
    crate::storage::native_text(COMPLETION_BODY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toast_body_launches_the_exact_conversation_and_preserves_title_text() {
        let _runtime = RuntimeGuard::initialize().unwrap();
        let id = "01a0e75e-3c32-7f23-9131-e54d7c49e7f8";
        let title = "修复 <通知> & \"跳转\"";
        let document = toast_document(id, title).unwrap();
        let root = document.DocumentElement().unwrap();
        assert_eq!(
            root.GetAttribute(&HSTRING::from("activationType")).unwrap(),
            "protocol"
        );
        assert_eq!(
            root.GetAttribute(&HSTRING::from("launch")).unwrap(),
            notification_navigation::thread_url(id)
        );
        assert_eq!(
            document
                .GetElementsByTagName(&HSTRING::from("text"))
                .unwrap()
                .Item(0)
                .unwrap()
                .InnerText()
                .unwrap(),
            title
        );
    }

    // No WinRT here: a second test that builds an XmlDocument and then uninitializes the runtime
    // leaves the cached activation factory unusable for the next one (access violation).
    #[test]
    fn toast_body_follows_the_saved_interface_language() {
        use crate::storage::{with_interface_language, InterfaceLanguage};

        assert_eq!(completion_body(), COMPLETION_BODY);
        assert_eq!(
            with_interface_language(InterfaceLanguage::Ru, completion_body),
            "Ответ готов. Нажмите, чтобы посмотреть."
        );
    }
}
