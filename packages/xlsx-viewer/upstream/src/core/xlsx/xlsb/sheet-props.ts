// Worksheet properties outside the cell table ([MS-XLSB] 2.4): tab colour, default sizes, column
// widths, the sheet view (gridlines, zoom, frozen panes, selection), merged cells, hyperlinks,
// margins, page setup and headers and footers.
import type { CellRange } from '../address';
import { NS } from '../../xml/index';
import { snapshotKey } from '../read/worksheet';
import { el } from '../write/xml-out';
import { colorXml } from '../write/style-xml';
import type { ColumnInfo, Hyperlink, PageSetup, SheetView, Worksheet } from '../model';
import { viewKeyOf } from '../view-zoom';
import { toColor } from './styles';
import { Cursor, MAX_COL, MAX_ROW, onGrid } from './records';

export const toRange = (rfx: { r1: number; r2: number; c1: number; c2: number }): CellRange => ({
	start: { row: rfx.r1, col: rfx.c1 },
	end: { row: rfx.r2, col: rfx.c2 },
});

/** `BrtWsProp`: the tab colour after three bytes of flags. */
export function readWsProp(cursor: Cursor, sheet: Worksheet, page?: PageSetup): void {
	const flags = cursor.u16() | (cursor.u8() << 16);
	const tab = toColor(cursor.color());
	if (tab) sheet.tabColor = tab;
	if (cursor.remaining >= 12) {
		cursor.skip(8); // rwSync and colSync
		const name = cursor.nullableWide();
		if (name) sheet.codeName = name;
	}
	const fitToPage = !!(flags & 0x100);
	if (fitToPage && page) {
		page.fitToWidth ??= 1;
		page.fitToHeight ??= 1;
	}
	const outline = el('outlinePr', {
		applyStyles: !!(flags & 32),
		summaryBelow: !!(flags & 64),
		summaryRight: !!(flags & 128),
		showOutlineSymbols: !!(flags & 0x400),
	});
	const print = el('pageSetUpPr', { fitToPage, autoPageBreaks: !!(flags & 1) });
	sheet.preserved.set(snapshotKey('sheetPr'), [
		el(
			'sheetPr',
			{
				xmlns: NS.x,
				codeName: sheet.codeName,
				published: !!(flags & 8),
				filterMode: !!(flags & 0x10000),
				enableFormatConditionsCalculation: !!(flags & 0x20000),
			},
			colorXml(tab, 'tabColor') + outline + print,
		),
	]);
}

/**
 * `BrtWsFmtInfo`: default column width (1/256 character), base width and row height (twips). Its
 * `fUnsynced` flag marks the row height as set by hand, `customHeight` in the XML format.
 */
export function readFormatInfo(cursor: Cursor, sheet: Worksheet): void {
	const width = cursor.u32();
	const base = cursor.u16();
	const height = cursor.u16();
	const flags = cursor.u16();
	if (width !== 0xffffffff) sheet.defaultColWidth = width / 256;
	if (height) sheet.defaultRowHeight = height / 20;
	if (base !== 8) sheet.format = { ...sheet.format, baseColWidth: base };
	if (flags & 0x01) sheet.format = { ...sheet.format, customHeight: true };
	if (flags & 0x02) sheet.format = { ...sheet.format, zeroHeight: true };
}

/** `BrtColInfo`: a column range with its width (1/256 character), style and flags. */
export function readColumn(
	cursor: Cursor,
	styleOf: (xf: number) => number,
): ColumnInfo | undefined {
	const min = cursor.u32();
	const max = cursor.u32();
	const width = cursor.u32() / 256;
	const xf = cursor.u32();
	const flags = cursor.u16();
	if (min > max || max > MAX_COL) return undefined;
	const info: ColumnInfo = { min, max, width };
	if (flags & 0x02) info.customWidth = true;
	if (flags & 0x01) info.hidden = true;
	if (flags & 0x04) info.bestFit = true;
	const level = (flags >> 8) & 0x07;
	if (level) info.outlineLevel = level;
	if (flags & 0x1000) info.collapsed = true;
	const styleId = styleOf(xf);
	if (styleId) info.styleId = styleId;
	return info;
}

