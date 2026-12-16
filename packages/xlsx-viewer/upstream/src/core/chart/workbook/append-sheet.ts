// Allocate fresh chart data without rewriting existing worksheet cells or unknown package parts.
import { partNameKey } from '../../opc/part-names';
import { relationshipsPartFor, resolvePartPath } from '../../opc/relationships';
import { inspectVbaPackage, zipPackageReader } from '../../opc/vba-part';
import { dateZipEntries } from '../../opc/reproducible';
import { NS, buildXml, children, elements, first, parseXml, type XmlElement } from '../../xml';
import { parseCellAddress } from './cellref';
import { decodeXstring, encodeXstring } from '../../xml/xstring';
import { chartWorkbookRowsXml } from './create';
import { openEmbeddedPackage, requireUnsignedChartWorkbook, worksheetPathsByName } from './writer';

export interface AppendChartWorkbookSheetOptions {
	nameBase?: string;
	/**
	 * A sheet to write the rows over, keeping its name and place, instead of adding one: chart data
	 * the caller allocated earlier that nothing else reads. A name the workbook lacks adds a sheet.
	 */
	reuse?: string;
	/**
	 * Sheets to remove with their parts: chart data the caller allocated that nothing reads any more.
	 * The sheet the rows are written to is kept, and names the workbook lacks are ignored.
	 */
	drop?: readonly string[];
}
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORKBOOK = 'xl/workbook.xml';

const only = (element: XmlElement, names: readonly string[]) =>
	Array.from(element.attributes).every(
		(attribute) => names.includes(attribute.name) || attribute.name.startsWith('xmlns'),
	);
const SHEET_PARTS = ['dimension', 'sheetData', 'pageMargins'];

/**
 * A sheet still in the layout this allocator writes, as the cell writer leaves it: a dimension,
 * literal cells (numbers, errors, inline strings or emptied cells) and page margins, nothing else.
 * Another editor's formula, style, merge, protection or other worksheet feature makes it no longer
 * the session's to write over or remove.
 */
function isChartDataSheet(xml: string): boolean {
	const root = parseXml(xml, { label: 'Chart data worksheet' }).documentElement;
	if (root?.localName !== 'worksheet' || root.namespaceURI !== NS.x) return false;
	const parts = elements(root);
	if (parts.some((part) => part.namespaceURI !== NS.x || !SHEET_PARTS.includes(part.localName)))
		return false;
	const data = first(root, 'sheetData', NS.x);
	if (!data || elements(data).some((row) => row.localName !== 'row' || !only(row, ['r'])))
		return false;
	for (const row of elements(data))
		for (const cell of elements(row)) {
			const type = cell.getAttribute('t') ?? 'n';
			const values = elements(cell).map((child) => child.localName);
			if (
				cell.localName !== 'c' ||
				!only(cell, ['r', 't']) ||
				!parseCellAddress(cell.getAttribute('r') ?? '') ||
				!['n', 'e', 'inlineStr'].includes(type) ||
				values.length > 1 ||
				(values[0] !== undefined && values[0] !== (type === 'inlineStr' ? 'is' : 'v'))
			)
				return false;
			const text = first(cell, 'is', NS.x);
			if (text && elements(text).some((child) => child.localName !== 't')) return false;
		}
	return true;
}
function element(parent: XmlElement, local: string): XmlElement {
	return parent.ownerDocument!.createElementNS(
		parent.namespaceURI,
		parent.prefix ? `${parent.prefix}:${local}` : local,
	);
}
const freeName = (taken: (candidate: string) => boolean, make: (n: number) => string) => {
	for (let n = 1; ; n++) if (!taken(make(n))) return make(n);
};

/**
 * Write chart rows to one visible worksheet, a fresh one or `options.reuse`, and select it; remove
 * `options.drop`. Every other sheet, cell and package part is kept.
 */
