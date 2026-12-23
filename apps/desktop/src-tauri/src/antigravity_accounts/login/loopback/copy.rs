// Generated from packages/i18n/platform/desktop/src-tauri/src/antigravity_accounts/login/loopback/copy.rs. Do not edit.
use crate::storage::InterfaceLanguage;

pub(super) struct CallbackCopy {
    pub lang: &'static str,
    pub title: &'static str,
    pub instructions: &'static str,
    pub privacy: &'static str,
    pub incomplete: &'static str,
    pub retry: &'static str,
}

pub(super) fn for_language(language: InterfaceLanguage) -> CallbackCopy {
    match language {
        InterfaceLanguage::Zh => CallbackCopy {
            lang: "zh-CN",
            title: "还差最后一步",
            instructions: "复制地址栏中的完整链接，粘贴到 Remote AI 的“授权返回链接”中，然后点击“验证并保存”。",
            privacy: "链接中含有一次性授权码，请勿分享。",
            incomplete: "授权未完成",
            retry: "请返回 Remote AI，点击“重新授权”再试一次。",
        },
        InterfaceLanguage::En => CallbackCopy {
            lang: "en",
            title: "One last step",
            instructions: "Copy the full URL from the address bar. Paste it into the “Authorization callback link” \
                          field in Remote AI, then select “Verify and save”.",
            privacy: "This link contains a one-time code. Keep it private.",
            incomplete: "Sign-in incomplete",
            retry: "Return to Remote AI and select “Sign in again” to retry.",
        },
        InterfaceLanguage::Ja => CallbackCopy {
            lang: "ja",
            title: "あと一歩で完了です",
            instructions: "アドレスバーの URL 全体をコピーし、Remote AI の「認証後の戻り先リンク」に\
                           貼り付けて「確認して保存」を選択してください。",
            privacy: "リンクにはワンタイムコードが含まれています。共有しないでください。",
            incomplete: "認証が完了していません",
            retry: "Remote AI に戻り、「再認証」を選択してもう一度お試しください。",
        },
        InterfaceLanguage::Ru => CallbackCopy {
            lang: "ru",
            title: "Остался один шаг",
            instructions: "Скопируйте весь адрес из адресной строки. Вставьте его в поле «Ссылка возврата после \
                           авторизации» в Remote AI и нажмите «Проверить и сохранить».",
            privacy: "В ссылке есть одноразовый код. Никому её не передавайте.",
            incomplete: "Вход не завершён",
            retry: "Вернитесь в Remote AI и нажмите «Войти заново», чтобы повторить попытку.",
        },
    }
}
