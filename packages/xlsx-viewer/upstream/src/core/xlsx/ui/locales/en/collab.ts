// Sharing and co-editing strings (File > Share, the title bar's Share button and the
// connection notices). English key -> en text.
import { collabStrings } from '../../../../i18n/collab-strings';

export const collab: Record<string, string> = {
	// Refusals and left-out content, shared by every product.
	...collabStrings.en,
	Share: 'Share',
	'Session name': 'Session name',
	'Start sharing': 'Start sharing',
	'Stop sharing': 'Stop sharing',
	'Share with people': 'Share with people',
	'People in this session': 'People in this session',
	'Session: {room}': 'Session: {room}',
	'Not sharing.': 'Not sharing.',
	'Connecting...': 'Connecting...',
	'Connected.': 'Connected.',
	'Joining the session...': 'Joining the session...',
	'Disconnected. Changes are kept and sent when the connection returns.':
		'Disconnected. Changes are kept and sent when the connection returns.',
	'The connection failed. Changes are kept and sent when the connection returns.':
		'The connection failed. Changes are kept and sent when the connection returns.',
	'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.':
		'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.',
	'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.':
		'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.',
	'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.':
		'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.',
	'Reconnected. Changes made while offline were sent.':
		'Reconnected. Changes made while offline were sent.',
	'Connection lost. Keep working; your changes are sent when it returns.':
		'Connection lost. Keep working; your changes are sent when it returns.',
	'Sharing stopped because another workbook was opened.':
		'Sharing stopped because another workbook was opened.',
	'Open or create a workbook before sharing it.': 'Open or create a workbook before sharing it.',
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.':
		'Use 1 to 128 letters, digits, hyphens or underscores for the room name.',
	'This browser cannot share between windows; pass a server URL.':
		'This browser cannot share between windows; pass a server URL.',
	'Stop the current collaboration session first.': 'Stop the current collaboration session first.',
};
