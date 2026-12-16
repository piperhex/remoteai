import type { Translations } from './types';

/** Insert Calculated Item: French, German, Spanish and Simplified Chinese. */
export const PIVOT_CALCULATED_ITEM_STRINGS: Translations = {
	'Calculated Item': ['Élément calculé', 'Berechnetes Element', 'Elemento calculado', '计算项'],
	'Insert Calculated Item': [
		'Insérer un élément calculé',
		'Berechnetes Element einfügen',
		'Insertar elemento calculado',
		'插入计算项',
	],
	'Items:': ['Éléments :', 'Elemente:', 'Elementos:', '项：'],
	'Default formula': ['Formule par défaut', 'Standardformel', 'Fórmula predeterminada', '默认公式'],
	'Formula scope:': [
		'Portée de la formule :',
		'Formelbereich:',
		'Ámbito de la fórmula:',
		'公式范围:',
	],
	'New intersection': [
		'Nouvelle intersection',
		'Neuer Schnittpunkt',
		'Nueva intersección',
		'新建交叉点',
	],
	'Choose at least one item and enter a formula.': [
		'Choisissez au moins un élément et saisissez une formule.',
		'Wählen Sie mindestens ein Element aus und geben Sie eine Formel ein.',
		'Elija al menos un elemento y escriba una fórmula.',
		'请至少选择一个项并输入公式。',
	],
	'Clear an override to use the default formula. Clear the default to delete the item.': [
		'Effacez la formule spécifique pour rétablir la formule par défaut. Effacez la formule par défaut pour supprimer l’élément.',
		'Löschen Sie die abweichende Formel, um die Standardformel zu verwenden. Löschen Sie die Standardformel, um das Element zu entfernen.',
		'Borre la fórmula específica para usar la predeterminada. Borre la predeterminada para eliminar el elemento.',
		'清除特定公式可恢复默认公式。清除默认公式可删除此项。',
	],
	'Insert Item': ['Insérer un élément', 'Element einfügen', 'Insertar elemento', '插入项'],
	'Clear the formula to delete the calculated item.': [
		'Effacez la formule pour supprimer l’élément calculé.',
		'Löschen Sie die Formel, um das berechnete Element zu entfernen.',
		'Borre la fórmula para eliminar el elemento calculado.',
		'清除公式即可删除计算项。',
	],
	'Enter a unique item name and a formula over the items of its field.': [
		'Saisissez un nom d’élément unique et une formule portant sur les éléments de son champ.',
		'Geben Sie einen eindeutigen Elementnamen und eine Formel über die Elemente seines Felds ein.',
		'Escriba un nombre de elemento único y una fórmula sobre los elementos de su campo.',
		'请输入唯一的项名称和基于其字段各项的公式。',
	],
	'Choose an ungrouped source field for calculated items.': [
		'Choisissez un champ source non groupé pour les éléments calculés.',
		'Wählen Sie ein nicht gruppiertes Quellfeld für berechnete Elemente.',
		'Elija un campo de origen sin agrupar para los elementos calculados.',
		'请为计算项选择未分组的源字段。',
	],
	'The source no longer contains a calculated item field.': [
		'La source ne contient plus un champ utilisé par des éléments calculés.',
		'Ein Feld mit berechneten Elementen fehlt in der Datenquelle.',
		'El origen ya no contiene un campo con elementos calculados.',
		'数据源中缺少包含计算项的字段。',
	],
	'A calculated item cannot refer to itself.': [
		'Un élément calculé ne peut pas faire référence à lui-même.',
		'Ein berechnetes Element kann nicht auf sich selbst verweisen.',
		'Un elemento calculado no puede hacer referencia a sí mismo.',
		'计算项不能引用自身。',
	],
	'Calculated items need sum value fields and a PivotTable without groups, calculated fields, report filters or label and value filters.':
		[
			'Les éléments calculés nécessitent des champs de valeur en somme et un tableau croisé dynamique sans groupes, champs calculés, filtres de rapport ni filtres d’étiquette et de valeur.',
			'Berechnete Elemente erfordern Wertfelder mit Summe und eine PivotTable ohne Gruppierung, berechnete Felder, Berichtsfilter sowie Beschriftungs- und Wertfilter.',
			'Los elementos calculados requieren campos de valor con suma y una tabla dinámica sin agrupación, campos calculados, filtros de informe ni filtros de etiqueta y de valor.',
			'计算项要求值字段使用求和，且数据透视表没有分组、计算字段、报表筛选或标签和值筛选。',
		],
};
