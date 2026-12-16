import { buildXml, parseXml } from '../../xml/index';
import { formatAddress, formatRange } from '../address';
import type { OpenDocumentReport, PivotTable, Workbook, Worksheet } from '../model';
import { pivotColumnFields, pivotRowFields, pivotValuesIndex } from '../pivot/axes';
import { pivotItems, pivotValueKey } from '../pivot/data';
import { pivotMeasures } from '../pivot/measures';
import { pivotSourceRange } from '../pivot/source';
import { fieldSubtotalFunctions } from '../pivot/subtotals';
import { NS, child, esc } from './odf';
import { memberName, pilotAttr, pilotFunction } from './pilot-fields';
import { readTableRange, splitRanges, tableRange } from './ranges';
import { sheetRef } from './formula-write';
import { localDefinition } from './read-reports';

function axisField(pivot: PivotTable, field: string, axis: 'column' | 'row' | 'page') {
	const selected = axis === 'page' ? pivot.pageFilter?.item : undefined;
	const page = selected === undefined ? '' : ` table:selected-page="${esc(memberName(selected))}"`;
	const tag = `<table:data-pilot-field table:source-field-name="${esc(field)}" table:orientation="${axis}" table:function="auto"${page}>`;
	const totals = fieldSubtotalFunctions(pivot, field);
	let level = '';
	if (axis !== 'page' && (totals === 'auto' || totals.length)) {
		const functions = totals === 'auto' ? ['auto'] : totals.map(pilotFunction);
		level +=
			'<table:data-pilot-subtotals>' +
			functions.map((fn) => `<table:data-pilot-subtotal table:function="${fn}"/>`).join('') +
			'</table:data-pilot-subtotals>';
	}
	const filter = pivot.itemFilters?.find((item) => item.field === field);
	if (filter?.hidden.length) {
		const hidden = new Set(filter.hidden.map(pivotValueKey));
		const seen = new Set<string>();
		let members = '';
		for (const item of pivotItems(pivot, field)) {
			const name = memberName(item);
			if (seen.has(name)) throw new Error('Ambiguous PivotTable member');
			seen.add(name);
			members += `<table:data-pilot-member table:name="${esc(name)}" table:display="${!hidden.has(pivotValueKey(item))}" table:show-details="true"/>`;
		}
		level += `<table:data-pilot-members>${members}</table:data-pilot-members>`;
	}
	if (axis === 'row') {
		const mode =
			pivot.layout === 'outline'
				? `outline-subtotals-${pivot.subtotalPosition ?? 'top'}`
				: 'tabular-layout';
		level += `<table:data-pilot-layout-info table:layout-mode="${mode}" table:add-empty-lines="${!!pivot.display?.blankRows}"/>`;
	}
	const group = pivot.fieldGroups?.find((g) => g.field === field);
	const groups = group
		? `<table:data-pilot-groups table:start="${group.start}" table:end="${group.end}" table:step="${group.by}"/>`
		: '';
	return `${tag}<table:data-pilot-level table:show-empty="false">${level}</table:data-pilot-level>${groups}</table:data-pilot-field>`;
}

/** Field buttons sit on the field captions, above the first row of items. */
function reportButtons(pivot: PivotTable, sheet: string) {
	const buttons: string[] = [];
	const { start, end } = pivot.location;
	const add = (row: number, col: number) => {
		if (row <= end.row && col <= end.col)
			buttons.push(sheetRef(sheet) + formatAddress({ row, col }));
	};
	if (pivot.pageFilter) add(start.row, start.col);
	if (pivot.display?.showHeaders !== false) {
		const compact = pivot.layout === 'compact';
		const rowCount = compact
			? 1
			: pivotRowFields(pivot).length + Number(pivot.valuesAxis === 'rows');
		const columns = pivotColumnFields(pivot).length;
		const top = start.row + (pivot.pageFilter ? 2 : 0);
		const multiple = pivot.valuesAxis !== 'rows' && !!pivot.additionalValues?.length;
		const labels = top + (columns ? columns + Number(multiple) : 0);
		for (let i = 0; i < rowCount; i++) add(labels, start.col + i);
		const count = compact ? Math.min(1, columns) : columns + Number(columns > 0 && multiple);
		for (let i = 0; i < count; i++) add(top, start.col + rowCount + i);
	}
	return esc(buttons.join(' '));
}

