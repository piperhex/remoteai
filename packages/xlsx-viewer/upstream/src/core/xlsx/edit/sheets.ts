import { forEachChart } from '../drawing-charts';
import { createOfficeGuid } from '../../crypto/uuid';
import { applySheetFilters, restoreDefaultOrder, UNSUPPORTED_VIEW } from '../named-views';
import type { Color, DefinedName, SheetState, Table, Workbook } from '../model';
import {
	createWorksheet,
	nearestVisible,
	nextSheetName,
	sheetByName,
	validateSheetName,
} from '../workbook';
import { type EditContext, sheetAt } from './context';
import { newSheetId } from './sheet-ids';
import { deleteSheetInFormula, renameSheetInFormula, renameTableInFormula } from './deps';
import { rewriteFormulas, rewriteSheetFormulas } from './shift-formulas';
import { reservedPivotNames } from './pivots';
import { resetCommentIdentities } from './comment-identities';
import { pivotChartSource } from '../pivot/chart-binding';
import { applyPivotChartUpdates } from './pivot-chart-updates';
import { chartKitFor } from '../chart-engine';
import { copySlicerObjects } from './sheet-copy-objects';
import { rekeyCopiedPivots } from './pivot-cache-group';
import {
	assignNewCodeName,
	noteWorksheetDeletion,
	recoverableWorksheetModules,
} from '../document-modules';
import { sharingWorkbook } from '../shared-view';
import { sweepingSlicers } from '../slicer/kept';
import { detachSlicerPivot } from '../slicer/book';

function assertUnlocked(workbook: Workbook): void {
	if (workbook.structureLocked) throw new Error('The workbook structure is protected.');
}

/** Remaps sheet-scoped defined names and the active sheet after the sheet order changed. */
function remapSheets(workbook: Workbook, map: (index: number) => number | undefined): void {
	workbook.definedNames = workbook.definedNames.flatMap((name) => {
		if (name.localSheet === undefined) return [name];
		const next = map(name.localSheet);
		return next === undefined ? [] : [{ ...name, localSheet: next }];
	});
}

const visibleCount = (workbook: Workbook): number =>
	workbook.sheets.filter((s) => s.state === 'visible').length;

/** Fallback for an expired undo entry. Reattach the retained document module to
 * a blank tab without changing references or pretending to restore cell data. */
export function recoverWorksheetModules(ctx: EditContext): number {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	const modules = recoverableWorksheetModules(workbook);
	if (!modules.length || sharingWorkbook(workbook))
		throw new Error('The worksheet modules cannot be restored.');
	const start = workbook.sheets.length;
	return ctx.run(
		'Recover worksheet VBA',
		'sheets',
		[{ kind: 'sheetList' }],
		() => {
			for (const { id, name } of modules) {
				const sheet = createWorksheet(nextSheetName(workbook, ctx.defaultSheetBase), id);
				sheet.codeName = name;
				workbook.sheets.push(sheet);
			}
			return start;
		},
		{ sheet: start, structural: true },
	);
}

/** Adds an empty sheet (appended by default), makes it active and returns its index. */
export function addSheet(ctx: EditContext, name?: string, at?: number): number {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	const sheetName = name ?? nextSheetName(workbook, ctx.defaultSheetBase);
	const problem = validateSheetName(workbook, sheetName);
	if (problem) throw new Error(problem);
	const index = Math.max(0, Math.min(at ?? workbook.sheets.length, workbook.sheets.length));
	return ctx.run(
		'Insert sheet',
		'sheets',
		[{ kind: 'sheetList' }],
		() => {
			const sheet = createWorksheet(sheetName, newSheetId(workbook));
			assignNewCodeName(workbook, sheet);
			workbook.sheets.splice(index, 0, sheet);
			remapSheets(workbook, (i) => (i >= index ? i + 1 : i));
			workbook.activeSheet = index;
			return index;
		},
		{ sheet: index, structural: true },
	);
}

/**
 * Deletes a sheet. Its sheet-scoped names go with it; references to it (and to its tables) in
 * formulas, defined names, conditional formats, validations, chart series and hyperlink
 * locations elsewhere become `#REF!`, as in Excel.
 */
