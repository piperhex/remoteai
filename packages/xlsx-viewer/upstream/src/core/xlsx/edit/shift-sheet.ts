import type { CellRange } from '../address';
import { putCell } from '../cells';
import { hasFilterCriteria } from '../filter-menu';
import { clearFilteredRows } from '../filter-rows';
import type { ConditionalFormat, DrawingAnchor, Table, Worksheet } from '../model';
import { insertedHeaders } from './table-header-names';
import { normalizeColumns } from './columns';
import { assertInsertFits } from './insert-guard';
import { requireArrayShift } from './array-areas';
import { shiftDataTables } from './shift-data-tables';
import { shiftScenarios } from './shift-scenarios';
import { shiftPreservedXml } from './shift-preserved';
import {
	type AxisShift,
	shiftIndex,
	shiftIndexClamped,
	shiftRange,
	shiftRangeInBand,
	shiftSpan,
	splitRangeInBand,
} from './range-math';
import { shiftSortStates } from './shift-sort-states';
import { moveViewFilter } from './shift-named-views';
import { deletesFilterHeaderUp, insertsRightWithinFilterColumns, tornByBand } from './band-guards';
import {
	type PristineRules,
	needsPerRange,
	numberSplitPriorities,
	splitFormatInBand,
	splitValidationInBand,
} from './band-rule-anchors';

/** Limits a shift to the cells between `lo` and `hi` on the other axis (insert/delete cells). */
export interface Band {
	lo: number;
	hi: number;
}

/**
 * Moves everything positioned on a sheet for a row or column insert/delete: cells, merges,
 * conditional-format and validation ranges, hyperlinks, comments, tables, drawing anchors, row and
 * column formats, the auto-filter, the freeze pane, the print area, the ignored errors, and the page
 * breaks, sparklines, x14 extensions, edit ranges, cell watches and smart tags kept as XML. Formulas
 * are rewritten separately (they live on every sheet). Returns true when an upward deletion
 * removes the worksheet filter header so the caller can remove its workbook-scoped name.
 */
