// Sharing and co-editing strings (File > Share, the title bar's Share button and the
// connection notices). English key -> fr text.
import { collabStrings } from '../../../../i18n/collab-strings';

export const collab: Record<string, string> = {
	// Refusals and left-out content, shared by every product.
	...collabStrings.fr,
	Share: 'Partager',
	'Session name': 'Nom de la session',
	'Start sharing': 'Commencer le partage',
	'Stop sharing': 'Arrêter le partage',
	'Share with people': 'Partager avec des personnes',
	'People in this session': 'Personnes dans cette session',
	'Session: {room}': 'Session : {room}',
	'Not sharing.': 'Aucun partage en cours.',
	'Connecting...': 'Connexion...',
	'Connected.': 'Connecté.',
	'Joining the session...': 'Connexion à la session...',
	'Disconnected. Changes are kept and sent when the connection returns.':
		'Déconnecté. Les modifications sont conservées et envoyées au retour de la connexion.',
	'The connection failed. Changes are kept and sent when the connection returns.':
		'La connexion a échoué. Les modifications sont conservées et envoyées au retour de la connexion.',
	'Edit this workbook together with other people. Everyone who joins the same session sees changes as they are made.':
		"Modifiez ce classeur avec d'autres personnes. Toutes les personnes qui rejoignent la même session voient les modifications au fur et à mesure.",
	'Cell values, formulas, formats, sheets, rows, columns, merges and names are shared. Charts, pictures, comments, conditional formats, data validation, tables and page setup stay in this window.':
		'Les valeurs, formules, formats, feuilles, lignes, colonnes, fusions et noms sont partagés. Les graphiques, images, commentaires, mises en forme conditionnelles, validations des données, tableaux et la mise en page restent dans cette fenêtre.',
	'Without a server set by the page, a session connects only windows and tabs of this browser. Nothing is uploaded.':
		"Sans serveur défini par la page, une session ne relie que les fenêtres et onglets de ce navigateur. Rien n'est téléversé.",
	'Reconnected. Changes made while offline were sent.':
		'Reconnecté. Les modifications faites hors connexion ont été envoyées.',
	'Connection lost. Keep working; your changes are sent when it returns.':
		'Connexion perdue. Continuez à travailler ; vos modifications seront envoyées à son retour.',
	'Sharing stopped because another workbook was opened.':
		"Le partage s'est arrêté car un autre classeur a été ouvert.",
	'Open or create a workbook before sharing it.':
		'Ouvrez ou créez un classeur avant de le partager.',
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.':
		"Utilisez de 1 à 128 lettres, chiffres, traits d'union ou traits de soulignement pour le nom de la session.",
	'This browser cannot share between windows; pass a server URL.':
		"Ce navigateur ne peut pas partager entre fenêtres ; indiquez l'URL d'un serveur.",
	'Stop the current collaboration session first.':
		"Arrêtez d'abord la session de collaboration en cours.",
};
