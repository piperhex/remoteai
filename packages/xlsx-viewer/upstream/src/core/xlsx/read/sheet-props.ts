import { parseAddress, parseRange, type CellRange } from '../address';
import type {
	AutoFilter,
	Color,
	ColumnInfo,
	DifferentialStyle,
	PageSetup,
	SheetFormat,
	SheetProtection,
	SheetView,
	SheetViewKey,
	SheetWindowView,
	SplitPane,
} from '../model';
import {
	VIEW_KEYS,
	VIEW_ZOOM_ATTRIBUTE,
	VIEW_ZOOM_DEFAULT,
	clampZoom,
	viewKeyOf,
} from '../view-zoom';
import { NS, type XmlElement } from '../../xml/index';
import { readModernHash } from './password-hash';
import { readFilterColumn } from './filter-columns';
import { readSortState } from './sort-state';
import { parseColor } from './style-parts';
import { att, boolAttr, numAttr, outerXml, xChildren, xFirst, xText } from './xml-util';

export const defaultSheetView = (): SheetView => ({
	showGridLines: true,
	showHeaders: true,
	showZeros: true,
	rightToLeft: false,
	zoom: 100,
});

/** A space-separated `sqref` list. */
export function parseSqref(sqref: string | undefined): CellRange[] {
	if (!sqref) return [];
	return sqref
		.split(/\s+/)
		.filter(Boolean)
		.map((part) => parseRange(part))
		.filter((range): range is CellRange => range !== undefined);
}

export const readTabColor = (
	sheetPr: XmlElement | undefined,
	palette?: readonly string[],
): Color | undefined => parseColor(xFirst(sheetPr, 'tabColor'), palette);

export const readFitToPage = (sheetPr: XmlElement | undefined): boolean =>
	boolAttr(xFirst(sheetPr, 'pageSetUpPr'), 'fitToPage') ?? false;

/** `zoomScale` is the shown view's zoom; the three per-view attributes hold each view's own. */
function readViewZooms(node: XmlElement, view: SheetView): void {
	const own = (key: SheetViewKey): number | undefined => {
		const value = numAttr(node, VIEW_ZOOM_ATTRIBUTE[key]);
		return value ? value : undefined;
	};
	const shown = viewKeyOf(view.mode);
	view.zoom = clampZoom(numAttr(node, 'zoomScale') || own(shown) || 100);
	const others: NonNullable<SheetView['otherZooms']> = {};
	for (const key of VIEW_KEYS) {
		const value = own(key);
		if (key !== shown && value !== undefined)
			others[key] = clampZoom(value, VIEW_ZOOM_DEFAULT[key]);
	}
	if (Object.keys(others).length) view.otherZooms = others;
}

const PANES = new Set(['topLeft', 'topRight', 'bottomLeft', 'bottomRight']);

/** The first `sheetView` (the one Excel shows), with frozen panes and the active selection. */
export function readSheetView(sheetViews: XmlElement | undefined): SheetView {
	return readSheetViewElement(xFirst(sheetViews, 'sheetView'));
}

/** The views of further workbook windows: every `sheetView` after the first. */
export function readWindowViews(sheetViews: XmlElement | undefined): SheetWindowView[] {
	if (!sheetViews) return [];
	return xChildren(sheetViews, 'sheetView')
		.slice(1)
		.map((node) => ({
			workbookViewId: Math.max(0, Math.round(numAttr(node, 'workbookViewId') ?? 0)),
			view: readSheetViewElement(node),
			...(boolAttr(node, 'tabSelected') ? { tabSelected: true as const } : {}),
			sourceXml: outerXml(node),
		}));
}

