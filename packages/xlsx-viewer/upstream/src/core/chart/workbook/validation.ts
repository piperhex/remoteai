/**
 * The all-or-nothing check an atomic workbook write runs before any worksheet changes: every
 * reference resolves to existing literal cells of a local worksheet, no write conflicts with
 * another, and (optionally) the cells still hold what the chart cache says.
 *
 * @module chart/workbook/validation
 */
import type JSZip from 'jszip';
import { parseXml, type XmlElement } from '../../xml/index';
import {
	formatCellAddress,
	parseCellAddress,
	parseChartFormulaRange,
	rangeCellAddress,
} from './cellref';
import { childNamed, childrenNamed, stringItemText, worksheetData } from './sheet-cells';
import { decodeXstring } from '../../xml/xstring';
import { isErrorCode } from '../../xlsx/model';
import { sharedStringItems } from './parts';
import type { ChartWorkbookWrite } from './writer';

function unsupported(reason: string): never {
	throw new Error(`Chart label replacement requires direct literal workbook cells: ${reason}.`);
}

async function readCells(
	zip: JSZip,
	path: string,
	targeted: boolean,
): Promise<Map<string, XmlElement>> {
	const file = zip.file(path);
	if (!file) unsupported('a referenced worksheet is missing');
	let data: XmlElement | undefined;
	try {
		const doc = parseXml(await file.async('string'), { label: 'Worksheet' });
		if (childNamed(doc.documentElement ?? undefined, 'sheetProtection'))
			unsupported('a worksheet is protected');
		data = worksheetData(doc);
	} catch {
		unsupported('a worksheet cannot be parsed');
	}
	if (!data) unsupported('a worksheet has no cell data');
	const cells = new Map<string, XmlElement>();
	let lastRow = 0;
	for (const row of childrenNamed(data, 'row')) {
		const number = Number(row.getAttribute('r'));
		if (!Number.isSafeInteger(number) || number <= lastRow || number > 1048576)
			unsupported('a worksheet row is missing or out of order');
		lastRow = number;
		let lastColumn = -1;
		for (const cell of childrenNamed(row, 'c')) {
			const ref = cell.getAttribute('r');
			const at = ref && parseCellAddress(ref);
			if (
				!ref ||
				!at ||
				at.row + 1 !== number ||
				at.col <= lastColumn ||
				formatCellAddress(at) !== ref
			)
				unsupported('duplicate or unidentified worksheet cells are not supported');
			lastColumn = at.col;
			cells.set(ref, cell);
			const formula = childNamed(cell, 'f');
			if (formula && (!targeted || formula.hasAttribute('ref')))
				unsupported('formula-dependent workbooks are not supported');
		}
	}
	return cells;
}

/** The text element a string cell reads from: its shared string item or its inline string. */
function stringItem(cell: XmlElement, shared: readonly XmlElement[]): XmlElement | undefined {
	const type = cell.getAttribute('t') || 'n';
	if (type === 's') {
		const index = childNamed(cell, 'v')?.textContent;
		const item = index && /^\d+$/.test(index) && shared[Number(index)];
		if (!item) unsupported('a shared string cannot be resolved');
		return item;
	}
	return childNamed(cell, 'is');
}

