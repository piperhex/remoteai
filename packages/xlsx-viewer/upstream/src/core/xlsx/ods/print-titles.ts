import { MAX_COL, MAX_ROW } from '../address';
import {
	formatPrintTitleSpan,
	parsePrintTitlesFormula,
	printTitlesFormula,
	type PrintTitles,
} from '../layout/print-titles';
import { sheetRef } from './formula-write';
import { esc } from './odf';
import { readTableRange } from './ranges';

export const ODS_PRINT_TITLES_NAME = 'Print_Titles';

/** Excel writes a full-width or full-height named range for single-axis print titles. */
export function readOdsPrintTitles(
	sheet: string,
	rangeAddress: string | undefined,
	formula: string,
): string | undefined {
	let titles: PrintTitles;
	if (rangeAddress === undefined) {
		titles = parsePrintTitlesFormula(formula, sheet);
	} else {
		const target = readTableRange(rangeAddress);
		if (target?.sheet.toLowerCase() !== sheet.toLowerCase()) return undefined;
		const { start, end } = target.range;
		const allRows = start.row === 0 && end.row === MAX_ROW;
		const allCols = start.col === 0 && end.col === MAX_COL;
		if (allRows === allCols) return undefined;
		titles = allRows
			? { columns: { start: start.col, end: end.col } }
			: { rows: { start: start.row, end: end.row } };
	}
	return titles.unsupported ? undefined : printTitlesFormula(sheet, titles) || undefined;
}

export function writeOdsPrintTitles(sheet: string, formula: string): string | undefined {
	const { rows, columns, unsupported } = parsePrintTitlesFormula(formula, sheet);
	if (unsupported || (!rows && !columns)) return undefined;
	const prefix = sheetRef(sheet);
	const base = esc(prefix + '$A$1');
	const attrs = 'table:name="Print_Titles" table:base-cell-address="' + base + '"';
	if (rows && columns) {
		const ref = (span: typeof rows, axis: 'row' | 'col') =>
			'[' + prefix + formatPrintTitleSpan(span, axis).replace(':', ':.') + ']';
		const expression = ref(columns, 'col') + '~' + ref(rows, 'row');
		return '<table:named-expression ' + attrs + ' table:expression="of:=' + esc(expression) + '"/>';
	}
	// A whole-sheet rectangle cannot tell native readers which axis was requested.
	const span = rows ?? columns;
	if (!span || (span.start === 0 && span.end === (rows ? MAX_ROW : MAX_COL))) return undefined;
	const [a, b] = formatPrintTitleSpan(span, rows ? 'row' : 'col').split(':');
	if (!a || !b) return undefined;
	const address = rows
		? prefix + '$A' + a + ':' + prefix + '$XFD' + b
		: prefix + a + '$1:' + prefix + b + '$' + (MAX_ROW + 1);
	return '<table:named-range ' + attrs + ' table:cell-range-address="' + esc(address) + '"/>';
}
