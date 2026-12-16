import { NS, elements, type XmlElement } from '../../xml/index';
import { PIVOT_SUBTOTALS, PIVOT_SUBTOTAL_ORDER } from './subtotals';

const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const LAYOUT = 'http://schemas.microsoft.com/office/spreadsheetml/2016/pivotdefaultlayout';
const TABLE: Record<string, string> = {
	pivotTableDefinition:
		'name cacheId dataCaption grandTotalCaption rowHeaderCaption colHeaderCaption dataOnRows dataPosition updatedVersion minRefreshableVersion createdVersion applyNumberFormats applyBorderFormats applyFontFormats applyPatternFormats applyAlignmentFormats applyWidthHeightFormats useAutoFormatting itemPrintTitles indent compact compactData outline outlineData multipleFieldFilters rowGrandTotals colGrandTotals showHeaders showDrill chartFormat',
	location: 'ref firstHeaderRow firstDataRow firstDataCol rowPageCount colPageCount',
	pageFields: 'count',
	pageField: 'fld item hier',
	pivotFields: 'count',
	pivotField:
		'axis dataField compact outline showAll subtotalTop defaultSubtotal numFmtId sumSubtotal countASubtotal avgSubtotal maxSubtotal minSubtotal productSubtotal countSubtotal stdDevSubtotal stdDevPSubtotal varSubtotal varPSubtotal insertBlankRow measureFilter dragToRow dragToCol dragToPage',
	items: 'count',
	item: 'x t h n sd f',
	rowFields: 'count',
	colFields: 'count',
	field: 'x',
	rowItems: 'count',
	colItems: 'count',
	i: 't r i',
	x: 'v',
	dataFields: 'count',
	dataField: 'name fld subtotal baseField baseItem showDataAs numFmtId',
	chartFormats: 'count',
	chartFormat: 'chart format series',
	pivotArea:
		'type outline fieldPosition dataOnly labelOnly grandRow grandCol cacheIndex collapsedLevelsAreSubtotals',
	references: 'count',
	reference: 'field count selected',
	pivotTableStyleInfo:
		'name showRowHeaders showColHeaders showRowStripes showColStripes showLastColumn',
	filters: 'count',
	filter: 'fld mpFld evalOrder id type name stringValue1 stringValue2 iMeasureFld val',
	top10: 'top percent val filterVal',
	autoFilter: 'ref',
	filterColumn: 'colId',
	customFilters: 'and',
	customFilter: 'operator val',
	dynamicFilter: 'type val maxVal',
	extLst: '',
	ext: 'uri',
};
const X15 = 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main';
const VERSION_INFO = 'http://schemas.microsoft.com/office/spreadsheetml/2022/pivotVersionInfo';
const SOURCE_CLEAN = 'http://schemas.microsoft.com/office/spreadsheetml/2026/pivotDataSourceClean';
const CACHE_VERSION = '{9F748A41-CAEA-4470-BF7A-CE61E8FFA7F9}';
const CACHE_CLEAN = '{F4336242-56EE-4DD3-A5F7-E900642BF6E9}';
const CACHE: Record<string, string> = {
	pivotCacheDefinition:
		'id refreshedBy refreshedDate createdVersion refreshedVersion minRefreshableVersion recordCount',
	cacheSource: 'type',
	worksheetSource: 'ref sheet name',
	cacheFields: 'count',
	cacheField: 'name numFmtId databaseField formula',
	sharedItems:
		'count containsString containsNumber containsInteger containsBlank containsMixedTypes containsSemiMixedTypes minValue maxValue containsNonDate containsDate minDate maxDate',
	s: 'v f',
	n: 'v',
	b: 'v',
	e: 'v',
	d: 'v',
	m: '',
	// Calculated items: one pivot area naming the item's own cache item (calculated-items-read.ts).
	calculatedItems: 'count',
	calculatedItem: 'field formula',
	pivotArea: 'cacheIndex outline fieldPosition',
	references: 'count',
	reference: 'field count',
	x: 'v',
	fieldGroup: 'base par',
	rangePr: 'autoStart autoEnd startNum endNum groupInterval groupBy startDate endDate',
	groupItems: 'count',
	extLst: '',
	ext: 'uri',
};

