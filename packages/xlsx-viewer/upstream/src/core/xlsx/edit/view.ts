import { parseAddress, type CellAddress } from '../address';
import type { DefinedName, FreezePane, IgnoredError, SheetView, SplitPane } from '../model';
import { applyViewState, type ViewStatePatch } from '../view-zoom';
import { type EditContext, sheetAt } from './context';

/** Freezes the top `rows` and left `cols` (both zero, or undefined, unfreezes). */
export function setFreeze(ctx: EditContext, s: number, freeze: FreezePane | undefined): void {
	const sheet = sheetAt(ctx.workbook, s);
	const next =
		freeze && (freeze.rows > 0 || freeze.cols > 0)
			? { rows: Math.max(0, freeze.rows), cols: Math.max(0, freeze.cols) }
			: undefined;
	ctx.run(
		next ? 'Freeze panes' : 'Unfreeze panes',
		'view',
		[{ kind: 'parts', sheet: s, parts: ['view'] }],
		() => {
			// Freeze Panes and Split exclude each other, as in Excel.
			if (next) delete sheet.view.split;
			if (next) sheet.view.freeze = next;
			else delete sheet.view.freeze;
		},
		{ sheet: s, structural: 'layout' },
	);
}

/**
 * Splits the window (sizes in twentieths of a point; both zero, or undefined, removes the split).
 * A split removes any frozen pane, as in Excel.
 */
export function setSplit(
	ctx: EditContext,
	s: number,
	split: SplitPane | undefined,
	topLeft?: CellAddress,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const next =
		split && (split.x > 0 || split.y > 0)
			? { ...split, x: Math.max(0, Math.round(split.x)), y: Math.max(0, Math.round(split.y)) }
			: undefined;
	ctx.run(
		next ? 'Split window' : 'Remove split',
		'view',
		[{ kind: 'parts', sheet: s, parts: ['view'] }],
		() => {
			if (next) {
				delete sheet.view.freeze;
				sheet.view.split = structuredClone(next);
				if (topLeft) sheet.view.topLeft = { ...topLeft };
			} else delete sheet.view.split;
		},
		{ sheet: s, structural: next && topLeft ? true : 'layout' },
	);
}

/**
 * Changes the zoom or the view (Normal, Page Layout, Page Break Preview) of a sheet in place.
 * Like Excel's Window.Zoom and Window.View this is not an undo step and leaves the workbook
 * saved; returns true when something changed.
 */
export function setViewState(ctx: EditContext, s: number, patch: ViewStatePatch): boolean {
	const sheet = sheetAt(ctx.workbook, s);
	const next = structuredClone(sheet.view);
	applyViewState(next, patch);
	if (JSON.stringify(next) === JSON.stringify(sheet.view)) return false;
	sheet.view = next;
	return true;
}

/** Patches the sheet view (zoom, gridlines, headers, selection, ...). */
export function setSheetView(ctx: EditContext, s: number, patch: Partial<SheetView>): void {
	const sheet = sheetAt(ctx.workbook, s);
	ctx.run(
		'Sheet view',
		'view',
		[{ kind: 'parts', sheet: s, parts: ['view'] }],
		() => {
			const view = { ...sheet.view, ...structuredClone(patch) } as SheetView;
			// Each view keeps its own zoom: leaving one stores it, entering one restores its own.
			if ('mode' in patch) {
				view.mode = sheet.view.mode;
				view.zoom = sheet.view.zoom;
				if (sheet.view.otherZooms) view.otherZooms = { ...sheet.view.otherZooms };
				applyViewState(view, { mode: patch.mode });
			}
			for (const key of Object.keys(view) as (keyof SheetView)[])
				if (view[key] === undefined) delete view[key];
			if (patch.zoom !== undefined) applyViewState(view, { zoom: patch.zoom });
			sheet.view = view;
		},
		{
			sheet: s,
			structural:
				'topLeft' in patch
					? true
					: patch.zoom !== undefined || 'mode' in patch || 'freeze' in patch || 'split' in patch
						? 'layout'
						: false,
		},
	);
}

/** Replaces the sheet's ignored Error Checking rules (Ignore Error), with history. */
export function setIgnoredErrors(ctx: EditContext, s: number, list: IgnoredError[]): void {
	const sheet = sheetAt(ctx.workbook, s);
	ctx.run(
		'Ignore error',
		'view',
		[{ kind: 'parts', sheet: s, parts: ['ignoredErrors'] }],
		() => {
			if (list.length) sheet.ignoredErrors = structuredClone(list);
			else delete sheet.ignoredErrors;
		},
		{ sheet: s, structural: false },
	);
}

const NAME_PATTERN = /^[A-Za-z_\\][A-Za-z0-9_.\\?]*$/;

/** Why a defined name is not acceptable, or undefined when it is. */
export function validateDefinedName(name: string): string | undefined {
	if (!name || name.length > 255) return 'A name must have 1 to 255 characters.';
	if (!NAME_PATTERN.test(name))
		return 'A name must start with a letter, underscore or backslash and contain no spaces.';
	if (parseAddress(name) || /^[RrCc]$/.test(name) || /^R\d*C\d*$/i.test(name))
		return 'A name cannot look like a cell reference.';
	return undefined;
}

const sameName = (a: DefinedName, name: string, localSheet: number | undefined): boolean =>
	a.name.toLowerCase() === name.toLowerCase() && a.localSheet === localSheet;

/** Adds or replaces a defined name (matched by name, case-insensitively, and scope). */
export function setDefinedName(ctx: EditContext, name: DefinedName): void {
	const problem = name.name.startsWith('_xlnm.') ? undefined : validateDefinedName(name.name);
	if (problem) throw new Error(problem);
	if (name.localSheet !== undefined) sheetAt(ctx.workbook, name.localSheet);
	const entry = structuredClone(name);
	entry.formula = entry.formula.replace(/^=/, '');
	ctx.run('Define name', 'names', [{ kind: 'meta' }], () => {
		const { definedNames } = ctx.workbook;
		const index = definedNames.findIndex((n) => sameName(n, name.name, name.localSheet));
		if (index >= 0) definedNames[index] = entry;
		else definedNames.push(entry);
	});
}

export function deleteDefinedName(ctx: EditContext, name: string, localSheet?: number): void {
	const index = ctx.workbook.definedNames.findIndex((n) => sameName(n, name, localSheet));
	if (index < 0) return;
	ctx.run('Delete name', 'names', [{ kind: 'meta' }], () => {
		ctx.workbook.definedNames.splice(index, 1);
	});
}