/** One `sheetView` element (defaults when absent). */
export function readSheetViewElement(node: XmlElement | undefined): SheetView {
	const view = defaultSheetView();
	if (!node) return view;
	view.showGridLines = boolAttr(node, 'showGridLines', true);
	view.showHeaders = boolAttr(node, 'showRowColHeaders', true);
	view.showZeros = boolAttr(node, 'showZeros', true);
	view.rightToLeft = boolAttr(node, 'rightToLeft', false);
	const mode = att(node, 'view');
	if (mode === 'pageLayout' || mode === 'pageBreakPreview') view.mode = mode;
	readViewZooms(node, view);
	if (boolAttr(node, 'showFormulas')) view.showFormulas = true;
	const pane = xFirst(node, 'pane');
	const state = att(pane, 'state');
	const frozen = pane && (state === 'frozen' || state === 'frozenSplit');
	if (frozen) {
		const rows = Math.max(0, Math.round(numAttr(pane, 'ySplit') ?? 0));
		const cols = Math.max(0, Math.round(numAttr(pane, 'xSplit') ?? 0));
		if (rows || cols) view.freeze = { rows, cols };
	}
	const split = pane && (state === undefined || state === 'split');
	if (split) {
		const x = Math.max(0, Math.round(numAttr(pane, 'xSplit') ?? 0));
		const y = Math.max(0, Math.round(numAttr(pane, 'ySplit') ?? 0));
		if (x || y) {
			view.split = { x, y };
			const first = parseAddress(att(node, 'topLeftCell') ?? '');
			if (first) view.split.topLeft = first;
			const active = att(pane, 'activePane') ?? 'topLeft';
			if (PANES.has(active)) view.split.activePane = active as NonNullable<SplitPane['activePane']>;
		}
	}
	const topLeft = parseAddress(
		(frozen || split ? att(pane, 'topLeftCell') : att(node, 'topLeftCell')) ?? '',
	);
	if (topLeft) view.topLeft = topLeft;
	const selections = xChildren(node, 'selection');
	const activePane = att(pane, 'activePane') ?? 'topLeft';
	const selection =
		selections.find((sel) => (att(sel, 'pane') ?? 'topLeft') === activePane) ?? selections[0];
	if (selection) view.selection = readSelection(selection);
	if (view.split) {
		for (const other of selections) {
			const name = att(other, 'pane') ?? 'topLeft';
			if (other === selection || !PANES.has(name)) continue;
			(view.split.paneSelections ??= {})[name as keyof typeof view.split.paneSelections] =
				readSelection(other);
		}
	}
	return view;
}

function readSelection(selection: XmlElement): NonNullable<SheetView['selection']> {
	const ranges = parseSqref(att(selection, 'sqref') ?? att(selection, 'activeCell') ?? 'A1');
	const active = parseAddress(att(selection, 'activeCell') ?? '') ??
		ranges[0]?.start ?? { row: 0, col: 0 };
	return { active, ranges: ranges.length ? ranges : [{ start: active, end: { ...active } }] };
}

const FORMAT_FLAGS = ['zeroHeight', 'customHeight', 'thickTop', 'thickBottom'] as const;

export function readSheetFormat(format: XmlElement | undefined): {
	defaultRowHeight: number;
	defaultColWidth?: number;
	format?: SheetFormat;
} {
	const result: { defaultRowHeight: number; defaultColWidth?: number; format?: SheetFormat } = {
		defaultRowHeight: numAttr(format, 'defaultRowHeight') ?? 15,
	};
	const width = numAttr(format, 'defaultColWidth');
	if (width !== undefined) result.defaultColWidth = width;
	const flags: SheetFormat = {};
	for (const key of FORMAT_FLAGS) {
		const value = boolAttr(format, key);
		if (value !== undefined) flags[key] = value;
	}
	const base = numAttr(format, 'baseColWidth');
	if (base !== undefined) flags.baseColWidth = base;
	if (Object.keys(flags).length) result.format = flags;
	return result;
}

export function readColumns(cols: XmlElement | undefined, xfMap: readonly number[]): ColumnInfo[] {
	const out: ColumnInfo[] = [];
	for (const col of cols ? xChildren(cols, 'col') : []) {
		const min = (numAttr(col, 'min') ?? 1) - 1;
		const max = (numAttr(col, 'max') ?? min + 1) - 1;
		const info: ColumnInfo = { min, max };
		const width = numAttr(col, 'width');
		if (width !== undefined) info.width = width;
		if (boolAttr(col, 'customWidth')) info.customWidth = true;
		if (boolAttr(col, 'hidden')) info.hidden = true;
		const style = numAttr(col, 'style');
		const styleId = style === undefined ? 0 : (xfMap[style] ?? 0);
		if (styleId) info.styleId = styleId;
		const outline = numAttr(col, 'outlineLevel');
		if (outline) info.outlineLevel = outline;
		if (boolAttr(col, 'collapsed')) info.collapsed = true;
		if (boolAttr(col, 'bestFit')) info.bestFit = true;
		out.push(info);
	}
	return out;
}

export function readAutoFilter(
	node: XmlElement | undefined,
	dxfs?: readonly DifferentialStyle[],
): AutoFilter | undefined {
	const range = parseRange(att(node, 'ref') ?? '');
	if (!node || !range) return undefined;
	const filter: AutoFilter = { range };
	const uid = node.getAttributeNS(NS.xr, 'uid');
	if (uid) filter.uid = uid;
	const columns = xChildren(node, 'filterColumn').map((column) => readFilterColumn(column, dxfs));
	if (columns.length) filter.columns = columns;
	const sortState = readSortState(xFirst(node, 'sortState'), dxfs);
	if (sortState) filter.sortState = sortState;
	return filter;
}