export function deleteSheet(ctx: EditContext, index: number): void {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	const sheet = sheetAt(workbook, index);
	if (sheet.state === 'visible' && visibleCount(workbook) <= 1)
		throw new Error('A workbook must contain at least one visible sheet.');
	if (
		workbook.sheets.some(
			(other) =>
				other !== sheet &&
				(other.odsReports?.some(
					(report) => !report.editable && report.sourceId === sheet.sheetId,
				) ||
					other.pivotTables?.some(
						(pivot) =>
							sheet.tables.some((table) => table.name === pivot.source) ||
							deleteSheetInFormula(pivot.source, sheet.name, []) !== pivot.source,
					)),
		)
	)
		throw new Error('Delete dependent PivotTables before deleting their source worksheet.');
	ctx.run(
		'Delete sheet',
		'sheets',
		[{ kind: 'workbook' }],
		// Slicers whose table, PivotTable or frame was on the sheet go too.
		() =>
			sweepingSlicers(workbook, () => {
				for (const pivot of sheet.pivotTables ?? []) {
					detachSlicerPivot(workbook, sheet.sheetId, pivot.name);
					applyPivotChartUpdates(
						workbook,
						chartKitFor(workbook)?.detachPivotCharts(workbook, sheet.name, pivot.name, index),
					);
				}
				const tables = sheet.tables.map((t) => t.name);
				noteWorksheetDeletion(workbook, sheet);
				workbook.sheets.splice(index, 1);
				remapSheets(workbook, (i) => (i === index ? undefined : i > index ? i - 1 : i));
				rewriteFormulas(workbook, (formula) => deleteSheetInFormula(formula, sheet.name, tables));
				if (workbook.activeSheet > index) workbook.activeSheet--;
				else if (workbook.activeSheet === index)
					workbook.activeSheet = nearestVisible(
						workbook,
						Math.min(index, workbook.sheets.length - 1),
					);
			}),
		{ structural: true },
	);
}

/** Renames a sheet and every formula, name, chart and link reference to it. */
export function renameSheet(ctx: EditContext, index: number, name: string): void {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	const sheet = sheetAt(workbook, index);
	const old = sheet.name;
	if (old === name) return;
	const problem = validateSheetName(workbook, name, index);
	if (problem) throw new Error(problem);
	// A `refs` snapshot covers it: sheet metadata (the name), defined names and changed formulas.
	ctx.run(
		'Rename sheet',
		'sheets',
		[{ kind: 'refs' }],
		() => {
			rewriteFormulas(workbook, (formula) => renameSheetInFormula(formula, old, name));
			for (const host of workbook.sheets)
				for (const chart of host.drawings) {
					if (chart.kind !== 'chart' || !chart.chartSpace?.pivotSource) continue;
					const binding = pivotChartSource(chart.chartSpace);
					if (binding?.sheet === old)
						chart.chartSpace.pivotSource.name = `${binding.prefix}${name}!${binding.pivot}`;
				}
			sheet.name = name;
		},
		{ sheet: index, structural: true, calc: { kind: 'rename', from: old, to: name } },
	);
}

/** Moves the sheet at `from` so it ends up at index `to`. */
export function moveSheet(ctx: EditContext, from: number, to: number): void {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	sheetAt(workbook, from);
	const target = Math.max(0, Math.min(to, workbook.sheets.length - 1));
	if (target === from) return;
	ctx.run(
		'Move sheet',
		'sheets',
		[{ kind: 'sheetList' }],
		() => {
			const order = workbook.sheets.map((_s, i) => i);
			const [moved] = order.splice(from, 1);
			if (moved === undefined) return;
			order.splice(target, 0, moved);
			const sheets = order.map((i) => workbook.sheets[i]).filter((s) => s !== undefined);
			workbook.sheets.splice(0, workbook.sheets.length, ...sheets);
			const newIndex = (old: number): number => order.indexOf(old);
			remapSheets(workbook, newIndex);
			workbook.activeSheet = newIndex(workbook.activeSheet);
		},
		{ sheet: target, structural: true },
	);
}

function copyName(workbook: Workbook, base: string): string {
	for (let n = 2; ; n++) {
		const suffix = ` (${n})`;
		const name = base.slice(0, 31 - suffix.length) + suffix;
		if (!sheetByName(workbook, name)) return name;
	}
}

/** A table name unused by tables and defined names (`Sales` gives `Sales_2`, `Sales_3`, ...). */
function uniqueTableName(workbook: Workbook, base: string, extra: ReadonlySet<string>): string {
	const taken = new Set([
		...workbook.sheets.flatMap((s) =>
			s.tables.flatMap((t) => [t.name.toLowerCase(), t.displayName.toLowerCase()]),
		),
		...workbook.definedNames.map((n) => n.name.toLowerCase()),
		...extra,
	]);
	const stem = base.replace(/_\d+$/, '') || 'Table';
	for (let n = 2; ; n++) if (!taken.has(`${stem}_${n}`.toLowerCase())) return `${stem}_${n}`;
}

