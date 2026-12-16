import { buildXml } from '../../xml/index';
import { formatRange, quoteSheetName, rangesIntersect, type CellRange } from '../address';
import type { OpenDocumentReport, PivotTable, Workbook, Worksheet } from '../model';
import { pivotGrid } from '../pivot/aggregate';
import { admitPivotOutput } from '../pivot/captions-read';
import { pivotSourceData } from '../pivot/data';
import { pivotDateFieldsOf, pivotSourceDateFormats, roundDateRecords } from '../pivot/dates';
import { MAX_ODS_CELLS, NS, child, is, kids } from './odf';
import { enabled, pilotAttr, pilotFields } from './pilot-fields';
import { readTableRange } from './ranges';

const area = ({ start, end }: CellRange) => (end.row - start.row + 1) * (end.col - start.col + 1);

/** Only retain local report markup. Never carry a service, credentials or event handlers. */
const reportNamespaces = new Set<string>([NS.table, NS.calcext, NS.tableooo, NS.loext]);

export function localDefinition(node: Element): boolean {
	if (!is(node, NS.table, 'data-pilot-table')) return false;
	const stack = [node];
	let sources = 0;
	while (stack.length) {
		const current = stack.pop()!;
		const key = current.localName;
		if (!reportNamespaces.has(current.namespaceURI ?? '')) return false;
		if (is(current, NS.table, 'source-cell-range')) sources++;
		else if (!key.startsWith('data-pilot-') && !key.startsWith('filter')) return false;
		for (const attribute of Array.from(current.attributes)) {
			if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) continue;
			if (!reportNamespaces.has(attribute.namespaceURI ?? '')) return false;
		}
		for (const entry of kids(current)) stack.push(entry);
	}
	return sources === 1;
}

function importReport(
	node: Element,
	book: Workbook,
	host: Worksheet,
	index: number,
	def: OpenDocumentReport,
	source: Worksheet,
): PivotTable | undefined {
	const range = child(node, NS.table, 'source-cell-range');
	if (
		kids(range).length ||
		enabled(node, 'identify-categories') ||
		enabled(node, 'ignore-empty-rows') ||
		!enabled(node, 'drill-down-on-double-click', true) ||
		!def.name ||
		def.name.length > 255 ||
		(source === host && rangesIntersect(def.source, def.location)) ||
		host.merges.some((merge) => rangesIntersect(merge, def.location))
	)
		return;
	const address = `${quoteSheetName(source.name)}!${formatRange(def.source)}`;
	const data = pivotSourceData(book, index, address);
	const pivot = pilotFields(node, data, def.name, structuredClone(def.location));
	if (book.date1904) pivot.date1904 = true;
	const dates = pivotDateFieldsOf(book, index, pivot);
	if (dates.length) {
		pivot.dateFields = dates;
		roundDateRecords(pivot, dates, book.date1904);
		const formats = pivotSourceDateFormats(book, index, pivot.source, pivot.fields, dates);
		if (formats.length) pivot.dateFormats = formats;
	}
	// Calc may include a filter button and a spacer above the actual report. They
	// are not part of Excel's location and must not be erased by a refresh.
	const grid = pivotGrid(pivot);
	const { start, end } = pivot.location;
	const extra = end.row - start.row + 1 - grid.values.length;
	if (
		grid.values[0]?.length !== end.col - start.col + 1 ||
		(extra !== 0 && (!enabled(node, 'show-filter-button', true) || extra < 1 || extra > 2))
	)
		return;
	start.row += extra;
	admitPivotOutput(pivot, host, {});
	return pivot;
}

/** Keep source output cells intact. A refresh is always a separate explicit edit. */
export function readReports(
	spreadsheet: Element,
	book: Workbook,
	warn: (message: string) => void,
	maxElements: number,
): void {
	const reports = child(spreadsheet, NS.table, 'data-pilot-tables');
	if (!reports) return;
	const sheets = new Map(book.sheets.map((sheet, i) => [sheet.name, { sheet, i }]));
	const names = new Set<string>();
	const entries: {
		node: Element;
		def: OpenDocumentReport;
		host: Worksheet;
		index: number;
		source: Worksheet;
	}[] = [];
	let budget = Math.min(MAX_ODS_CELLS, maxElements);
	const omitted = () =>
		warn(
			'Some PivotTables have unsupported sources or addresses. Only their displayed cells were imported.',
		);
	for (const node of kids(reports)) {
		const source = child(node, NS.table, 'source-cell-range');
		const from = readTableRange(pilotAttr(source, 'cell-range-address') ?? '');
		const to = readTableRange(pilotAttr(node, 'target-range-address') ?? '');
		const name = pilotAttr(node, 'name') ?? '';
		const owner = to && sheets.get(to.sheet);
		const data = from && sheets.get(from.sheet);
		if (
			!from ||
			!to ||
			!owner ||
			!data ||
			!name ||
			names.has(name.toLowerCase()) ||
			entries.length >= 1024 ||
			!localDefinition(node)
		) {
			omitted();
			continue;
		}
		names.add(name.toLowerCase());
		const def: OpenDocumentReport = {
			name,
			sourceId: data.sheet.sheetId,
			source: from.range,
			owner: owner.sheet.sheetId,
			location: to.range,
			xml: buildXml(node),
			editable: false,
		};
		(owner.sheet.odsReports ??= []).push(def);
		entries.push({ node, def, host: owner.sheet, index: owner.i, source: data.sheet });
	}
	for (const { node, def, host, index, source } of entries) {
		const cost = area(def.source) + area(def.location);
		if (
			cost <= budget &&
			!host.odsReports?.some(
				(other) => other !== def && rangesIntersect(other.location, def.location),
			)
		) {
			budget -= cost;
			try {
				const pivot = importReport(node, book, host, index, def, source);
				if (pivot) {
					def.editable = true;
					(host.pivotTables ??= []).push(pivot);
					continue;
				}
			} catch {
				// Invalid fields, groups and overlarge output stay in the original definition.
			}
		}
		const key = 'source:unsupportedPivotNames';
		host.preserved.set(key, [...(host.preserved.get(key) ?? []), def.name]);
		warn(
			'Some PivotTables are preserved in .ods but cannot be refreshed here. Excel export keeps their displayed cells only.',
		);
	}
}
