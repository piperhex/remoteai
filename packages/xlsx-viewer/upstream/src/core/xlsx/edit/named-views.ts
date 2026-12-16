import { createOfficeGuid } from '../../crypto/uuid';
import { sharingWorkbook } from '../shared-view';
import type { NamedSheetView, Workbook, Worksheet } from '../model';
import {
	applySheetFilters,
	captureSheetFilters,
	refreshViewRows,
	restoreDefaultOrder,
	UNSUPPORTED_VIEW,
} from '../named-views';
import type { CellRange } from '../address';
import { sheetAt, type EditContext, type RunInfo } from './context';
import type { EditScope, SheetPart } from './history';
import { applyViewOrder, setViewSort, viewSortRegions } from './view-sort';
import type { SortKey, SortOptions } from './sort-keys';

const viewParts: SheetPart[] = ['namedSheetViews', 'namedViewsChanged'];
const filterParts: SheetPart[] = [
	...viewParts,
	'activeNamedView',
	'autoFilter',
	'tables',
	'rowInfo',
];

function viewById(sheet: Worksheet, id: string): NamedSheetView {
	if (sheet.preserved.has('source:lockedSheetViews')) throw new Error(UNSUPPORTED_VIEW);
	const views = sheet.namedSheetViews?.filter((entry) => entry.id === id);
	if (!id || views?.length !== 1) throw new Error(UNSUPPORTED_VIEW);
	return views[0]!;
}

export function saveNamedSheetView(
	ctx: EditContext,
	index: number,
	text: string,
	id?: string,
	replaceFilters = false,
): string {
	const sheet = sheetAt(ctx.workbook, index);
	if (sheet.preserved.has('source:lockedSheetViews')) throw new Error(UNSUPPORTED_VIEW);
	const name = text.trim();
	if (
		!name ||
		name.length > 255 ||
		name.toLowerCase() === 'default' ||
		sheet.namedSheetViews?.some((v) => v.id !== id && v.name.toLowerCase() === name.toLowerCase())
	)
		throw new Error('Choose a unique sheet view name of up to 255 characters.');
	const previous = id === undefined ? undefined : viewById(sheet, id);
	if (replaceFilters && previous && !previous.filters) throw new Error(UNSUPPORTED_VIEW);
	const selected = sheet.activeNamedView && viewById(sheet, sheet.activeNamedView.id);
	const view: NamedSheetView =
		previous && !replaceFilters
			? { ...previous, name }
			: {
					id: previous?.id ?? createOfficeGuid(),
					name,
					filters: captureSheetFilters(sheet, selected?.filters),
				};
	const parts: SheetPart[] = [...viewParts, 'autoFilter', 'tables'];
	return ctx.run(
		'Save sheet view',
		'view',
		[{ kind: 'parts', sheet: index, parts }],
		() => {
			if (!previous || replaceFilters) {
				for (const filter of view.filters ?? []) {
					if (filter.tableId === undefined) {
						if (sheet.autoFilter) sheet.autoFilter.uid ??= filter.id;
					} else {
						const table = sheet.tables.find((t) => t.id === filter.tableId);
						if (table) table.filterUid ??= filter.id;
					}
				}
			}
			if (previous) sheet.namedSheetViews![sheet.namedSheetViews!.indexOf(previous)] = view;
			else (sheet.namedSheetViews ??= []).push(view);
			sheet.namedViewsChanged = true;
			return view.id;
		},
		{ sheet: index },
	);
}

function transition(
	ctx: EditContext,
	index: number,
	label: string,
	next: NamedSheetView | undefined,
	after?: () => void,
) {
	const ws = sheetAt(ctx.workbook, index);
	const filters = next ? next.filters : ws.activeNamedView?.defaults;
	if (!filters) throw new Error(UNSUPPORTED_VIEW);
	const defaults = ws.activeNamedView?.defaults ?? captureSheetFilters(ws);
	const regions = viewSortRegions(ws, filters);
	if (regions.some(({ range }) => ctx.arrays?.intersect(index, range).length))
		throw new Error(UNSUPPORTED_VIEW);
	const ranges = [...(ws.activeNamedView?.orders ?? []), ...regions].map(({ range }) => range);
	const scopes: EditScope[] = [{ kind: 'parts', sheet: index, parts: filterParts }];
	if (ranges.length) scopes.push({ kind: 'cells', sheet: index, ranges });
	const info: RunInfo = ranges.length
		? { sheet: index, structural: true, ranges }
		: { sheet: index, structural: 'layout', calc: { kind: 'filter', sheet: index } };
	ctx.run(
		label,
		'view',
		scopes,
		() => {
			restoreDefaultOrder(ws);
			if (next) {
				ws.activeNamedView = { id: next.id, defaults };
				applyViewOrder(ws, regions);
			} else delete ws.activeNamedView;
			applySheetFilters(ctx.workbook, ws, filters);
			after?.();
		},
		info,
	);
}

export function showNamedSheetView(ctx: EditContext, index: number, id?: string): void {
	if (id !== undefined && sharingWorkbook(ctx.workbook)) throw new Error(UNSUPPORTED_VIEW);
	const ws = sheetAt(ctx.workbook, index);
	if (id === ws.activeNamedView?.id) return;
	transition(ctx, index, 'Show sheet view', id === undefined ? undefined : viewById(ws, id));
}

export function sortNamedView(
	ctx: EditContext,
	index: number,
	range: CellRange,
	keys: SortKey[],
	hasHeader: boolean,
	options: SortOptions = {},
): void {
	const sheet = sheetAt(ctx.workbook, index);
	const view = viewById(sheet, sheet.activeNamedView!.id);
	const filters = captureSheetFilters(sheet, view.filters);
	setViewSort(sheet, filters, range, keys, hasHeader, options);
	transition(ctx, index, 'Sort sheet view', { ...view, filters }, () => {
		view.filters = filters;
		delete view.sourceXml;
		sheet.namedViewsChanged = true;
	});
}

export function reapplyNamedView(ctx: EditContext, index: number): void {
	const sheet = sheetAt(ctx.workbook, index);
	transition(ctx, index, 'Reapply', viewById(sheet, sheet.activeNamedView!.id));
}

export function deleteNamedSheetView(ctx: EditContext, index: number, id: string): void {
	const ws = sheetAt(ctx.workbook, index);
	const view = viewById(ws, id);
	const remove = () => {
		ws.namedSheetViews = ws.namedSheetViews!.filter((v) => v !== view);
		ws.namedViewsChanged = true;
	};
	if (ws.activeNamedView?.id === id) transition(ctx, index, 'Delete sheet view', undefined, remove);
	else
		ctx.run(
			'Delete sheet view',
			'view',
			[{ kind: 'parts', sheet: index, parts: viewParts }],
			remove,
			{ sheet: index },
		);
}

export function updateActiveView(book: Workbook, ws: Worksheet): boolean {
	if (!ws.activeNamedView) return false;
	const view = viewById(ws, ws.activeNamedView.id);
	view.filters = captureSheetFilters(ws, view.filters);
	refreshViewRows(book, ws);
	delete view.sourceXml;
	ws.namedViewsChanged = true;
	return true;
}
