// Sharing and co-editing strings (File > Share, the title bar's Share button and the
// connection notices). English key -> es text.
import { collabStrings } from '../../../../i18n/collab-strings';

export const collab: Record<string, string> = {
	// Refusals and left-out content, shared by every product.
	...collabStrings.es,
	Share: 'Compartir',
	'Session name': 'Nombre de la sesión',
	'Start sharing': 'Empezar a compartir',
	'Stop sharing': 'Dejar de compartir',
	'Share with people': 'Compartir con otras personas',
	'People in this session': 'Personas en esta sesión',
	'Session: {room}': 'Sesión: {room}',
	'Not sharing.': 'No se está compartiendo.',
	'Connecting...': 'Conectando...',
	'Connected.': 'Conectado.',
	'Joining the session...': 'Uniéndose a la sesión...',
	'Disconnected. Changes are kept and sent when the connection returns.':
		'Desconectado. Los cambios se conservan y se envían cuando vuelva la conexión.',
	'The connection failed. Changes are kept and sent when the connection returns.':
		'La conexión falló. Los cambios se conservan y se envían cuando vuelva la conexión.',
	'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.':
		'Edite este libro junto con otras personas. Todos los que se unan a la misma sesión verán los cambios a medida que se hacen.',
	'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.':
		'Se comparten los valores, fórmulas, formatos, hojas, filas, columnas, celdas combinadas y nombres. Los gráficos, imágenes, comentarios, formatos condicionales, validación de datos, tablas y la configuración de página permanecen en esta ventana.',
	'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.':
		'Sin un servidor definido por la página, una sesión solo conecta ventanas y pestañas de este navegador. No se sube nada.',
	'Reconnected. Changes made while offline were sent.':
		'Reconectado. Se enviaron los cambios hechos sin conexión.',
	'Connection lost. Keep working; your changes are sent when it returns.':
		'Se perdió la conexión. Siga trabajando; sus cambios se enviarán cuando vuelva.',
	'Sharing stopped because another workbook was opened.':
		'Se dejó de compartir porque se abrió otro libro.',
	'Open or create a workbook before sharing it.': 'Abra o cree un libro antes de compartirlo.',
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.':
		'Use de 1 a 128 letras, dígitos, guiones o guiones bajos para el nombre de la sesión.',
	'This browser cannot share between windows; pass a server URL.':
		'Este navegador no puede compartir entre ventanas; indique la URL de un servidor.',
	'Stop the current collaboration session first.':
		'Detenga primero la sesión de colaboración actual.',
};
