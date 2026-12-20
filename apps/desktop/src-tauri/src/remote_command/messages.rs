// Generated from packages/i18n/platform/desktop/src-tauri/src/remote_command/messages.rs. Do not edit.
use crate::storage::{interface_language, InterfaceLanguage};

pub(super) fn android_debugging_required() -> &'static str {
    match interface_language() {
        InterfaceLanguage::Zh => "请在这台安卓设备上开启 Wi-Fi 调试，并在 Remote AI 设置中连接。",
        InterfaceLanguage::En => "Turn on wireless debugging on this Android device and connect in Remote AI settings.",
        InterfaceLanguage::Ja => "この Android 端末でワイヤレス デバッグを有効にし、Remote AI の設定から接続してください。",
        InterfaceLanguage::Ru => "Включите беспроводную отладку на этом устройстве Android и подключитесь в настройках Remote AI.",
    }
}

pub(super) fn busy() -> &'static str {
    match interface_language() {
        InterfaceLanguage::Zh => "远程命令数量已达上限，请等待正在执行的命令完成后重试。",
        InterfaceLanguage::En => "The remote command limit has been reached. Wait for running commands to finish, then try again.",
        InterfaceLanguage::Ru => "Достигнут лимит удалённых команд. Дождитесь завершения выполняемых команд и повторите попытку.",
        InterfaceLanguage::Ja => "リモートコマンド数が上限に達しました。実行中のコマンドが完了してから再試行してください。",
    }
}
