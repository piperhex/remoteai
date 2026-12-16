// Pure Name Box logic: parse what was typed into a target (a reference or a defined name), and
// find the defined name that matches the current selection.
import { uniqueDefinedName } from '../../named-range';
import {
	columnLabel,
	normalizeRange,
	parseRange,
	parseR1C1Range,
	quoteSheetName,
	sheetByName,
	validateDefinedName,
	type CellRange,
	type CellAddress,
	type DefinedName,
	type Workbook,
} from '../../index';

export interface NameTarget {
	sheet: number;
	range: CellRange;
}

export type NameBoxResult =
	| ({ kind: 'go' } & NameTarget)
	| { kind: 'define'; name: string }
	| { kind: 'invalid' };

/** Parses `A1`, `B2:C5`, `A:C`, `1:3`, `Sheet2!A1`, `'My sheet'!$A$1:$B$2`. */
export function parseSheetReference(
	workbook: Workbook,
	activeSheet: number,
	text: string,
	r1c1Base?: CellAddress,
): NameTarget | undefined {
	const ref = text.trim().replace(/^=/, '');
	const bang = ref.lastIndexOf('!');
	let sheet = activeSheet;
	if (bang >= 0) {
		const raw = ref.slice(0, bang);
		const name = /^'.*'$/.test(raw) ? raw.slice(1, -1).replace(/''/g, "'") : raw;
		const target = sheetByName(workbook, name);
		if (!target) return undefined;
		sheet = workbook.sheets.indexOf(target);
	}
	const body = ref.slice(bang + 1);
	const range = (r1c1Base && parseR1C1Range(body, r1c1Base)) ?? parseRange(body.replace(/\$/g, ''));
	return range ? { sheet, range: normalizeRange(range) } : undefined;
}

/** The defined name visible from `sheet` (sheet-scoped names win over workbook names). */
export function findDefinedName(
	workbook: Workbook,
	sheet: number,
	name: string,
): DefinedName | undefined {
	return uniqueDefinedName(workbook.definedNames, sheet, name);
}

export function resolveNameBox(
	workbook: Workbook,
	activeSheet: number,
	text: string,
	active?: CellAddress,
): NameBoxResult {
	const input = text.trim();
	if (!input) return { kind: 'invalid' };
	const ref = parseSheetReference(
		workbook,
		activeSheet,
		input,
		workbook.refMode === 'R1C1' ? active : undefined,
	);
	if (ref) return { kind: 'go', ...ref };
	const named = findDefinedName(workbook, activeSheet, input);
	if (named) {
		const target = parseSheetReference(workbook, named.localSheet ?? activeSheet, named.formula);
		return target ? { kind: 'go', ...target } : { kind: 'invalid' };
	}
	const key = input.toLowerCase();
	if (
		workbook.definedNames.some(
			(entry) =>
				entry.name.toLowerCase() === key &&
				(entry.localSheet === undefined || entry.localSheet === activeSheet),
		)
	)
		return { kind: 'invalid' };
	return validateDefinedName(input) === undefined
		? { kind: 'define', name: input }
		: { kind: 'invalid' };
}

/**
 * The names the Name Box lists from `sheet`: visible names that refer to a range, as Excel's
 * list leaves out constants, formulas and the `#N/A` names slicer and timeline caches define.
 */
export function nameBoxNames(workbook: Workbook, sheet: number): DefinedName[] {
	return workbook.definedNames.filter(
		(named) =>
			!named.hidden &&
			(named.localSheet === undefined || named.localSheet === sheet) &&
			parseSheetReference(workbook, named.localSheet ?? sheet, named.formula) !== undefined,
	);
}

const absoluteCell = (row: number, col: number): string => `$${columnLabel(col)}$${row + 1}`;

/** `Sheet1!$A$1:$B$2` (one cell: `Sheet1!$A$1`). */
export function absoluteReference(sheetName: string, range: CellRange): string {
	const { start, end } = normalizeRange(range);
	const a = absoluteCell(start.row, start.col);
	const tail =
		start.row === end.row && start.col === end.col ? '' : `:${absoluteCell(end.row, end.col)}`;
	return `${quoteSheetName(sheetName)}!${a}${tail}`;
}

const sameRange = (a: CellRange, b: CellRange): boolean =>
	a.start.row === b.start.row &&
	a.start.col === b.start.col &&
	a.end.row === b.end.row &&
	a.end.col === b.end.col;

/** A defined name whose reference is exactly this range on this sheet. */
export function nameForRange(
	workbook: Workbook,
	sheet: number,
	range: CellRange,
): string | undefined {
	const want = normalizeRange(range);
	for (const named of workbook.definedNames) {
		if (named.hidden || (named.localSheet !== undefined && named.localSheet !== sheet)) continue;
		const target = parseSheetReference(workbook, named.localSheet ?? sheet, named.formula);
		if (target && target.sheet === sheet && sameRange(target.range, want)) return named.name;
	}
	return undefined;
}