/** `BrtBeginWsView`: display flags, view mode, the top-left cell and the zoom. */
export function readView(cursor: Cursor, view: SheetView) {
	const flags = cursor.u16();
	const mode = cursor.u32();
	const top = cursor.u32();
	const left = cursor.u32();
	cursor.skip(4);
	const zoom = cursor.u16();
	view.showFormulas = (flags & 0x02) !== 0;
	if (!view.showFormulas) delete view.showFormulas;
	view.showGridLines = (flags & 0x04) !== 0;
	view.showHeaders = (flags & 0x08) !== 0;
	view.showZeros = (flags & 0x10) !== 0;
	view.rightToLeft = (flags & 0x20) !== 0;
	if (mode === 1) view.mode = 'pageBreakPreview';
	else if (mode === 2) view.mode = 'pageLayout';
	view.zoom = zoom >= 10 && zoom <= 400 ? zoom : 100;
	if ((top || left) && top <= MAX_ROW && left <= MAX_COL) view.topLeft = { row: top, col: left };
	if (cursor.remaining >= 6) {
		for (const key of ['normal', 'pageBreakPreview', 'pageLayout'] as const) {
			const value = cursor.u16();
			if (value < 10 || value > 400) continue;
			if (key !== viewKeyOf(view.mode)) (view.otherZooms ??= {})[key] = value;
			else if (!zoom) view.zoom = value;
		}
	}
	return { id: cursor.remaining >= 4 ? cursor.u32() : 0, selected: !!(flags & 64) };
}

export const PANE_NAMES = ['bottomRight', 'topRight', 'bottomLeft', 'topLeft'] as const;

/** Frozen panes use cell counts. A freely movable split uses twips. */
export function readPane(cursor: Cursor, view: SheetView): number | undefined {
	const cols = cursor.f64();
	const rows = cursor.f64();
	const top = cursor.u32();
	const left = cursor.u32();
	const active = cursor.u32();
	// [MS-XLSB] BrtPane: bit 0 is fFrozen, bit 1 fFrozenNoSplit (only meaningful when frozen).
	// Excel saves an ordinary freeze as 3.
	const frozen = cursor.u8() & 1;
	const activePane = PANE_NAMES[active];
	if (
		!activePane ||
		!Number.isFinite(cols) ||
		!Number.isFinite(rows) ||
		left > MAX_COL ||
		top > MAX_ROW ||
		cols < 0 ||
		rows < 0 ||
		cols > (frozen ? MAX_COL : 0x7fffffff) ||
		rows > (frozen ? MAX_ROW : 0x7fffffff)
	)
		return;
	if (!cols && !rows) return active;
	if (frozen) view.freeze = { rows: Math.trunc(rows), cols: Math.trunc(cols) };
	else
		view.split = {
			x: Math.round(cols),
			y: Math.round(rows),
			activePane,
			...(view.topLeft ? { topLeft: view.topLeft } : {}),
		};
	view.topLeft = { row: top, col: left };
	return active;
}

/** `BrtSel`: the pane it belongs to, the active cell and the selected ranges. */
export function readSelection(cursor: Cursor) {
	const pane = cursor.u32();
	const row = cursor.u32();
	const col = cursor.u32();
	cursor.skip(4);
	const count = cursor.u32();
	if (count * 16 > cursor.remaining) cursor.skip(cursor.remaining + 1);
	const ranges: CellRange[] = [];
	for (let i = 0; i < count; i++) {
		const rfx = cursor.rfx();
		if (onGrid(rfx)) ranges.push(toRange(rfx));
	}
	return { pane, active: { row, col }, ranges };
}

