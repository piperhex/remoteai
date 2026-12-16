import type * as Y from 'yjs';
import { snapshotEqual } from '../../collab/merge-values';
import { elements, parseXml } from '../../xml/index';
import type { Workbook } from '../model';
import { SourceIndex } from '../read/package';
import { WORKSHEET_CHILD_ORDER } from '../read/worksheet-children';
import { outerXml } from '../read/xml-util';
import { childMap, sharedWorkbook } from './schema';
import { sheetEntries } from './sheets';

const BOOK_MAPPED = new Set([
	'sheets',
	'styles',
	'definedNames',
	'date1904',
	'source',
	'format',
	'warnings',
	'signatures',
]);
const SHEET_MAPPED = new Set([
	'name',
	'sheetId',
	'state',
	'rows',
	'rowInfo',
	'columns',
	'defaultRowHeight',
	'defaultColWidth',
	'merges',
	'tabColor',
	'threadedCommentsXml',
]);
const CELL_MAPPED = new Set([
	'value',
	'formula',
	'arrayRange',
	'styleId',
	'richText',
	'phonetic',
	'dynamicArray',
	'legacyFormula',
]);
const omit = (object: object, keys: Set<string>) =>
	Object.fromEntries(Object.entries(object).filter(([key]) => !keys.has(key)));

export function workbookResidual(workbook: Workbook, doc: Y.Doc) {
	const entries = sheetEntries(sharedWorkbook(doc).sheets);
	const keys = new Map(entries.map((entry) => [entry.sheetId, entry.key]));
	const active = workbook.sheets[workbook.activeSheet];
	return {
		active: active && keys.get(active.sheetId),
		book: {
			...omit(workbook, new Set([...BOOK_MAPPED, 'activeSheet'])),
			// Producer save stamps are not competing document edits; the remote stamps win.
			properties: omit(workbook.properties, new Set(['modified', 'lastModifiedBy'])),
		},
		sheets: Object.fromEntries(
			workbook.sheets.map((sheet) => {
				const key = keys.get(sheet.sheetId);
				if (!key) throw new Error('A saved sheet has no shared identity.');
				const cells: Record<string, unknown> = {};
				for (const [row, values] of sheet.rows)
					for (const [col, cell] of values) {
						const extra = omit(cell, CELL_MAPPED);
						if (Object.keys(extra).length) cells[`${row},${col}`] = extra;
					}
				return [key, { properties: omit(sheet, SHEET_MAPPED), cells }];
			}),
		),
	};
}

/** The model starts as a copy of the baseline. Remove properties deleted in the merge
 * before applying the survivors so clearing a password or a code name is visible. */
function replaceResidual(target: object, mapped: Set<string>, next: Record<string, unknown>) {
	for (const key of Object.keys(target))
		if (!mapped.has(key) && !Object.hasOwn(next, key)) Reflect.deleteProperty(target, key);
	Object.assign(target, next);
}

export function applyWorkbookResidual(
	workbook: Workbook,
	doc: Y.Doc,
	value: ReturnType<typeof workbookResidual>,
) {
	const entries = sheetEntries(sharedWorkbook(doc).sheets);
	if (!entries.length || entries.length !== workbook.sheets.length)
		throw new Error('The combined workbook has no consistent sheet list.');
	replaceResidual(workbook, BOOK_MAPPED, value.book);
	const active = entries.findIndex(
		(entry) => entry.key === value.active && entry.state === 'visible',
	);
	workbook.activeSheet =
		active >= 0
			? active
			: Math.max(
					0,
					entries.findIndex((entry) => entry.state === 'visible'),
				);
	for (const [index, sheet] of workbook.sheets.entries()) {
		const key = entries[index]?.key;
		const residual = key ? value.sheets[key] : undefined;
		if (!residual) throw new Error('A combined sheet is missing its source settings.');
		replaceResidual(sheet, SHEET_MAPPED, residual.properties);
		for (const [row, values] of sheet.rows)
			for (const [col, cell] of values)
				replaceResidual(
					cell,
					CELL_MAPPED,
					(residual.cells[`${row},${col}`] ?? {}) as Record<string, unknown>,
				);
	}
}

/** Formula result caches are derived, not user edits. The combined workbook asks Excel to recalc. */
export function stripFormulaCaches(doc: Y.Doc): boolean {
	let formulas = false;
	for (const entry of sheetEntries(sharedWorkbook(doc).sheets)) {
		const cells = childMap(entry.map, 'cells');
		if (!cells) continue;
		for (const [address, raw] of cells) {
			const cell = raw as Record<string, unknown>;
			if (typeof cell?.f !== 'string') continue;
			formulas = true;
			const { v: _value, t: _type, ...rest } = cell;
			cells.set(address, rest);
		}
	}
	return formulas;
}

/** Unknown source fragments of regenerated parts must not silently take the remote branch. */
export function unsupportedSourceChanges(workbooks: Workbook[]): string[] {
	const issues: string[] = [];
	const allowed: Record<string, Set<string>> = {
		worksheet: new Set(WORKSHEET_CHILD_ORDER.filter((name) => name !== 'extLst')),
		workbook: new Set([
			'fileVersion',
			'sheets',
			'definedNames',
			'bookViews',
			'calcPr',
			'workbookPr',
			'workbookProtection',
			'customWorkbookViews',
			'oleSize',
		]),
		styleSheet: new Set([
			'numFmts',
			'fonts',
			'fills',
			'borders',
			'cellStyleXfs',
			'cellXfs',
			'cellStyles',
			'dxfs',
		]),
		sst: new Set(['si']),
	};
	const fingerprints = workbooks.map((book) => {
		const source = book.source && new SourceIndex(book.source.parts);
		const out: Record<string, string[]> = {};
		if (!source) return out;
		const main = source.workbookPart();
		for (const path of source.parts.keys()) {
			const type = source.contentType(path);
			if (path !== main && (!type || !/(?:worksheet|styles|sharedStrings)\+xml$/u.test(type)))
				continue;
			const root = parseXml(source.text(path)!).documentElement;
			// Own part kinds only, so a root named `constructor` is an unknown part.
			const kind = root.localName ?? '';
			const owned = Object.hasOwn(allowed, kind) ? allowed[kind] : undefined;
			if (!owned) continue;
			const fragments = elements(root)
				.filter((element) => !owned.has(element.localName ?? ''))
				.map(outerXml);
			fragments.push(
				...Array.from(root.attributes)
					.filter((attribute) => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
					.filter(
						(attribute) =>
							root.localName !== 'sst' || !['count', 'uniqueCount'].includes(attribute.name),
					)
					.map(
						(attribute) => `${attribute.namespaceURI ?? ''}|${attribute.name}=${attribute.value}`,
					)
					.sort(),
			);
			if (fragments.length) out[path] = fragments;
		}
		return out;
	});
	for (const key of new Set(fingerprints.flatMap(Object.keys)))
		if (
			!snapshotEqual(fingerprints[0]?.[key], fingerprints[1]?.[key]) ||
			!snapshotEqual(fingerprints[0]?.[key], fingerprints[2]?.[key])
		)
			issues.push(`Unmapped source XML changed in ${key}.`);
	return issues;
}