/**
 * The names a copied sheet gets, as Excel 16 makes them: every name scoped to the source sheet
 * (including `_xlnm.Print_Titles`, `_xlnm.Print_Area` and `_xlnm._FilterDatabase`), and a
 * sheet-scoped copy of each workbook name that refers to the source sheet, all re-pointed from
 * the source sheet to the copy.
 */
function namesForCopy(workbook: Workbook, index: number, from: string, to: string): DefinedName[] {
	const local = workbook.definedNames.filter((n) => n.localSheet === index);
	const taken = new Set(local.map((n) => n.name.toLowerCase()));
	const global = workbook.definedNames.filter(
		(n) =>
			n.localSheet === undefined &&
			!taken.has(n.name.toLowerCase()) &&
			renameSheetInFormula(n.formula, from, to) !== n.formula,
	);
	return [...local, ...global].map((n) => ({
		...structuredClone(n),
		formula: renameSheetInFormula(n.formula, from, to),
	}));
}

/** Copies a sheet next to the original (named `Name (2)`) and returns the copy's index. */
export function duplicateSheet(ctx: EditContext, index: number): number {
	const { workbook } = ctx;
	assertUnlocked(workbook);
	const sheet = sheetAt(workbook, index);
	if (sheet.carriedSheet || sheet.carriedPivots?.length)
		throw new Error('This sheet type cannot be duplicated.');
	if (
		sheet.preserved.has('source:lockedSheetViews') ||
		sheet.namedSheetViews?.some((view) => !view.filters)
	)
		throw new Error(UNSUPPORTED_VIEW);
	const at = index + 1;
	return ctx.run(
		'Duplicate sheet',
		'sheets',
		// The copy's slicers and timelines add workbook-level caches.
		[{ kind: 'workbook' }],
		() => {
			const copy = structuredClone(sheet);
			copy.name = copyName(workbook, sheet.name);
			copy.sheetId = newSheetId(workbook);
			delete copy.sourceShifts;
			if (sheet.partName) copy.preserved.set('source:copiedSheet', [sheet.partName]);
			delete copy.partName;
			restoreDefaultOrder(copy);
			if (copy.activeNamedView) applySheetFilters(workbook, copy, copy.activeNamedView.defaults);
			delete copy.activeNamedView;
			delete copy.namedViewsChanged;
			if (copy.autoFilter) delete copy.autoFilter.uid;
			copy.preserved.delete('source:lockedSheetViews');
			// In the other windows the copy is a sheet like any other, not their selected tab.
			for (const window of copy.windowViews ?? []) {
				delete window.tabSelected;
				delete window.sourceXml;
			}
			for (const comment of copy.comments) resetCommentIdentities(comment);
			const pivotNames = reservedPivotNames(workbook);
			const pivotCopies = new Map<string, string>();
			// Editable reports are rebuilt below. Preserve the others with their original
			// layout and redirect the copy's report and any local source to its new id.
			if (copy.odsReports) {
				copy.odsReports = copy.odsReports.filter((report) => !report.editable);
				const names: string[] = [];
				for (const report of copy.odsReports) {
					report.owner = copy.sheetId;
					if (report.sourceId === sheet.sheetId) report.sourceId = copy.sheetId;
					let suffix = 2;
					while (pivotNames.has(`${report.name}_${suffix}`.toLowerCase())) suffix++;
					report.name = `${report.name}_${suffix}`;
					pivotNames.add(report.name.toLowerCase());
					names.push(report.name);
				}
				if (names.length) copy.preserved.set('source:unsupportedPivotNames', names);
			}
			rekeyCopiedPivots(workbook, copy.pivotTables ?? []);
			for (const pivot of copy.pivotTables ?? []) {
				let suffix = 2;
				while (pivotNames.has(`${pivot.name}_${suffix}`.toLowerCase())) suffix++;
				pivotCopies.set(pivot.name, `${pivot.name}_${suffix}`);
				pivot.name = `${pivot.name}_${suffix}`;
				pivotNames.add(pivot.name.toLowerCase());
				delete pivot.partName;
				delete pivot.sourceXml;
				pivot.dirty = true;
			}
			let nextTableId =
				Math.max(0, ...workbook.sheets.flatMap((s) => s.tables.map((t) => t.id))) + 1;
			const used = new Set<string>();
			const renames: [string, string][] = [];
			const tableIds = new Map<number, number>();
			copy.tables = copy.tables.map((t): Table => {
				const name = uniqueTableName(workbook, t.name, used);
				used.add(name.toLowerCase());
				renames.push([t.name, name]);
				if (t.displayName !== t.name) renames.push([t.displayName, name]);
				tableIds.set(t.id, nextTableId);
				const next: Table = { ...t, id: nextTableId++, name, displayName: name };
				if (t.partName) next.copiedFrom = t.partName;
				delete next.partName;
				delete next.filterUid;
				for (const column of next.columns) delete column.uid;
				return next;
			});
			// A copied view has its own identity. Its table filters must refer to the
			// new tables. A partial copy would silently lose a saved view.
			const filterIds = new Map<number | undefined, string>();
			const copiedViews = copy.namedSheetViews?.map((view) => {
				if (!view.filters) throw new Error(UNSUPPORTED_VIEW);
				for (const filter of view.filters) {
					const key = filter.tableId;
					filter.id = filterIds.get(key) ?? createOfficeGuid();
					filterIds.set(key, filter.id);
					if (key !== undefined) {
						const tableId = tableIds.get(key);
						if (!tableId) throw new Error(UNSUPPORTED_VIEW);
						filter.tableId = tableId;
						const table = copy.tables.find((t) => t.id === tableId);
						if (!table) throw new Error(UNSUPPORTED_VIEW);
						table.filterUid = filter.id;
					} else {
						if (!copy.autoFilter) throw new Error(UNSUPPORTED_VIEW);
						copy.autoFilter.uid = filter.id;
					}
				}
				return { id: createOfficeGuid(), name: view.name, filters: view.filters };
			});
			if (copiedViews?.length) {
				copy.namedSheetViews = copiedViews;
				copy.namedViewsChanged = true;
			} else delete copy.namedSheetViews;
			/** Rebinds source-sheet and source-table references inside the copy only. */
			const rewrite = (formula: string): string =>
				renames.reduce(
					(f, [from, to]) => renameTableInFormula(f, from, to),
					renameSheetInFormula(formula, sheet.name, copy.name),
				);
			rewriteSheetFormulas(copy, rewrite);
			forEachChart(copy.drawings, (drawing) => {
				if (drawing.chartSpace?.pivotSource) {
					const binding = pivotChartSource(drawing.chartSpace);
					if (binding?.sheet === sheet.name) {
						const name = pivotCopies.get(binding.pivot);
						if (name) drawing.chartSpace.pivotSource.name = `${binding.prefix}${copy.name}!${name}`;
					}
				}
				// The copy is written from the part it was copied from.
				const from = drawing.partName ?? drawing.copiedFrom;
				if (from !== undefined) drawing.copiedFrom = from;
				delete drawing.partName;
			});
			const copiedNames = namesForCopy(workbook, index, sheet.name, copy.name);
			for (const name of copiedNames) name.formula = rewrite(name.formula);
			// The copy's own slicers and timelines, and a code name of its own.
			assignNewCodeName(workbook, copy, sheet);
			copySlicerObjects(workbook, sheet, copy, at, { tableIds, pivots: pivotCopies });
			workbook.sheets.splice(at, 0, copy);
			remapSheets(workbook, (i) => (i >= at ? i + 1 : i));
			for (const n of copiedNames) workbook.definedNames.push({ ...n, localSheet: at });
			workbook.activeSheet = at;
			return at;
		},
		{ sheet: at, structural: true },
	);
}