/** `BrtHLink`; the relationship id is resolved to its target by the caller. */
export function readHyperlink(
	cursor: Cursor,
	target: (relId: string) => string | undefined,
): Hyperlink | undefined {
	const rfx = cursor.rfx();
	const relId = cursor.nullableWide();
	const location = cursor.wide();
	const tooltip = cursor.wide();
	const display = cursor.wide();
	if (!onGrid(rfx)) return undefined;
	const link: Hyperlink = { range: toRange(rfx) };
	const url = relId ? target(relId) : undefined;
	if (url) link.target = url;
	if (location) link.location = location;
	if (tooltip) link.tooltip = tooltip;
	if (display) link.display = display;
	return link.target || link.location ? link : undefined;
}

/** `BrtMargins`: left, right, top, bottom, header and footer, in inches. */
export function readMargins(cursor: Cursor): NonNullable<PageSetup['margins']> {
	const [left, right, top, bottom, header, footer] = Array.from({ length: 6 }, () => cursor.f64());
	return {
		left: left!,
		right: right!,
		top: top!,
		bottom: bottom!,
		header: header!,
		footer: footer!,
	};
}

/** `BrtPageSetup`: paper size, scale, first page number and orientation. */
export function readPageSetup(cursor: Cursor, page: PageSetup, sheet?: Worksheet): void {
	const paper = cursor.u32();
	const scale = cursor.u32();
	const horizontalDpi = cursor.u32();
	const verticalDpi = cursor.u32();
	const copies = cursor.u32();
	const first = cursor.i32();
	const fitToWidth = cursor.u32();
	const fitToHeight = cursor.u32();
	if (page.fitToWidth !== undefined) {
		page.fitToWidth = fitToWidth;
		page.fitToHeight = fitToHeight;
	}
	const flags = cursor.u16();
	// Letter (1) is a size of its own unless the printer fields are flagged invalid (fNoPls), as
	// a pageSetup without paperSize in the XML format.
	if (paper > 1 || (paper === 1 && !(flags & 0x40))) page.paperSize = paper;
	if (scale && scale !== 100) page.scale = scale;
	if (flags & 0x80) page.firstPageNumber = first;
	if (!(flags & 0x40)) page.orientation = flags & 0x02 ? 'landscape' : 'portrait';
	if (flags & 0x01) page.pageOrder = 'overThenDown';
	sheet?.preserved.set(snapshotKey('pageSetup'), [
		el('pageSetup', {
			xmlns: NS.x,
			horizontalDpi,
			verticalDpi,
			copies: copies || undefined,
			paperSize: page.paperSize ?? 0,
			scale: page.scale,
			orientation: page.orientation,
			firstPageNumber: page.firstPageNumber,
			useFirstPageNumber: !!(flags & 0x80),
			pageOrder: page.pageOrder,
			fitToWidth,
			fitToHeight,
			blackAndWhite: !!(flags & 8),
			draft: !!(flags & 16),
			cellComments: flags & 32 ? (flags & 256 ? 'atEnd' : 'asDisplayed') : 'none',
			errors: ['displayed', 'blank', 'dash', 'NA'][(flags >> 9) & 3],
		}),
	]);
}

/** `BrtBeginHeaderFooter`: the flags, then the six header and footer strings. */
export function readHeaderFooter(cursor: Cursor, page: PageSetup): void {
	const flags = cursor.u16();
	if (flags & 0x01) page.differentOddEven = true;
	if (flags & 0x02) page.differentFirst = true;
	if (!(flags & 0x04)) page.scaleWithDoc = false;
	if (!(flags & 0x08)) page.alignWithMargins = false;
	const keys = [
		'header',
		'footer',
		'evenHeader',
		'evenFooter',
		'firstHeader',
		'firstFooter',
	] as const;
	for (const key of keys) {
		const text = cursor.nullableWide();
		if (text) page[key] = text;
	}
}
