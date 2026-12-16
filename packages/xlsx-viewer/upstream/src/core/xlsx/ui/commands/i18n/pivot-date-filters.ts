import type { Translations } from './types';

/** The Date Filters of the Filter PivotTable Field dialog: French, German, Spanish and Chinese. */
export const PIVOT_DATE_FILTER_STRINGS: Translations = {
	'Before Or Equal To...': [
		'Avant ou égal à...',
		'Vor oder gleich...',
		'Antes de o igual a...',
		'早于或等于...',
	],
	'After Or Equal To...': [
		'Après ou égal à...',
		'Nach oder gleich...',
		'Después de o igual a...',
		'晚于或等于...',
	],
	'Not Between...': ['Pas entre...', 'Nicht zwischen...', 'No está entre...', '不介于...'],
	'Whole Days': ['Jours entiers', 'Ganze Tage', 'Días completos', '整天'],
	'Enter valid dates for the date filter.': [
		'Saisissez des dates valides pour le filtre chronologique.',
		'Geben Sie gültige Datumsangaben für den Datumsfilter ein.',
		'Escriba fechas válidas para el filtro de fecha.',
		'请为日期筛选输入有效日期。',
	],
	'Choose a date field on the rows or columns of the PivotTable to filter.': [
		'Choisissez un champ de date en ligne ou en colonne du tableau croisé dynamique à filtrer.',
		'Wählen Sie ein Datumsfeld in den Zeilen oder Spalten der PivotTable zum Filtern aus.',
		'Elija un campo de fecha de las filas o columnas de la tabla dinámica para filtrar.',
		'请选择数据透视表行或列中要筛选的日期字段。',
	],
	'A field filtered by a timeline cannot also take a date filter.': [
		'Un champ filtré par une chronologie ne peut pas recevoir aussi un filtre chronologique.',
		'Ein durch eine Zeitachse gefiltertes Feld kann nicht zusätzlich einen Datumsfilter erhalten.',
		'Un campo filtrado por una escala de tiempo no admite además un filtro de fecha.',
		'已由日程表筛选的字段不能再添加日期筛选。',
	],
};