export function shiftSheetContent(
	sheet: Worksheet,
	shift: AxisShift,
	band?: Band,
	pristine?: PristineRules,
	deferredTableViews?: ReadonlySet<number>,
): boolean {
	const removedFilter =
		!!sheet.autoFilter && deletesFilterHeaderUp(shift, sheet.autoFilter.range, band);
	assertInsertFits(sheet, shift, band);
	(sheet.sourceShifts ??= []).push({ ...shift, ...(band ? { band: { ...band } } : {}) });
	const moveRange = (range: CellRange): CellRange | undefined =>
		band ? shiftRangeInBand(range, shift, band.lo, band.hi) : shiftRange(range, shift);
	const moveRanges = (range: CellRange): CellRange[] =>
		band ? splitRangeInBand(range, shift, band.lo, band.hi) : toList(shiftRange(range, shift));
	const moveReferences = (range: CellRange): CellRange[] =>
		band ? splitRangeInBand(range, shift, band.lo, band.hi, 'reference') : moveRanges(range);
	// A band shift moves a sort state the band covers whole (its header row included, which the
	// state does not name: the row above its first row is taken for it).
	if (band) {
		const other = shift.axis === 'row' ? 'col' : 'row';
		shiftSortStates(
			sheet,
			(range) => shiftRange(range, shift),
			(range) => {
				const first = range.start[other] - (other === 'row' && range.start.row > 0 ? 1 : 0);
				return first >= band.lo && range.end[other] <= band.hi;
			},
		);
	} else shiftSortStates(sheet, moveRange);
	shiftCells(sheet, shift, band, moveRange);
	// Excel unmerges (after asking) a merged range crossing the band's edge.
	const torn = band ? tornByBand(shift, band) : () => false;
	sheet.merges = sheet.merges
		.filter((m) => !torn(m))
		.map(moveRange)
		.filter((m): m is CellRange => !!m && (m.start.row !== m.end.row || m.start.col !== m.end.col));
	// A rule with several ranges, or one cut by the band's edge, is rebased per range: it splits
	// into rules when its ranges no longer share a formula (`band-rule-anchors`).
	const bumps: { above: number; by: number }[] = [];
	const splitCopies = new Set<ConditionalFormat>();
	sheet.conditionalFormats = sheet.conditionalFormats
		.flatMap((cf) => {
			if (!band || !needsPerRange(cf.ranges, shift, band))
				return [{ ...cf, ranges: cf.ranges.flatMap(moveRanges) }];
			const copies = splitFormatInBand(pristine?.formats.get(cf) ?? cf, sheet.name, shift, band);
			const bump = numberSplitPriorities(copies);
			if (bump) {
				bumps.push(bump);
				for (const copy of copies) splitCopies.add(copy);
			}
			return copies;
		})
		.filter((cf) => cf.ranges.length > 0);
	for (const cf of sheet.conditionalFormats)
		if (!splitCopies.has(cf))
			for (const rule of cf.rules)
				for (const { above, by } of bumps) if (rule.priority > above) rule.priority += by;
	sheet.dataValidations = sheet.dataValidations
		.flatMap((dv) =>
			band && needsPerRange(dv.ranges, shift, band)
				? splitValidationInBand(pristine?.validations.get(dv) ?? dv, sheet.name, shift, band)
				: [{ ...dv, ranges: dv.ranges.flatMap(moveRanges) }],
		)
		.filter((dv) => dv.ranges.length > 0);
	// The Error Checking rules switched off for ranges move with their cells.
	if (sheet.ignoredErrors) {
		const moved = sheet.ignoredErrors
			.map((rule) => ({
				...rule,
				ranges: rule.ranges.flatMap(moveReferences),
			}))
			.filter((rule) => rule.ranges.length > 0);
		if (moved.length) sheet.ignoredErrors = moved;
		else delete sheet.ignoredErrors;
	}
	// A hyperlink has a single ref. Each surviving rectangle keeps the same
	// destination, tooltip and display text, including internal links.
	sheet.hyperlinks = sheet.hyperlinks.flatMap((link) =>
		moveReferences(link.range).map((range) => ({ ...link, range })),
	);
	sheet.comments = sheet.comments.flatMap((c) => {
		const range = moveRange({ start: c.address, end: c.address });
		return range ? [{ ...c, address: range.start }] : [];
	});
	sheet.tables = sheet.tables.flatMap((t) =>
		shiftTable(sheet, t, shift, moveRange, !!band, deferredTableViews?.has(t.id)),
	);
	shiftDataTables(sheet, moveRange);
	shiftScenarios(sheet, moveRange);
	for (const report of sheet.carriedPivots ?? [])
		report.location = moveRange(report.location) ?? report.location;
	for (const report of sheet.odsReports ?? [])
		if (!report.editable) report.location = moveRange(report.location) ?? report.location;
	for (const pivot of sheet.pivotTables ?? []) {
		const location = moveRange(pivot.location);
		if (location) {
			pivot.location = location;
			pivot.dirty = true;
		}
	}
	for (const drawing of sheet.drawings) {
		const before = drawing.kind === 'formControl' ? JSON.stringify(drawing.anchor) : undefined;
		shiftAnchor(drawing.anchor, shift, band);
		if (drawing.kind === 'formControl') {
			if (drawing.legacyAnchor) shiftAnchor(drawing.legacyAnchor, shift, band);
			if (before !== JSON.stringify(drawing.anchor)) drawing.moved = true;
		}
	}
	if (!band) shiftAxisFormats(sheet, shift);
	if (sheet.autoFilter) {
		const old = sheet.autoFilter.range;
		// Excel removes the filter, rather than promoting a data row to header, when
		// Delete Rows or Shift Up removes every header cell.
		// Delete Cells → Shift left removes the filter only when every header cell is
		// deleted. An arrows-only filter can move left as one block with its cells.
		const deletesLeft = band && shift.axis === 'col' && shift.count < 0;
		const removesHeaderLeft =
			deletesLeft &&
			band.lo <= old.start.row &&
			band.hi >= old.start.row &&
			shift.at <= old.start.col &&
			shift.at - shift.count > old.end.col;
		// Shift right inside an arrows-only filter leaves its range and arrow columns in place.
		const keepsFilter =
			(band && insertsRightWithinFilterColumns(shift, old)) ||
			(deletesLeft &&
				(shift.at - shift.count > old.start.col ||
					sheet.autoFilter.columns?.some(hasFilterCriteria)));
		const range =
			removedFilter || removesHeaderLeft ? undefined : keepsFilter ? old : moveRange(old);
		moveViewFilter(sheet, undefined, old, range, shift);
		if (!range) {
			delete sheet.autoFilter;
			if (removedFilter) {
				// Whole rows already moved their visibility; a cell band leaves row metadata in
				// place. Only release the old filter's rows, not an unrelated filtered region.
				const start = old.start.row + 1;
				const end = old.end.row;
				const rows = start > end ? undefined : band ? { start, end } : shiftSpan(start, end, shift);
				if (rows) clearFilteredRows(sheet, (row) => row >= rows.start && row <= rows.end);
			} else clearFilteredRows(sheet);
		} else if (!keepsFilter) {
			const filter = { ...sheet.autoFilter, range };
			if (shift.axis === 'col' && filter.columns)
				filter.columns = filter.columns.flatMap((fc) => {
					const abs = shiftIndex(old.start.col + fc.offset, shift);
					return abs === undefined ? [] : [{ ...fc, offset: abs - range.start.col }];
				});
			sheet.autoFilter = filter;
		}
	}
	if (!band) shiftFreeze(sheet, shift);
	const printArea = sheet.pageSetup?.printArea;
	if (sheet.pageSetup && printArea) {
		const moved = moveRange(printArea);
		if (moved) sheet.pageSetup.printArea = moved;
		else delete sheet.pageSetup.printArea;
	}
	shiftPreservedXml(sheet, shift, moveRange, band ?? false, moveRanges, moveReferences);
	return removedFilter;
}