export async function appendChartWorkbookSheet(
	bytes: Uint8Array,
	rowsForName: (sheetName: string) => readonly (readonly (string | number | null)[])[],
	options: AppendChartWorkbookSheetOptions = {},
): Promise<{ bytes: Uint8Array; sheetName: string }> {
	const zip = await openEmbeddedPackage(bytes);
	await requireUnsignedChartWorkbook(zip);
	const vba = await inspectVbaPackage(zipPackageReader(zip), WORKBOOK);
	if (vba.hasProject || vba.suspicious || vba.macroSheets)
		throw new Error('Change the sheet structure in Excel to preserve the workbook’s macros.');
	const read = async (path: string) => {
		const text = await zip.file(path)?.async('string');
		if (!text) throw new Error(`Chart workbook part is missing: ${path}`);
		return parseXml(text, { label: 'Chart workbook' }).documentElement;
	};
	const workbook = await read(WORKBOOK),
		rels = await read('xl/_rels/workbook.xml.rels'),
		types = await read('[Content_Types].xml');
	const protection = first(workbook, 'workbookProtection', NS.x);
	if (['1', 'true'].includes(protection?.getAttribute('lockStructure') ?? ''))
		throw new Error('The chart workbook structure is protected.');
	const sheets = first(workbook, 'sheets', NS.x);
	if (!sheets) throw new Error('The chart workbook has no sheets element.');
	const entries = children(sheets, 'sheet', NS.x);
	const sheetIds = entries.map((sheet) => Number(sheet.getAttribute('sheetId')));
	if (sheetIds.some((n) => !Number.isSafeInteger(n) || n < 1))
		throw new Error('The chart workbook has invalid sheet identifiers.');
	const relationships = children(rels, 'Relationship', NS.rels);
	const overrides = children(types, 'Override', NS.contentTypes);
	const paths = await worksheetPathsByName(zip);
	if (entries.length && !paths.size)
		throw new Error('The chart workbook has no unambiguous worksheet relationships.');
	const taken = new Set(Object.keys(zip.files).map(partNameKey));
	for (const rel of relationships)
		if (rel.getAttribute('TargetMode') !== 'External')
			taken.add(partNameKey(resolvePartPath(WORKBOOK, rel.getAttribute('Target') ?? '')));
	for (const override of overrides) taken.add(partNameKey(override.getAttribute('PartName') ?? ''));
	const nameOf = (sheet: XmlElement) => decodeXstring(sheet.getAttribute('name') ?? '');
	const named = (name: string | undefined) =>
		name === undefined
			? undefined
			: entries.find((sheet) => nameOf(sheet).toLowerCase() === name.toLowerCase());
	// Session ownership is necessary but no longer sufficient if another editor
	// has added a drawing, a formula, protection or other worksheet features.
	const partOf = async (sheet: XmlElement) => {
		const part = paths.get(nameOf(sheet).toLowerCase());
		if (!part || taken.has(partNameKey(relationshipsPartFor(part)))) return;
		const rel = relationships.find(
			(item) => item.getAttribute('Id') === sheet.getAttributeNS(NS.r, 'id'),
		);
		if (!rel || sheet.hasAttribute('state')) return;
		const xml = await zip.file(part)?.async('string');
		if (!xml || !isChartDataSheet(xml)) return;
		return { rel, part };
	};
	const reused = named(options.reuse);
	const reusedPart = reused && (await partOf(reused));
	let target: XmlElement, part: string;
	if (reused && reusedPart) {
		target = reused;
		part = reusedPart.part;
	} else {
		const names = new Set(entries.map((sheet) => nameOf(sheet).toLowerCase()));
		const base = options.nameBase ?? 'ChartData';
		if (!base.trim() || /[\\/?*[\]:]/u.test(base) || base.startsWith("'") || base.endsWith("'"))
			throw new RangeError('Invalid chart data sheet name.');
		const sheetName = freeName(
			(candidate) => names.has(candidate.toLowerCase()),
			(n) => `${base.slice(0, 31 - String(n).length)}${n}`,
		);
		part = freeName(
			(candidate) =>
				taken.has(partNameKey(candidate)) ||
				taken.has(partNameKey(relationshipsPartFor(candidate))),
			(n) => `xl/worksheets/sheet${n}.xml`,
		);
		const ids = new Set(relationships.map((rel) => rel.getAttribute('Id')));
		const id = freeName(
			(candidate) => ids.has(candidate),
			(n) => `rId${n}`,
		);
		target = element(sheets, 'sheet');
		target.setAttribute('name', encodeXstring(sheetName));
		target.setAttribute('sheetId', String(Math.max(0, ...sheetIds) + 1));
		target.setAttributeNS(NS.r, 'r:id', id);
		sheets.appendChild(target);
		const relationship = element(rels, 'Relationship');
		relationship.setAttribute('Id', id);
		relationship.setAttribute('Type', `${NS.r}/worksheet`);
		relationship.setAttribute('Target', part.slice(3));
		rels.appendChild(relationship);
		const override = element(types, 'Override');
		override.setAttribute('PartName', `/${part}`);
		override.setAttribute(
			'ContentType',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
		);
		types.appendChild(override);
	}
	const sheetName = nameOf(target);
	const rows = rowsForName(sheetName);
	if (rows.length > 1048576 || rows.some((row) => row.length > 16384))
		throw new RangeError('Chart data exceeds worksheet bounds.');
	rows.forEach((row) => {
		for (const value of row)
			if (typeof value === 'number' && !Number.isFinite(value))
				throw new RangeError('Chart workbook numbers must be finite.');
	});
	const removed: string[] = [];
	const definedNames = first(workbook, 'definedNames', NS.x);
	for (const name of options.drop ?? []) {
		const sheet = named(name);
		const dropped = sheet && sheet !== target && (await partOf(sheet));
		if (!sheet || !dropped || !sheet.parentNode) continue;
		// Sheet-scoped names follow their sheet; the ones after it move up one place.
		const index = children(sheets, 'sheet', NS.x).indexOf(sheet);
		for (const definedName of definedNames ? children(definedNames, 'definedName', NS.x) : []) {
			const scope = Number(definedName.getAttribute('localSheetId') ?? NaN);
			if (scope === index) definedNames!.removeChild(definedName);
			else if (scope > index) definedName.setAttribute('localSheetId', String(scope - 1));
		}
		sheets.removeChild(sheet);
		rels.removeChild(dropped.rel);
		for (const override of overrides)
			if (override.getAttribute('PartName')?.toLowerCase() === `/${dropped.part}`.toLowerCase())
				types.removeChild(override);
		removed.push(dropped.part);
	}
	if (definedNames && children(definedNames, 'definedName', NS.x).length === 0)
		workbook.removeChild(definedNames);
	// Edit Data must open the sheet the chart now reads, while other worksheet parts stay intact.
	let views = first(workbook, 'bookViews', NS.x);
	if (!views) {
		views = element(workbook, 'bookViews');
		workbook.insertBefore(views, sheets);
	}
	let workbookViews = children(views, 'workbookView', NS.x);
	if (workbookViews.length === 0) {
		const view = element(views, 'workbookView');
		views.appendChild(view);
		workbookViews = [view];
	}
	const active = children(sheets, 'sheet', NS.x).indexOf(target);
	for (const view of workbookViews) {
		view.setAttribute('activeTab', String(active));
		if (Number(view.getAttribute('firstSheet') ?? 0) > active)
			view.setAttribute('firstSheet', String(active));
	}
	for (const path of removed) zip.remove(path);
	zip.file(WORKBOOK, DECLARATION + buildXml(workbook), { createFolders: false });
	zip.file('xl/_rels/workbook.xml.rels', DECLARATION + buildXml(rels), { createFolders: false });
	zip.file('[Content_Types].xml', DECLARATION + buildXml(types), { createFolders: false });
	zip.file(part, chartWorkbookRowsXml(rows), { createFolders: false });
	dateZipEntries(zip);
	return {
		bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }),
		sheetName,
	};
}