const noOptions = (element: XmlElement) =>
	Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)).every(
		(attr) => attr?.namespaceURI === 'http://www.w3.org/2000/xmlns/',
	);

/** Excel records when it last refreshed the cache, separately from features required to refresh. */
function isCacheMetadata(node: XmlElement): boolean {
	const uri = node.getAttribute('uri');
	if (uri !== CACHE_VERSION && uri !== CACHE_CLEAN) return false;
	const [metadata, extra] = elements(node);
	if (
		node.parentNode?.parentNode?.nodeName?.split(':').at(-1) !== 'pivotCacheDefinition' ||
		!metadata ||
		extra ||
		!noOptions(metadata)
	)
		return false;
	const entries = elements(metadata);
	return uri === CACHE_VERSION
		? metadata.namespaceURI === VERSION_INFO &&
				metadata.localName === 'cacheVersionInfo' &&
				entries.every(
					(entry) =>
						entry.namespaceURI === VERSION_INFO &&
						entry.localName === 'lastRefreshFeature' &&
						noOptions(entry) &&
						elements(entry).length === 0,
				)
		: metadata.namespaceURI === SOURCE_CLEAN &&
				metadata.localName === 'dataSourceClean' &&
				entries.length === 0 &&
				['0', '1'].includes(metadata.textContent ?? '');
}

