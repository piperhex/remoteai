import { vbaUiLocale } from './locale';

export const MACRO_SECURITY_COPY = {
	en: {
		securityTitle: 'Macro Settings',
		securityOn:
			'Disable VBA macros with notification: a file opens with its macros disabled, and they run only after you select Enable Content on its message bar. Enabling lasts until the file is closed. This app sets this; it cannot be changed here.',
		securityOff: 'Disable VBA macros without notification: this app has turned macros off.',
	},
	fr: {
		securityTitle: 'Paramètres des macros',
		securityOn:
			"Désactiver les macros VBA avec notification : un fichier s'ouvre avec ses macros désactivées, qui ne s'exécutent qu'après avoir sélectionné Activer le contenu dans sa barre de messages. L'activation dure jusqu'à la fermeture du fichier. Ce paramètre est fixé par cette application et ne peut pas être modifié ici.",
		securityOff:
			'Désactiver les macros VBA sans notification : cette application a désactivé les macros.',
	},
	de: {
		securityTitle: 'Makroeinstellungen',
		securityOn:
			'VBA-Makros mit Benachrichtigung deaktivieren: Eine Datei wird mit deaktivierten Makros geöffnet; sie werden erst ausgeführt, nachdem Sie in der Meldungsleiste „Inhalt aktivieren“ gewählt haben. Die Aktivierung gilt, bis die Datei geschlossen wird. Diese App legt die Einstellung fest; sie kann hier nicht geändert werden.',
		securityOff:
			'VBA-Makros ohne Benachrichtigung deaktivieren: Diese App hat Makros ausgeschaltet.',
	},
	es: {
		securityTitle: 'Configuración de macros',
		securityOn:
			'Deshabilitar macros de VBA con notificación: un archivo se abre con sus macros deshabilitadas, que solo se ejecutan después de seleccionar Habilitar contenido en su barra de mensajes. La habilitación dura hasta que se cierra el archivo. Esta aplicación fija esta opción; no se puede cambiar aquí.',
		securityOff:
			'Deshabilitar macros de VBA sin notificación: esta aplicación ha desactivado las macros.',
	},
	'zh-CN': {
		securityTitle: '宏设置',
		securityOn:
			'禁用 VBA 宏,并发出通知:文件打开时其宏处于禁用状态,只有在消息栏中选择“启用内容”后才会运行。启用状态持续到文件关闭为止。此设置由此应用决定,无法在此处更改。',
		securityOff: '禁用 VBA 宏,且不通知:此应用已关闭宏。',
	},
	ja: {
		securityTitle: 'マクロの設定',
		securityOn:
			'警告して VBA マクロを無効にする: ファイルはマクロが無効な状態で開き、メッセージ バーで [コンテンツの有効化] を選択した後にのみ実行されます。有効化はファイルを閉じるまで続きます。この設定はこのアプリが決めており、ここでは変更できません。',
		securityOff: '警告せずに VBA マクロを無効にする: このアプリはマクロをオフにしています。',
	},
	ko: {
		securityTitle: '매크로 설정',
		securityOn:
			'알림이 포함된 VBA 매크로 사용 안 함: 파일은 매크로가 꺼진 상태로 열리며 메시지 표시줄에서 [콘텐츠 사용]을 선택한 후에만 실행됩니다. 사용 상태는 파일을 닫을 때까지 유지됩니다. 이 설정은 이 앱이 정하며 여기서 바꿀 수 없습니다.',
		securityOff: '알림 없이 VBA 매크로 사용 안 함: 이 앱이 매크로를 껐습니다.',
	},
} as const;

export function macroSecurityCopy(locale: string) {
	return MACRO_SECURITY_COPY[vbaUiLocale(locale)];
}
