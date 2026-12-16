// Sharing and co-editing strings (File > Share, the title bar's Share button and the
// connection notices). English key -> de text.
import { collabStrings } from '../../../../i18n/collab-strings';

export const collab: Record<string, string> = {
	// Refusals and left-out content, shared by every product.
	...collabStrings.de,
	Share: 'Freigeben',
	'Session name': 'Sitzungsname',
	'Start sharing': 'Freigabe starten',
	'Stop sharing': 'Freigabe beenden',
	'Share with people': 'Für Personen freigeben',
	'People in this session': 'Personen in dieser Sitzung',
	'Session: {room}': 'Sitzung: {room}',
	'Not sharing.': 'Keine Freigabe aktiv.',
	'Connecting...': 'Verbindung wird hergestellt...',
	'Connected.': 'Verbunden.',
	'Joining the session...': 'Sitzung wird beigetreten...',
	'Disconnected. Changes are kept and sent when the connection returns.':
		'Getrennt. Änderungen bleiben erhalten und werden gesendet, sobald die Verbindung zurück ist.',
	'The connection failed. Changes are kept and sent when the connection returns.':
		'Die Verbindung ist fehlgeschlagen. Änderungen bleiben erhalten und werden gesendet, sobald die Verbindung zurück ist.',
	'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.':
		'Bearbeiten Sie diese Arbeitsmappe gemeinsam mit anderen. Alle, die derselben Sitzung beitreten, sehen Änderungen sofort.',
	'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.':
		'Zellwerte, Formeln, Formate, Blätter, Zeilen, Spalten, verbundene Zellen und Namen werden geteilt. Diagramme, Bilder, Kommentare, bedingte Formatierungen, Datenüberprüfung, Tabellen und Seiteneinrichtung bleiben in diesem Fenster.',
	'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.':
		'Ohne einen von der Seite festgelegten Server verbindet eine Sitzung nur Fenster und Tabs dieses Browsers. Es wird nichts hochgeladen.',
	'Reconnected. Changes made while offline were sent.':
		'Wieder verbunden. Offline vorgenommene Änderungen wurden gesendet.',
	'Connection lost. Keep working; your changes are sent when it returns.':
		'Verbindung verloren. Arbeiten Sie weiter; Ihre Änderungen werden gesendet, sobald sie zurück ist.',
	'Sharing stopped because another workbook was opened.':
		'Die Freigabe wurde beendet, weil eine andere Arbeitsmappe geöffnet wurde.',
	'Open or create a workbook before sharing it.':
		'Öffnen oder erstellen Sie eine Arbeitsmappe, bevor Sie sie freigeben.',
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.':
		'Verwenden Sie für den Sitzungsnamen 1 bis 128 Buchstaben, Ziffern, Bindestriche oder Unterstriche.',
	'This browser cannot share between windows; pass a server URL.':
		'Dieser Browser kann nicht zwischen Fenstern teilen; geben Sie eine Server-URL an.',
	'Stop the current collaboration session first.':
		'Beenden Sie zuerst die aktuelle Zusammenarbeitssitzung.',
};