function inspect(node: XmlElement, profile: Record<string, string>, cache: boolean): void {
	if (node.namespaceURI !== NS.x) {
		const owner = node.parentNode?.parentNode?.parentNode as XmlElement | null | undefined;
		const known = cache
			? node.namespaceURI === X14 &&
				node.localName === 'pivotCacheDefinition' &&
				owner?.localName === 'pivotCacheDefinition'
			: (node.namespaceURI === X14 &&
					node.localName === 'pivotTableDefinition' &&
					owner?.localName === 'pivotTableDefinition') ||
				(node.namespaceURI === X14 &&
					node.localName === 'pivotField' &&
					owner?.localName === 'pivotField') ||
				(node.namespaceURI === LAYOUT &&
					node.localName === 'pivotTableDefinition16' &&
					owner?.localName === 'pivotTableDefinition') ||
				(node.namespaceURI === X15 &&
					node.localName === 'pivotFilter' &&
					owner?.localName === 'filter');
		if (!known || elements(node).length) throw new Error('Unsupported PivotTable extension');
		for (let i = 0; i < node.attributes.length; i++) {
			const attr = node.attributes.item(i)!;
			if (attr.name.startsWith('xmlns')) continue;
			if (
				!cache &&
				node.namespaceURI === X15 &&
				attr.name === 'useWholeDay' &&
				['0', '1'].includes(attr.value)
			)
				continue;
			if (
				cache &&
				node.namespaceURI === X14 &&
				node.localName === 'pivotCacheDefinition' &&
				attr.name === 'pivotCacheId' &&
				/^\d+$/.test(attr.value)
			)
				continue;
			if (
				!cache &&
				node.namespaceURI === X14 &&
				node.localName === 'pivotTableDefinition' &&
				attr.name === 'hideValuesRow' &&
				['0', '1'].includes(attr.value)
			)
				continue;
			if (
				!cache &&
				node.namespaceURI === X14 &&
				((node.localName === 'pivotField' && attr.name === 'fillDownLabels') ||
					(node.localName === 'pivotTableDefinition' && attr.name === 'fillDownLabelsDefault')) &&
				['0', '1'].includes(attr.value)
			)
				continue;
			throw new Error('Unsupported PivotTable extension option');
		}
		return;
	}
	const allowed = profile[node.localName!]?.split(' ');
	if (!allowed) throw new Error('Unsupported PivotTable markup');
	const metadata = cache && node.localName === 'ext' && isCacheMetadata(node);
	if (node.localName === 'ext') {
		const uris = cache
			? ['{725AE2AE-9491-48be-B2B4-4EB974FC3084}']
			: [
					'{962EF5D1-5CA2-4c93-8EF4-DBF5C05439D2}',
					'{747A6164-185A-40DC-8AA5-F01512510D54}',
					'{2946ED86-A175-432a-8AC1-64E0C546D7DE}',
					'{0605FD5F-26C8-4aeb-8148-2DB25E43C511}',
				];
		if (!metadata && !uris.includes(node.getAttribute('uri') ?? ''))
			throw new Error('Unsupported PivotTable extension identity');
	}
	if (node.localName === 'cacheSource' && node.getAttribute('type') !== 'worksheet')
		throw new Error('Unsupported PivotTable data source');
	for (let i = 0; i < node.attributes.length; i++) {
		const attr = node.attributes.item(i)!;
		if (
			attr.name.startsWith('xmlns') ||
			(attr.namespaceURI === NS.mc && attr.localName === 'Ignorable') ||
			(attr.namespaceURI === 'http://schemas.microsoft.com/office/spreadsheetml/2014/revision' &&
				attr.localName === 'uid')
		)
			continue;
		if (
			!allowed.includes(attr.localName!) ||
			(attr.namespaceURI &&
				!(
					cache &&
					node.localName === 'pivotCacheDefinition' &&
					attr.namespaceURI === NS.r &&
					attr.localName === 'id'
				))
		)
			throw new Error('Unsupported PivotTable option');
		if (attr.localName === 'numFmtId' && !/^\d+$/.test(attr.value))
			throw new Error('Unsupported PivotTable field number format');
		if (attr.localName === 'databaseField' && attr.value !== '0')
			throw new Error('Unsupported PivotTable cache field');
		if (
			node.localName === 'pivotTableDefinition' &&
			['compact', 'compactData', 'outline', 'outlineData', 'dataOnRows'].includes(
				attr.localName!,
			) &&
			!['0', '1'].includes(attr.value)
		)
			throw new Error('Unsupported PivotTable global layout');
		if (
			node.localName === 'item' &&
			attr.localName === 't' &&
			!['default', 'data', ...PIVOT_SUBTOTAL_ORDER.map((fn) => PIVOT_SUBTOTALS[fn].item)].includes(
				attr.value,
			)
		)
			throw new Error('Unsupported PivotTable subtotal');
		if (attr.localName === 'f' && attr.value !== '1')
			throw new Error('Unsupported PivotTable calculated item flag');
		if (
			node.localName === 'item' &&
			['h', 'sd'].includes(attr.localName!) &&
			!['0', '1'].includes(attr.value)
		)
			throw new Error('Unsupported PivotTable item visibility');
		if (
			node.localName === 'pivotField' &&
			(['subtotalTop', 'defaultSubtotal'].includes(attr.localName!) ||
				attr.localName!.endsWith('Subtotal')) &&
			!['0', '1'].includes(attr.value)
		)
			throw new Error('Unsupported PivotTable subtotal option');
		if (
			node.localName === 'pivotField' &&
			((attr.localName === 'showAll' && attr.value !== '0') ||
				(['compact', 'outline'].includes(attr.localName!) && !['0', '1'].includes(attr.value)))
		)
			throw new Error('Unsupported PivotTable field layout');
	}
	if (!metadata) for (const child of elements(node)) inspect(child, profile, cache);
}

/** Only the explicitly modeled profile and inert native layout extensions are editable. */
export function assertPivotAdmission(table: XmlElement, cache: XmlElement): void {
	inspect(table, TABLE, false);
	inspect(cache, CACHE, true);
}

export function assertPivotRecords(records: XmlElement): void {
	inspect(
		records,
		{ pivotCacheRecords: 'count', r: '', x: 'v', s: 'v', n: 'v', b: 'v', e: 'v', d: 'v', m: '' },
		true,
	);
}
