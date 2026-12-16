// File > Options strings: the shared Office option strings plus Excel's Formulas, Data and Trust
// Center panes.
import { optionStrings } from '../../../../i18n/option-strings';

export const options: Record<string, string> = {
	...optionStrings.de,
	'Change options related to formula calculation, performance, and error handling.':
		'Ändern Sie Optionen für Formelberechnung, Leistung und Fehlerbehandlung.',
	'Calculation options': 'Berechnungsoptionen',
	'Working with formulas': 'Arbeiten mit Formeln',
	'R1C1 reference style': 'Z1S1-Bezugsart',
	'Not available yet. Only A1 references are supported.':
		'Noch nicht verfügbar. Nur A1-Bezüge werden unterstützt.',
	'Choose how Excel reads text and CSV files.':
		'Legen Sie fest, wie Excel Text- und CSV-Dateien liest.',
	'Automatic data conversion': 'Automatische Datenkonvertierung',
	'Turn off a conversion to keep matching values as text.':
		'Deaktivieren Sie eine Konvertierung, um passende Werte als Text beizubehalten.',
	'Remove leading zeros from numbers (00123)': 'Führende Nullen aus Zahlen entfernen (00123)',
	'Convert numbers with more than 15 digits': 'Zahlen mit mehr als 15 Stellen konvertieren',
	'Convert scientific notation (123E5)': 'Wissenschaftliche Schreibweise konvertieren (123E5)',
	'Convert text such as JAN1 to dates': 'Text wie JAN1 in Datumswerte konvertieren',
	'Report conversions that change imported values':
		'Konvertierungen melden, die importierte Werte ändern',
	'CSV conversion warnings': 'Warnungen zur CSV-Konvertierung',
	'Showing {shown} of {count} conversion warnings.':
		'{shown} von {count} Konvertierungswarnungen werden angezeigt.',
	'Import warnings': 'Importwarnungen',
	// Trust Center (the wording of PowerPoint's, naming Excel).
	'Help keep your documents safe and secure.': 'Sorgen Sie für die Sicherheit Ihrer Dokumente.',
	'Security settings': 'Sicherheitseinstellungen',
	'These settings help keep the content you open safe. We recommend the defaults.':
		'Diese Einstellungen tragen dazu bei, geöffnete Inhalte sicher zu halten. Wir empfehlen die Standardwerte.',
	'Download fonts that are not installed or embedded (Google Fonts)':
		'Nicht installierte oder eingebettete Schriftarten herunterladen (Google Fonts)',
	'When on, your browser contacts fonts.googleapis.com and fonts.gstatic.com (or the font server your organisation set up) to get missing fonts. When off, text uses installed, embedded or substitute fonts, so line breaks can differ from Excel.':
		'Wenn aktiviert, ruft Ihr Browser fehlende Schriftarten von fonts.googleapis.com und fonts.gstatic.com (oder vom Schriftartserver Ihrer Organisation) ab. Wenn deaktiviert, verwendet Text installierte, eingebettete oder Ersatzschriftarten, sodass Zeilenumbrüche von Excel abweichen können.',
	'This setting is managed by your organization':
		'Diese Einstellung wird von Ihrer Organisation verwaltet',
	// Advanced > Edit Custom Lists
	'Edit Custom Lists': 'Benutzerdefinierte Listen bearbeiten',
	'Create lists for use in sorts and fill sequences.':
		'Erstellen Sie Listen für Sortier- und Ausfüllreihen.',
	'Custom lists:': 'Benutzerdefinierte Listen:',
	'List entries:': 'Listeneinträge:',
	'Press Enter to separate list entries.':
		'Drücken Sie die Eingabetaste, um Listeneinträge zu trennen.',
	'NEW LIST': 'NEUE LISTE',
	'Import list from cells:': 'Liste aus Zellen importieren:',
	Import: 'Importieren',
	'Enter at least one list entry.': 'Geben Sie mindestens einen Listeneintrag ein.',
	'Enter a valid cell range such as A1:A5.': 'Geben Sie einen gültigen Zellbereich wie A1:A5 ein.',
	'The selected range has no text or number entries to import.':
		'Der ausgewählte Bereich enthält keine Text- oder Zahleneinträge zum Importieren.',
};