/** Validate the complete transaction before the writer changes any worksheet. */
export async function validateAtomicChartWorkbookWrites(
	zip: JSZip,
	paths: ReadonlyMap<string, string>,
	writes: readonly ChartWorkbookWrite[],
	requireCurrentValues = false,
	targeted = false,
): Promise<void> {
	const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
	if (relsXml)
		for (const rel of childrenNamed(parseXml(relsXml).documentElement ?? undefined, 'Relationship'))
			if (rel.getAttribute('TargetMode') === 'External')
				unsupported('external worksheet relationships are not supported');
	const cellsByPath = new Map<string, Map<string, XmlElement>>();
	if (!targeted)
		for (const path of new Set(paths.values()))
			cellsByPath.set(path, await readCells(zip, path, false));
	const shared = await sharedStringItems(zip);
	const destinations = new Map<string, { value: string; numeric: boolean }>();
	for (const write of writes) {
		const range = parseChartFormulaRange(write.formula);
		if (!range || /[[\]:!]/u.test(range.sheetName))
			unsupported('a range is not a direct local reference');
		if (
			[range.start, range.end].some(
				(cell) => cell.row < 0 || cell.row >= 1048576 || cell.col < 0 || cell.col >= 16384,
			)
		)
			unsupported('a source cell lies outside the worksheet limits');
		const addressAt = rangeCellAddress(range, write.cellCount);
		const path = paths.get(range.sheetName.toLowerCase());
		if (targeted && path && !cellsByPath.has(path))
			cellsByPath.set(path, await readCells(zip, path, true));
		const cells = path ? cellsByPath.get(path) : undefined;
		if (!addressAt || !path || !cells) unsupported('a source range cannot be resolved');
		for (const { index, value, previous } of write.cells) {
			if (!Number.isSafeInteger(index) || index < 0 || index >= write.cellCount)
				unsupported('a source cell lies outside the reference');
			if (
				write.isNumeric &&
				value !== '' &&
				!isErrorCode(value) &&
				(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(value) ||
					!Number.isFinite(Number(value)))
			)
				unsupported('a numeric cache value is not finite');
			if (!write.isNumeric && value.length > 32767)
				unsupported('a worksheet string exceeds Excel’s length limit');
			const address = addressAt(index);
			const key = `${path}!${address}`;
			const prior = destinations.get(key);
			if (prior && (prior.value !== value || prior.numeric !== write.isNumeric))
				unsupported('overlapping source ranges request conflicting values');
			destinations.set(key, { value, numeric: write.isNumeric });
			const cell = cells.get(address);
			// An absent cell is an empty one (a writer leaves blanks out); the cell writer adds it.
			if (!cell) {
				if ((requireCurrentValues && value !== '') || (previous != null && previous !== ''))
					unsupported('the workbook and chart caches disagree');
				continue;
			}
			if (childNamed(cell, 'f')) unsupported('a source cell contains a formula');
			if (cell.hasAttribute('cm') || cell.hasAttribute('vm') || childNamed(cell, 'extLst'))
				unsupported('a source cell has attached metadata');
			const type = cell.getAttribute('t') || 'n';
			const text = stringItem(cell, shared);
			if (
				text &&
				Array.from(text.childNodes).some(
					(node) => node.nodeType === 1 && (node as XmlElement).localName !== 't',
				)
			)
				unsupported('rich worksheet strings require source-workbook editing');
			if (requireCurrentValues || previous !== undefined) {
				const raw = childNamed(cell, 'v')?.textContent ?? undefined;
				const current = text
					? stringItemText(text)
					: type === 'str' && raw !== undefined
						? decodeXstring(raw)
						: raw;
				// Excel caches a text cell of a value range as 0.
				const cachedAsZero = (expected: string) =>
					!!text && Number(expected) === 0 && /\S/u.test(expected);
				const matches = (expected: string | null) =>
					expected === null || expected === ''
						? current === undefined || current === ''
						: write.isNumeric
							? isErrorCode(expected)
								? type === 'e' && current === expected
								: (type === 'n' && !!current?.trim() && Number(current) === Number(expected)) ||
									cachedAsZero(expected)
							: current === expected;
				if (
					(requireCurrentValues && !matches(value)) ||
					(previous !== undefined && !matches(previous) && !matches(value))
				)
					unsupported('the workbook and chart caches disagree');
			}
			if (
				!['n', 's', 'inlineStr', 'str'].includes(type) &&
				!(type === 'e' && write.isNumeric && isErrorCode(childNamed(cell, 'v')?.textContent ?? ''))
			)
				unsupported('a source cell has an unsupported value type');
		}
	}
}
