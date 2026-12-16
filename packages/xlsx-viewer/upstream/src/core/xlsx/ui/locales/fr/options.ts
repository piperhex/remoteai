// File > Options strings: the shared Office option strings plus Excel's Formulas, Data and Trust
// Center panes.
import { optionStrings } from '../../../../i18n/option-strings';

export const options: Record<string, string> = {
	...optionStrings.fr,
	'Change options related to formula calculation, performance, and error handling.':
		'Modifiez les options relatives au calcul des formules, aux performances et à la gestion des erreurs.',
	'Calculation options': 'Options de calcul',
	'Working with formulas': 'Utilisation des formules',
	'R1C1 reference style': 'Style de référence L1C1',
	'Not available yet. Only A1 references are supported.':
		'Pas encore disponible. Seules les références A1 sont prises en charge.',
	'Choose how Excel reads text and CSV files.':
		'Choisissez comment Excel lit les fichiers texte et CSV.',
	'Automatic data conversion': 'Conversion automatique des données',
	'Turn off a conversion to keep matching values as text.':
		'Désactivez une conversion pour conserver les valeurs correspondantes sous forme de texte.',
	'Remove leading zeros from numbers (00123)': 'Supprimer les zéros initiaux des nombres (00123)',
	'Convert numbers with more than 15 digits': 'Convertir les nombres de plus de 15 chiffres',
	'Convert scientific notation (123E5)': 'Convertir les nombres en notation scientifique (123E5)',
	'Convert text such as JAN1 to dates': 'Convertir le texte comme JAN1 en dates',
	'Report conversions that change imported values':
		'Signaler les conversions qui modifient les valeurs importées',
	'CSV conversion warnings': 'Avertissements de conversion CSV',
	'Showing {shown} of {count} conversion warnings.':
		'{shown} avertissements de conversion affichés sur {count}.',
	'Import warnings': 'Avertissements d’importation',
	// Trust Center (the wording of PowerPoint's, naming Excel).
	'Help keep your documents safe and secure.':
		'Assurez la sécurité et la protection de vos documents.',
	'Security settings': 'Paramètres de sécurité',
	'These settings help keep the content you open safe. We recommend the defaults.':
		'Ces paramètres contribuent à la sécurité du contenu que vous ouvrez. Nous recommandons les valeurs par défaut.',
	'Download fonts that are not installed or embedded (Google Fonts)':
		'Télécharger les polices non installées ni incorporées (Google Fonts)',
	'When on, your browser contacts fonts.googleapis.com and fonts.gstatic.com (or the font server your organisation set up) to get missing fonts. When off, text uses installed, embedded or substitute fonts, so line breaks can differ from Excel.':
		'Lorsque cette option est activée, votre navigateur contacte fonts.googleapis.com et fonts.gstatic.com (ou le serveur de polices de votre organisation) pour obtenir les polices manquantes. Lorsqu’elle est désactivée, le texte utilise des polices installées, incorporées ou de substitution, et les sauts de ligne peuvent donc différer d’Excel.',
	'This setting is managed by your organization': 'Ce paramètre est géré par votre organisation',
	// Advanced > Edit Custom Lists
	'Edit Custom Lists': 'Modifier les listes personnalisées',
	'Create lists for use in sorts and fill sequences.':
		'Créez des listes à utiliser dans les tris et les séquences de remplissage.',
	'Custom lists:': 'Listes personnalisées :',
	'List entries:': 'Entrées de la liste :',
	'Press Enter to separate list entries.':
		'Appuyez sur Entrée pour séparer les entrées de la liste.',
	'NEW LIST': 'NOUVELLE LISTE',
	'Import list from cells:': 'Importer la liste à partir des cellules :',
	Import: 'Importer',
	'Enter at least one list entry.': 'Entrez au moins une entrée de liste.',
	'Enter a valid cell range such as A1:A5.': 'Entrez une plage de cellules valide telle que A1:A5.',
	'The selected range has no text or number entries to import.':
		'La plage sélectionnée ne contient aucune entrée de texte ou de nombre à importer.',
};