/** `headerFooter` element names keyed by their `PageSetup` field. */
export const HEADER_FOOTER_TEXT = {
	header: 'oddHeader',
	footer: 'oddFooter',
	evenHeader: 'evenHeader',
	evenFooter: 'evenFooter',
	firstHeader: 'firstHeader',
	firstFooter: 'firstFooter',
} as const;
export const HEADER_FOOTER_FLAGS = [
	'differentOddEven',
	'differentFirst',
	'scaleWithDoc',
	'alignWithMargins',
] as const;
export type HeaderFooterFields = Pick<
	PageSetup,
	keyof typeof HEADER_FOOTER_TEXT | (typeof HEADER_FOOTER_FLAGS)[number]
>;

/** Every header and footer text and the `headerFooter` flags as written in the file. */
export function readHeaderFooter(node: XmlElement): HeaderFooterFields {
	const out: HeaderFooterFields = {};
	for (const key of HEADER_FOOTER_FLAGS) {
		const value = boolAttr(node, key);
		if (value !== undefined) out[key] = value;
	}
	for (const [key, local] of Object.entries(HEADER_FOOTER_TEXT)) {
		const child = xFirst(node, local);
		if (child) out[key as keyof typeof HEADER_FOOTER_TEXT] = xText(child);
	}
	return out;
}

const ORIENTATIONS = new Set(['portrait', 'landscape']);

/** Page margins, setup and the odd-page header/footer. */
export function readPageSetup(
	margins: XmlElement | undefined,
	setup: XmlElement | undefined,
	headerFooter: XmlElement | undefined,
	fitToPage: boolean,
): PageSetup | undefined {
	const page: PageSetup = {};
	if (setup) {
		if (/^(1|true)$/.test(att(setup, 'useFirstPageNumber') ?? '')) {
			page.firstPageNumber = numAttr(setup, 'firstPageNumber') ?? 1;
		}
		const errors = att(setup, 'errors');
		if (errors === 'displayed' || errors === 'blank' || errors === 'dash' || errors === 'NA')
			page.errors = errors;
		const notes = att(setup, 'cellComments');
		if (notes === 'none' || notes === 'asDisplayed' || notes === 'atEnd') page.cellComments = notes;
		const order = att(setup, 'pageOrder');
		if (order === 'downThenOver' || order === 'overThenDown') page.pageOrder = order;
		const orientation = att(setup, 'orientation');
		if (orientation && ORIENTATIONS.has(orientation))
			page.orientation = orientation as 'portrait' | 'landscape';
		const paper = numAttr(setup, 'paperSize');
		// The schema default is 1 (Letter): Excel prints a sheet whose pageSetup omits paperSize on
		// Letter, and takes the printer's paper only for zero or a sheet without pageSetup.
		if (paper === undefined && att(setup, 'paperSize') === undefined) page.paperSize = 1;
		else if (paper !== undefined && paper !== 0) page.paperSize = paper;
		const scale = numAttr(setup, 'scale');
		// Excel uses the default paper and zoom when these attributes are zero.
		if (scale !== undefined && scale !== 0) page.scale = scale;
	}
	if (fitToPage) {
		page.fitToWidth = numAttr(setup, 'fitToWidth') ?? 1;
		page.fitToHeight = numAttr(setup, 'fitToHeight') ?? 1;
	}
	if (margins) {
		const m = (name: string, fallback: number) => numAttr(margins, name) ?? fallback;
		page.margins = {
			left: m('left', 0.7),
			right: m('right', 0.7),
			top: m('top', 0.75),
			bottom: m('bottom', 0.75),
			header: m('header', 0.3),
			footer: m('footer', 0.3),
		};
	}
	if (headerFooter) Object.assign(page, readHeaderFooter(headerFooter));
	return Object.keys(page).length ? page : undefined;
}

/** Attributes of `sheetProtection` that are hash material, not "allowed action" flags. */
const PROTECTION_META = new Set([
	'sheet',
	'password',
	'algorithmName',
	'hashValue',
	'saltValue',
	'spinCount',
]);

/** Reads sheet protection; `allow` lists the actions whose protection flag is off (`="0"`). */
export function readProtection(node: XmlElement | undefined): SheetProtection | undefined {
	if (!node) return undefined;
	const protection: SheetProtection = { sheet: boolAttr(node, 'sheet', false) };
	const password = att(node, 'password');
	if (password) protection.passwordHash = password;
	const modernHash = readModernHash(node);
	if (modernHash) protection.modernHash = modernHash;
	const allow: string[] = [];
	for (const attribute of Array.from(node.attributes)) {
		if (PROTECTION_META.has(attribute.name)) continue;
		if (attribute.value === '0' || attribute.value === 'false') allow.push(attribute.name);
	}
	// Omitted selection and object flags default to false (permitted).
	for (const action of ['selectLockedCells', 'selectUnlockedCells', 'objects', 'scenarios'])
		if (att(node, action) === undefined) allow.push(action);
	protection.allow = allow.sort();
	return protection;
}
