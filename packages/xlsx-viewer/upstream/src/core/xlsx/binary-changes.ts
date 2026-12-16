import { deepEqual } from '../opc/model-equality';
import { rangeContains } from './address';
import type { Cell, CellValue, Workbook, Worksheet } from './model';

function refuse(): never {
	throw new Error(
		'These changes cannot be saved in the original binary format. Keep the original file and save a converted copy.',
	);
}

function metadata({
	sheets: _sheets,
	warnings: _warnings,
	activeSheet: _tab,
	valuesStale: _stale,
	fullCalcOnLoad: _recalc,
	...properties
}: Workbook) {
	return properties;
}

function properties(
	{ value: _value, styleId, richText, phonetic, ...rest }: Cell,
	binary: boolean,
	text: boolean,
) {
	if (!binary) return { ...rest, styleId, richText, phonetic };
	return text ? rest : { ...rest, richText, phonetic };
}

function plain(cell: Cell): boolean {
	return !cell.styleId && Object.keys(cell).every((key) => key === 'value' || key === 'styleId');
}

function withoutFormula({ formula: _formula, legacyFormula: _legacy, ...rest }: Cell): Cell {
	return rest;
}

export interface BinaryChange {
	tab: number;
	row: number;
	col: number;
	value: CellValue;
	/** Only for a formula edit. A cleared formula must match a decoded source record. */
	formula?: string;
	replacesFormula?: true;
	added?: true;
	/** Model style to resolve against the original record's XF. */
	styleId?: number;
	styleOnly?: true;
	/** Retain the original string's formatting on an ordinary text edit. */
	formatted?: Pick<Cell, 'richText' | 'phonetic'>;
}

/** Multiple binary styles can collapse to one display style. Never choose
 * between different source records on the basis of appearance alone. */
export function binaryStyleMap(xfs: readonly number[]): ReadonlyMap<number, number> {
	const indexes = new Map<number, number>();
	for (const [xf, id] of xfs.entries()) indexes.set(id, indexes.has(id) ? -1 : xf);
	return indexes;
}

/** Keep unchanged formula records and their caches. The BIFF12 writer also
 * checks the source record and surrounding formula groups before replacing one. */
function planSheet(
	tab: number,
	before: Worksheet,
	after: Worksheet,
	edits: BinaryChange[],
	mode: 'existing' | 'xls' | 'xlsb',
): void {
	const { rows: previous, ...oldMeta } = before;
	const { rows, ...newMeta } = after;
	if (!deepEqual(oldMeta, newMeta) || (mode !== 'xlsb' && previous.size !== rows.size)) refuse();
	for (const [row, original] of previous) {
		const cells = rows.get(row);
		if ((!cells && mode !== 'xlsb') || (mode === 'existing' && original.size !== cells?.size))
			refuse();
		for (const [col, old] of original) {
			const cell: Cell | undefined =
				cells?.get(col) ??
				(mode === 'xlsb' && old.formula !== undefined && plain(withoutFormula(old))
					? { value: null }
					: undefined);
			if (!cell) {
				// Clearing the last value can prune both the cell and its row from the grid.
				// BIFF12 keeps the row and an explicit blank in the same position.
				if (mode !== 'xlsb' || !plain(old)) refuse();
				edits.push({ tab, row, col, value: null });
				continue;
			}
			const formulaChange = mode === 'xlsb' && old.formula !== cell.formula;
			if (
				formulaChange &&
				(old.arrayRange ||
					old.dynamicArray ||
					cell.arrayRange ||
					cell.dynamicArray ||
					old.richText ||
					old.phonetic ||
					cell.richText ||
					cell.phonetic ||
					(old.legacyFormula && old.formula === undefined) ||
					before.tables.some(({ range }) => rangeContains(range, { row, col })))
			)
				refuse();
			const text =
				mode === 'xlsb' &&
				old.formula === undefined &&
				typeof old.value === 'string' &&
				typeof cell.value === 'string' &&
				old.value !== cell.value &&
				!!(old.richText || old.phonetic);
			if (
				!deepEqual(
					properties(formulaChange ? withoutFormula(old) : old, mode === 'xlsb', text),
					properties(formulaChange ? withoutFormula(cell) : cell, mode === 'xlsb', text),
				)
			)
				refuse();
			const styleId =
				mode === 'xlsb' && old.styleId !== cell.styleId ? (cell.styleId ?? 0) : undefined;
			if (formulaChange) {
				const edit: BinaryChange = { tab, row, col, value: cell.value };
				if (styleId !== undefined) edit.styleId = styleId;
				if (old.formula !== undefined) edit.replacesFormula = true;
				if (cell.formula !== undefined) edit.formula = cell.formula;
				edits.push(edit);
				continue;
			}
			if (old.formula !== undefined || deepEqual(cell.value, old.value)) {
				if (styleId !== undefined)
					edits.push({ tab, row, col, value: cell.value, styleId, styleOnly: true });
				continue;
			}
			if (old.arrayRange || old.legacyFormula || old.dynamicArray) refuse();
			const edit: BinaryChange = { tab, row, col, value: cell.value };
			if (styleId !== undefined) edit.styleId = styleId;
			if (text)
				edit.formatted = {
					...(cell.richText && { richText: cell.richText }),
					...(cell.phonetic && { phonetic: cell.phonetic }),
				};
			edits.push(edit);
		}
	}
	if (mode === 'existing') return;
	for (const [row, cells] of rows) {
		const original = previous.get(row);
		for (const [col, cell] of cells) {
			if (original?.has(col)) continue;
			if (mode === 'xlsb' && cell.formula !== undefined) {
				if (
					!plain({ ...withoutFormula(cell), styleId: 0 }) ||
					before.tables.some(({ range }) => rangeContains(range, { row, col })) ||
					(cell.styleId === undefined &&
						(before.rowInfo.get(row)?.styleId ||
							before.columns.some((c) => c.styleId && col >= c.min && col <= c.max)))
				)
					refuse();
				const edit: BinaryChange = {
					tab,
					row,
					col,
					value: cell.value,
					formula: cell.formula,
					added: true,
				};
				if (cell.styleId !== undefined) edit.styleId = cell.styleId;
				edits.push(edit);
				continue;
			}
			if (mode === 'xlsb' && cell.styleId !== undefined) {
				if (!plain({ ...cell, styleId: 0 })) refuse();
				edits.push({ tab, row, col, value: cell.value, added: true, styleId: cell.styleId });
				continue;
			}
			// A new unformatted record must not mask a row/column style override.
			if (
				cell.value === null ||
				!plain(cell) ||
				before.rowInfo.get(row)?.styleId ||
				before.columns.some((c) => c.styleId && col >= c.min && col <= c.max)
			)
				refuse();
			edits.push({ tab, row, col, value: cell.value, added: true });
		}
	}
}

export function binaryChanges(base: Workbook, book: Workbook, createCells = false): BinaryChange[] {
	const current = metadata(book);
	// An edit can append styles. Changing the meaning of an existing style
	// would also affect unedited binary cells, including those we cannot read.
	if (base.format === 'xlsb') current.styles = current.styles.slice(0, base.styles.length);
	if (!deepEqual(metadata(base), current) || base.sheets.length !== book.sheets.length) refuse();
	const edits: BinaryChange[] = [];
	const mode = base.format === 'xlsb' ? 'xlsb' : createCells ? 'xls' : 'existing';
	for (const [index, sheet] of base.sheets.entries())
		planSheet(index, sheet, book.sheets[index]!, edits, mode);
	return edits;
}
