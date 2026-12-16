import {
	currentRegion,
	displayText,
	effectiveStyleId,
	findRangeCell,
	formulaToR1C1,
	isSpilledCell,
	mergeWouldDiscard,
	navigate,
	normalizeRange,
	rangeContains,
	rangesIntersect,
	styleAt,
	usedRange,
	type CellRange,
	type Worksheet,
} from 'ooxml-core/xlsx';
import { calcVbaHost, excelVbaHost, VbaHostError } from 'ooxml-core/vba/run';
import type { EditorCore } from './editor-core';
import { canEditNow, commitPending } from './host-workflows';

const NAVIGATION_PROBES = 100_000;

export function workbookVbaHost(core: EditorCore, signal?: AbortSignal, basic = false) {
	const source = core.workbook;
	const readOnly = () =>
		!!signal?.aborted ||
		core.workbook !== source ||
		!core.vba.enabled ||
		!canEditNow(core) ||
		!!core.collab.wanted;
	const sheetSession = (sheet: Worksheet) => {
		const session = core.session;
		const index = source?.sheets.indexOf(sheet) ?? -1;
		if (
			!source ||
			!session ||
			index < 0 ||
			readOnly() ||
			!commitPending(core) ||
			core.session !== session ||
			source.sheets[index] !== sheet ||
			readOnly()
		)
			throw new VbaHostError(1004);
		return { session, index, book: source };
	};
	const writable = (
		sheet: Worksheet,
		range: CellRange,
		action: 'write' | 'clear' | 'merge' | 'format',
	) => {
		const { session, index, book } = sheetSession(sheet);
		// Committing a pending cell can change protection or invoke a host callback. Check
		// the whole target after that commit and before changing even the first cell.
		if (action === 'format') {
			if (sheet.protection?.sheet && !sheet.protection.allow?.includes('formatCells'))
				throw new VbaHostError(1004);
			return { session, index };
		}
		if (action === 'merge' && sheet.protection?.sheet) throw new VbaHostError(1004);
		for (const merge of sheet.merges) {
			if (!rangesIntersect(merge, range)) continue;
			if (action === 'write') {
				if (
					range.start.row !== merge.start.row ||
					range.start.col !== merge.start.col ||
					range.end.row !== merge.start.row ||
					range.end.col !== merge.start.col
				)
					throw new VbaHostError(1004);
			} else if (!rangeContains(range, merge.start) || !rangeContains(range, merge.end))
				throw new VbaHostError(1004);
		}
		for (const array of session.arrayFormulas?.(index, range) ?? [])
			if (
				action === 'merge' ||
				!rangeContains(range, array.start) ||
				!rangeContains(range, array.end)
			)
				throw new VbaHostError(1004);
		for (let row = range.start.row; row <= range.end.row; row++) {
			for (let col = range.start.col; col <= range.end.col; col++) {
				if (sheet.protection?.sheet) {
					const style = styleAt(book, effectiveStyleId(sheet, row, col));
					if (style.protection?.locked !== false) throw new VbaHostError(1004);
				}
				const cell = sheet.rows.get(row)?.get(col);
				if (
					isSpilledCell(cell) ||
					(cell?.arrayRange &&
						!cell.dynamicArray &&
						(!rangeContains(range, cell.arrayRange.start) ||
							!rangeContains(range, cell.arrayRange.end)))
				)
					throw new VbaHostError(1004);
			}
		}
		return { session, index };
	};
	const current = (sheet?: Worksheet) => {
		if (
			!source ||
			signal?.aborted ||
			core.workbook !== source ||
			!core.vba.enabled ||
			(sheet && !source.sheets.includes(sheet))
		)
			throw new VbaHostError(1004);
		return source;
	};
	const worksheets = () => current().sheets.filter((sheet) => !sheet.carriedSheet);
	const isAddin = () => {
		const book = current();
		return book.format === 'xlam' || (book.format === 'xls' && !!book.legacyAddin);
	};
	const visibleIndex = (sheet: Worksheet) => {
		const { index } = sheetSession(sheet);
		if (isAddin() || sheet.state !== 'visible') throw new VbaHostError(1004);
		return index;
	};
	const host = basic ? calcVbaHost : excelVbaHost;
	return host({
		name: () => {
			current();
			return core.fileName;
		},
		codeName: () => current().codeName ?? 'ThisWorkbook',
		names: () => current().definedNames,
		isAddin,
		activeTab: () => core.activeSheet,
		carriedTabs: () =>
			current()
				.sheets.filter((sheet) => sheet.carriedSheet)
				.map((sheet) => ({
					identity: sheet,
					get name() {
						current(sheet);
						return sheet.name;
					},
					get index() {
						return current(sheet).sheets.indexOf(sheet) + 1;
					},
					get state() {
						current(sheet);
						return sheet.state;
					},
					get kind() {
						current(sheet);
						return sheet.carriedKind;
					},
					get codeName() {
						current(sheet);
						return sheet.codeName;
					},
				})),
		selection: (active) => {
			if (isAddin()) return undefined;
			const selection = core.selection.get();
			if (selection.sheet !== core.activeSheet) return undefined;
			if (active) return { start: selection.active, end: selection.active };
			if (selection.ranges.length > 256) throw new VbaHostError(1004);
			return selection.ranges.map((area) => normalizeRange(area));
		},
		activeSheet: () => {
			const active = current().sheets[core.activeSheet];
			return active ? worksheets().indexOf(active) : -1;
		},
		readOnly,
		sheets: () =>
			worksheets().map((sheet) => ({
				identity: sheet,
				...(sheet.codeName ? { codeName: sheet.codeName } : {}),
				get name() {
					current(sheet);
					return sheet.name;
				},
				get index() {
					return current(sheet).sheets.indexOf(sheet) + 1;
				},
				get state() {
					current(sheet);
					return sheet.state;
				},
				get protected() {
					current(sheet);
					return !!sheet.protection?.sheet;
				},
				rename: (name) => {
					const { session, index } = sheetSession(sheet);
					try {
						session.renameSheet(index, name);
					} catch {
						throw new VbaHostError(1004);
					}
				},
				setVisible: (state) => {
					const { session, index } = sheetSession(sheet);
					try {
						session.setSheetState(index, state);
					} catch {
						throw new VbaHostError(1004);
					}
					if (current(sheet).sheets[core.activeSheet] === sheet && sheet.state !== 'visible')
						core.setActiveSheet(current().activeSheet);
				},
				activate: () => core.setActiveSheet(visibleIndex(sheet)),
				batch: (apply) => {
					const { session } = sheetSession(sheet);
					try {
						session.batch('VBA', apply);
					} catch (error) {
						if (error instanceof VbaHostError) throw error;
						throw new VbaHostError(1004);
					}
				},
				select: (range, activate, areas = [range]) => {
					const index = visibleIndex(sheet);
					if (index !== core.activeSheet) throw new VbaHostError(1004);
					const active = { ...range.start };
					const selection = core.selection.get();
					const keep =
						activate &&
						selection.sheet === index &&
						selection.ranges.some((area) => rangeContains(normalizeRange(area), active));
					if (sheet.protection?.sheet) {
						const allow = sheet.protection.allow;
						const locked = allow?.includes('selectLockedCells');
						const unlocked = allow?.includes('selectUnlockedCells');
						if (!locked || !unlocked) {
							if (!locked && !unlocked) throw new VbaHostError(1004);
							let probes = NAVIGATION_PROBES;
							const book = current(sheet);
							for (const { start, end } of keep ? [{ start: active, end: active }] : areas) {
								probes -= (end.row - start.row + 1) * (end.col - start.col + 1);
								if (probes < 0) throw new VbaHostError(1004);
								for (let row = start.row; row <= end.row; row++) {
									for (let col = start.col; col <= end.col; col++) {
										const style = styleAt(book, effectiveStyleId(sheet, row, col));
										if (!(style.protection?.locked === false ? unlocked : locked))
											throw new VbaHostError(1004);
									}
								}
							}
						}
					}
					core.selection.set(
						keep
							? { ...selection, active }
							: { sheet: index, active, anchor: { ...active }, ranges: [...areas] },
					);
					if (current(sheet).sheets[core.activeSheet] === sheet) core.ctx.grid()?.scrollTo(active);
				},
				usedRange: () => {
					current(sheet);
					return usedRange(sheet);
				},
				visibility: () => {
					current(sheet);
					return {
						rowInfo: sheet.rowInfo,
						columns: sheet.columns,
						hiddenByDefault: sheet.format?.zeroHeight === true,
					};
				},
				find: (range, query, after, previous) => {
					try {
						return findRangeCell(current(sheet), sheet, range, query, after, previous);
					} catch {
						throw new VbaHostError(1004);
					}
				},
				currentRegion: (cell) => {
					current(sheet);
					try {
						return currentRegion(sheet, cell, NAVIGATION_PROBES);
					} catch {
						throw new VbaHostError(1004);
					}
				},
				end: (cell, key) => {
					current(sheet);
					try {
						return navigate(sheet, cell, key, undefined, NAVIGATION_PROBES);
					} catch {
						throw new VbaHostError(1004);
					}
				},
				formula: (row, col) => {
					current(sheet);
					return sheet.rows.get(row)?.get(col)?.formula;
				},
				formulaR1C1: (row, col) => {
					current(sheet);
					const formula = sheet.rows.get(row)?.get(col)?.formula;
					return formula === undefined ? undefined : formulaToR1C1(formula, { row, col });
				},
				cellStyle: (row, col) => {
					const book = current(sheet);
					return {
						style: styleAt(book, effectiveStyleId(sheet, row, col)),
						defaultFont: styleAt(book, 0).font,
						theme: book.theme,
					};
				},
				applyStyle: (range, patch) => {
					const { session, index } = writable(sheet, range, 'format');
					session.applyStyle(index, [range], patch);
				},
				clearFormats: (range) => {
					const { session, index } = writable(sheet, range, 'format');
					// Clearing formats also removes merges. A partial clear must
					// never unmerge cells outside the target.
					for (const merge of sheet.merges)
						if (
							rangesIntersect(merge, range) &&
							(!rangeContains(range, merge.start) || !rangeContains(range, merge.end))
						)
							throw new VbaHostError(1004);
					session.clearRange(index, range, 'formats');
				},
				numberFormat: (row, col) =>
					styleAt(current(sheet), effectiveStyleId(sheet, row, col)).numFmt ?? 'General',
				protection: (row, col, key) =>
					styleAt(current(sheet), effectiveStyleId(sheet, row, col)).protection?.[key] ??
					key === 'locked',
				groups: (range, kind) => {
					const index = current(sheet).sheets.indexOf(sheet);
					if (kind === 'merge')
						return sheet.merges.filter((merge) => rangesIntersect(merge, range));
					const arrays = core.session?.arrayFormulas?.(index, range);
					if (!arrays) throw new VbaHostError(438);
					return arrays;
				},
				setNumberFormat: (range, numFmt) => {
					const { session, index } = writable(sheet, range, 'format');
					session.applyStyle(index, [range], { numFmt });
				},
				merge: (range, mode) => {
					const { session, index } = writable(sheet, range, 'merge');
					if (mode === 'unmerge') return session.unmerge(index, range);
					if (mergeWouldDiscard(sheet, range, mode)) throw new VbaHostError(1004);
					session.merge(index, range, mode);
				},
				text: (row, col) => displayText(current(sheet), sheet.rows.get(row)?.get(col)),
				read: (row, col) => {
					current(sheet);
					return sheet.rows.get(row)?.get(col)?.value ?? null;
				},
				clearContents: (range) => {
					const { session, index } = writable(sheet, range, 'clear');
					session.clearRange(index, range, 'contents');
				},
				write: (range, values) => {
					const { session, index } = writable(sheet, range, 'write');
					session.setRangeValues(index, range.start, values);
				},
				writeFormulas: (range, values, options) => {
					const { session, index } = writable(sheet, range, 'write');
					if (!session.setRangeFormulas) throw new VbaHostError(438);
					try {
						session.setRangeFormulas(index, range.start, values, options);
					} catch {
						throw new VbaHostError(1004);
					}
				},
			})),
	});
}