export function setSheetState(ctx: EditContext, index: number, state: SheetState): void {
	const { workbook } = ctx;
	const sheet = sheetAt(workbook, index);
	if (sheet.state === state) return;
	assertUnlocked(workbook);
	if (state !== 'visible') {
		if (sheet.state === 'visible' && visibleCount(workbook) <= 1)
			throw new Error('A workbook must contain at least one visible sheet.');
	}
	ctx.run(
		state === 'visible' ? 'Unhide sheet' : 'Hide sheet',
		'sheets',
		[{ kind: 'parts', sheet: index, parts: ['state'] }, { kind: 'meta' }],
		() => {
			sheet.state = state;
			if (state !== 'visible' && workbook.activeSheet === index)
				workbook.activeSheet = nearestVisible(workbook, index);
		},
		{ sheet: index, structural: true },
	);
}

export function setTabColor(ctx: EditContext, index: number, color?: Color): void {
	const sheet = sheetAt(ctx.workbook, index);
	ctx.run(
		'Tab color',
		'sheets',
		[{ kind: 'parts', sheet: index, parts: ['tabColor'] }],
		() => {
			if (color) sheet.tabColor = { ...color };
			else Reflect.deleteProperty(sheet, 'tabColor');
		},
		{ sheet: index },
	);
}
