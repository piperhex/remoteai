// Sharing and co-editing strings (File > Share, the title bar's Share button and the
// connection notices). English key -> zh-CN text.
import { collabStrings } from '../../../../i18n/collab-strings';

export const collab: Record<string, string> = {
	// Refusals and left-out content, shared by every product.
	...collabStrings['zh-CN'],
	Share: '共享',
	'Session name': '会话名称',
	'Start sharing': '开始共享',
	'Stop sharing': '停止共享',
	'Share with people': '与他人共享',
	'People in this session': '此会话中的人员',
	'Session: {room}': '会话：{room}',
	'Not sharing.': '未在共享。',
	'Connecting...': '正在连接...',
	'Connected.': '已连接。',
	'Joining the session...': '正在加入会话...',
	'Disconnected. Changes are kept and sent when the connection returns.':
		'已断开连接。更改会被保留，并在连接恢复后发送。',
	'The connection failed. Changes are kept and sent when the connection returns.':
		'连接失败。更改会被保留，并在连接恢复后发送。',
	'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.':
		'与他人一起编辑此工作簿。加入同一会话的每个人都会实时看到更改。',
	'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.':
		'单元格值、公式、格式、工作表、行、列、合并单元格和名称会被共享。图表、图片、批注、条件格式、数据验证、表格和页面设置仅保留在此窗口中。',
	'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.':
		'如果页面未设置服务器，会话只连接此浏览器中的窗口和标签页。不会上传任何内容。',
	'Reconnected. Changes made while offline were sent.': '已重新连接。离线时所做的更改已发送。',
	'Connection lost. Keep working; your changes are sent when it returns.':
		'连接已断开。请继续工作，连接恢复后会发送您的更改。',
	'Sharing stopped because another workbook was opened.': '由于打开了另一个工作簿，共享已停止。',
	'Open or create a workbook before sharing it.': '请先打开或创建工作簿，然后再共享。',
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.':
		'会话名称请使用 1 到 128 个字母、数字、连字符或下划线。',
	'This browser cannot share between windows; pass a server URL.':
		'此浏览器无法在窗口之间共享；请提供服务器 URL。',
	'Stop the current collaboration session first.': '请先停止当前协作会话。',
};