const toList = (range: CellRange | undefined): CellRange[] => (range ? [range] : []);

function shiftCells(
	sheet: Worksheet,
	shift: AxisShift,
	band: Band | undefined,
	moveRange: (range: CellRange) => CellRange | undefined,
): void {
	const old = sheet.rows;
	sheet.rows = new Map();
	for (const [row, cells] of old)
		for (const [col, cell] of cells) {
			if (cell.arrayRange && !cell.dynamicArray) requireArrayShift(cell.arrayRange, shift, band);
			const along = shift.axis === 'row' ? row : col;
			const across = shift.axis === 'row' ? col : row;
			const inBand = !band || (across >= band.lo && across <= band.hi);
			const moved = inBand ? shiftIndex(along, shift) : along;
			if (moved === undefined) continue;
			if (cell.arrayRange) {
				const range = moveRange(cell.arrayRange);
				if (range) cell.arrayRange = range;
				else delete cell.arrayRange;
			}
			if (shift.axis === 'row') putCell(sheet, moved, col, cell);
			else putCell(sheet, row, moved, cell);
		}
}

function shiftTable(
	sheet: Worksheet,
	table: Table,
	shift: AxisShift,
	moveRange: (range: CellRange) => CellRange | undefined,
	banded: boolean,
	deferView = false,
): Table[] {
	const old = table.range;
	const range = moveRange(old);
	// A table is a finite rectangle even if its last column is XFD. Keeping
	// the grid edge after deletion would recreate columns with no definition.
	if (range && range !== old && shift.count < 0) {
		const { axis } = shift;
		const span = shiftSpan(old.start[axis], old.end[axis], shift, false);
		if (span) range.end[axis] = span.end;
	}
	// A whole-body deletion restores the final range before moving named
	// views, so a temporary header-only span cannot erase their sort levels.
	if (!deferView) moveViewFilter(sheet, table.id, old, range, shift);
	if (!range) return [];
	const next: Table = { ...table, range, columns: [...table.columns] };
	// Deleting the totals row's own row (or its cells across the table) turns the totals row off.
	// Keeping it made the last data row the totals row, and the next save wrote the totals
	// formulas over that row's values. A custom total lived in the deleted cells, so it goes too.
	const totalsCells = { start: { row: old.end.row, col: old.start.col }, end: old.end };
	if (table.totalsRow && shift.axis === 'row' && shift.count < 0 && !moveRange(totalsCells)) {
		next.totalsRow = false;
		next.columns = next.columns.map((column) => {
			if (column.totalsRowFunction !== 'custom') return column;
			const { totalsRowFunction: _custom, totalsRowFormula: _formula, ...rest } = column;
			return rest;
		});
	}
	const widened = range.end.col - range.start.col !== old.end.col - old.start.col;
	if (shift.axis === 'col' && widened) {
		if (shift.count > 0) {
			const offset = shift.at - old.start.col;
			const names = insertedHeaders(
				next.columns.map((c) => c.name),
				offset,
				shift.count,
				banded && !!next.headerRow,
			);
			next.columns.splice(offset, 0, ...names.map((name) => ({ name })));
			if (next.headerRow)
				names.forEach((value, i) => putCell(sheet, range.start.row, shift.at + i, { value }));
		} else {
			next.columns = next.columns.filter(
				(_c, i) => shiftIndex(old.start.col + i, shift) !== undefined,
			);
		}
	}
	return [next];
}

