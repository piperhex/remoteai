// Generated from packages/i18n/platform/desktop/src-tauri/src/remote_command/messages.rs. Do not edit.
use crate::storage::{interface_language, InterfaceLanguage};

pub(super) fn computer(error: super::cua::Failure) -> &'static str {
    use super::cua::Failure::*;
    use InterfaceLanguage::*;
    match (error, interface_language()) {
        (Invalid, Zh) => "请检查目标电脑和操作参数。远程桌面操作仅支持 Windows 和 Mac。",
        (Invalid, En) => "Check the target and the action details. Desktop control supports Windows and Mac.",
        (Invalid, Ru) => "Проверьте компьютер и параметры действия. Поддерживаются Windows и Mac.",
        (Invalid, Ja) => "対象のパソコンと操作内容を確認してください。Windows と Mac に対応しています。",
        (Unsupported, Zh) => "目标电脑暂不支持这项操作。请更新 Remote AI 和电脑助手，或查看可用操作。",
        (Unsupported, En) => "This action is unavailable on the target. Update Remote AI and Computer Use or check the supported actions.",
        (Unsupported, Ru) => "Действие недоступно. Обновите Remote AI и помощника на целевом компьютере или проверьте список действий.",
        (Unsupported, Ja) => "対象のパソコンでこの操作は使えません。Remote AI とコンピュータ操作アシスタントを更新するか、利用できる操作を確認してください。",
        (Disabled, Zh) => "请在目标电脑上启用远程命令和电脑助手，确认已授予系统权限，并以普通用户身份运行 Remote AI。",
        (Disabled, En) => "On the target, enable Remote Command and Computer Use, check system permissions and run Remote AI as a standard user.",
        (Disabled, Ru) => "Включите удалённые команды и помощника на целевом компьютере, проверьте разрешения и запустите Remote AI без прав администратора.",
        (Disabled, Ja) => "対象のパソコンでリモートコマンドとコンピュータ操作アシスタントを有効にし、権限を確認して、標準ユーザーとして Remote AI を起動してください。",
        (Unavailable, Zh) => "无法连接到目标电脑。请确认两台电脑使用同一账号、均在线且已启用远程命令。",
        (Unavailable, En) => "Check that both computers are online, signed into the same account and have Remote Command enabled.",
        (Unavailable, Ru) => "Убедитесь, что оба компьютера в сети, используют одну учётную запись и на них включены удалённые команды.",
        (Unavailable, Ja) => "両方のパソコンがオンラインで、同じアカウントにログインし、リモートコマンドが有効になっているか確認してください。",
        (Unknown, Zh) => "无法确认桌面操作是否完成。请先查看目标电脑的当前状态，避免重复操作。",
        (Unknown, En) => "The desktop action may have completed. Check the target before repeating it.",
        (Unknown, Ru) => "Действие могло завершиться. Проверьте состояние целевого компьютера перед повтором.",
        (Unknown, Ja) => "操作が完了した可能性があります。繰り返す前に対象のパソコンの状態を確認してください。",
        (Inspect, Zh) => "请先查看目标电脑的窗口或桌面，再根据最新画面操作。",
        (Inspect, En) => "Inspect the target window or desktop first. Use the latest view for the action.",
        (Inspect, Ru) => "Сначала проверьте окно или рабочий стол целевого компьютера. Используйте свежий снимок.",
        (Inspect, Ja) => "まず対象のウィンドウかデスクトップを確認し、最新の画面を使って操作してください。",
        (TooLarge, Zh) => "返回的内容过大。请缩小截图或查询范围，先确认当前状态，避免重复操作。",
        (TooLarge, En) => "The result was too large. Request a smaller view and check the state before repeating any action.",
        (TooLarge, Ru) => "Результат слишком большой. Запросите меньший снимок и проверьте состояние перед повтором.",
        (TooLarge, Ja) => "結果が大きすぎます。表示範囲を狭め、再操作の前に状態を確認してください。",
    }
}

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