function reportXml(pivot: PivotTable, source: string, sheet: string, loss: Set<string>): string {
	const target = tableRange(sheet, pivot.location);
	const rows = pivotRowFields(pivot);
	const columns = pivotColumnFields(pivot);
	const page = pivot.pageFilter;
	const axes = new Set([...rows, ...columns, ...(page ? [page.field] : [])]);
	if (
		pivot.formulaFields?.length ||
		pivot.calculatedField ||
		pivot.calculatedItems?.length ||
		pivot.dateGroups?.length ||
		pivot.condition ||
		pivot.moreConditions?.length ||
		pivot.dateFilter ||
		pivot.itemFilters?.some((item) => !axes.has(item.field)) ||
		pivot.display?.collapsed
	)
		throw new Error('Unsupported PivotTable computation');
	if (
		pivot.layout === 'compact' ||
		pivot.repeatLabels ||
		pivot.display?.showHeaders === false ||
		pivot.itemNames?.length ||
		pivot.display?.style ||
		pivot.display?.showDrill === false
	)
		loss.add('Some PivotTable styles, labels or layout options may change in .ods.');
	const onRows = pivot.display?.rowGrandTotals !== false;
	const onColumns = pivot.display?.colGrandTotals !== false;
	const grand = onRows ? (onColumns ? 'both' : 'row') : onColumns ? 'column' : 'none';
	const measures = pivotMeasures(pivot);
	const position = pivotValuesIndex(pivot);
	const values = `<table:data-pilot-field table:source-field-name="" table:is-data-layout-field="true" table:orientation="${position < 0 ? 'column' : 'row'}" table:function="auto"/>`;
	const rowFields = rows.map((field) => axisField(pivot, field, 'row'));
	const colFields = columns.map((field) => axisField(pivot, field, 'column'));
	if (measures.length > 1) {
		if (position < 0) colFields.push(values);
		else rowFields.splice(position, 0, values);
	}
	const fields = measures.map(
		(measure) =>
			`<table:data-pilot-field table:source-field-name="${esc(measure.field)}" table:orientation="data" table:function="${pilotFunction(measure.aggregate)}" tableooo:display-name="${esc(measure.caption)}"/>`,
	);
	const filter = page ? axisField(pivot, page.field, 'page') : '';
	return (
		`<table:data-pilot-table table:name="${esc(pivot.name)}" table:target-range-address="${esc(target)}" table:buttons="${reportButtons(pivot, sheet)}" table:grand-total="${grand}" table:show-filter-button="false">` +
		`<table:source-cell-range table:cell-range-address="${esc(source)}"/>` +
		filter +
		rowFields.join('') +
		colFields.join('') +
		fields.join('') +
		'</table:data-pilot-table>'
	);
}

/** Keep unedited report settings, including Calc extensions. Resolve both sheet
 * identities before reusing the XML. Never redirect a deleted sheet's references. */
function originalReport(
	def: OpenDocumentReport,
	host: Worksheet,
	source: Worksheet,
	pivot?: PivotTable,
): string | undefined {
	if (def.owner !== host.sheetId || def.sourceId !== source.sheetId) return;
	const node = parseXml(def.xml).documentElement;
	if (!localDefinition(node)) return;
	const set = (element: Element, key: string, value: string) => {
		const name = element.getAttributeNodeNS(NS.table, key)?.name ?? 'table:' + key;
		element.setAttributeNS(NS.table, name, value);
	};
	if (pilotAttr(node, 'name') !== def.name) set(node, 'name', def.name);
	const src = child(node, NS.table, 'source-cell-range');
	if (!src) return;
	const from = readTableRange(pilotAttr(src, 'cell-range-address') ?? '');
	const to = readTableRange(pilotAttr(node, 'target-range-address') ?? '');
	if (!from || !to) return;
	if (from.sheet !== source.name || formatRange(from.range) !== formatRange(def.source)) {
		set(src, 'cell-range-address', tableRange(source.name, def.source));
	}
	if (to.sheet !== host.name || formatRange(to.range) !== formatRange(def.location)) {
		if (pivot) return;
		set(node, 'target-range-address', tableRange(host.name, def.location));
		const buttons = splitRanges(pilotAttr(node, 'buttons') ?? '') ?? [];
		const moved: string[] = [];
		for (const address of buttons) {
			const button = readTableRange(address);
			if (!button || button.sheet !== to.sheet) continue;
			const row = button.range.start.row + def.location.start.row - to.range.start.row;
			const col = button.range.start.col + def.location.start.col - to.range.start.col;
			if (row >= 0 && col >= 0) moved.push(sheetRef(host.name) + formatAddress({ row, col }));
		}
		if (moved.length) set(node, 'buttons', moved.join(' '));
		else node.removeAttributeNS(NS.table, 'buttons');
	}
	return buildXml(node);
}

export function writeReports(workbook: Workbook, loss: Set<string>): string {
	const sheets = new Map(workbook.sheets.map((s) => [s.sheetId, s]));
	const output: string[] = [];
	const omitted = () =>
		loss.add('Some PivotTables could only be saved as displayed cells in .ods.');
	for (const [index, sheet] of workbook.sheets.entries()) {
		for (const def of sheet.odsReports ?? []) {
			if (def.editable) continue;
			const source = sheets.get(def.sourceId);
			const xml = source && originalReport(def, sheet, source);
			if (xml) output.push(xml);
			else omitted();
		}
		for (const pivot of sheet.pivotTables ?? []) {
			try {
				const range = pivotSourceRange(workbook, index, pivot.source);
				const source = workbook.sheets[range.sheet]!;
				const def = sheet.odsReports?.find((entry) => entry.editable && entry.name === pivot.name);
				const original =
					!pivot.dirty && def && formatRange(range.range) === formatRange(def.source)
						? originalReport(def, sheet, source, pivot)
						: undefined;
				output.push(
					original ?? reportXml(pivot, tableRange(source.name, range.range), sheet.name, loss),
				);
			} catch {
				omitted();
			}
		}
	}
	return output.length
		? `<table:data-pilot-tables>${output.join('')}</table:data-pilot-tables>`
		: '';
}