function shiftAnchor(anchor: DrawingAnchor, shift: AxisShift, band: Band | undefined): void {
	const key = shift.axis === 'row' ? 'row' : 'col';
	const other = shift.axis === 'row' ? 'col' : 'row';
	if (band && (anchor.from[other] < band.lo || anchor.from[other] > band.hi)) return;
	const from = anchor.from[key];
	const movedFrom = shiftIndexClamped(from, shift);
	if (shiftIndex(from, shift) === undefined)
		anchor.from[key === 'row' ? 'rowOffset' : 'colOffset'] = 0;
	anchor.from[key] = movedFrom;
	if (anchor.to) {
		const to = anchor.to[key];
		const moved = shiftIndex(to, shift);
		if (moved === undefined) {
			anchor.to[key] = Math.max(movedFrom, shiftIndexClamped(to, shift));
			anchor.to[key === 'row' ? 'rowOffset' : 'colOffset'] = 0;
		} else anchor.to[key] = moved;
	}
}

function shiftAxisFormats(sheet: Worksheet, shift: AxisShift): void {
	if (shift.axis === 'row') {
		const old = sheet.rowInfo;
		sheet.rowInfo = new Map();
		for (const [row, info] of old) {
			const moved = shiftIndex(row, shift);
			if (moved !== undefined) sheet.rowInfo.set(moved, info);
		}
		return;
	}
	sheet.columns = normalizeColumns(
		sheet.columns.flatMap((info) => {
			const span = shiftSpan(info.min, info.max, shift);
			return span ? [{ ...info, min: span.start, max: span.end }] : [];
		}),
	);
}

function shiftFreeze(sheet: Worksheet, shift: AxisShift): void {
	const freeze = sheet.view.freeze;
	if (!freeze) return;
	const key = shift.axis === 'row' ? 'rows' : 'cols';
	const frozen = freeze[key];
	if (shift.at >= frozen) return;
	const next =
		shift.count > 0 ? frozen + shift.count : frozen - Math.min(-shift.count, frozen - shift.at);
	sheet.view.freeze = { ...freeze, [key]: next };
}
