import type { CellRange } from '../address';
import { isCellError, type CellValue, type Font, type Workbook, type Worksheet } from '../model';
import { displayFormula } from '../formula/reference-style';
import { formatValue } from '../numfmt/index';
import { linkedDataCard, pictureView } from '../rich-values';
import { styleAt } from '../styles';
import { generalAlignment } from './cell-view';
import { cellFont, fontView, richRunFont } from './style-view';
import type { FontView } from './types';
import {
	COLUMN_PADDING_PX,
	DEFAULT_MAX_DIGIT_WIDTH,
	INDENT_PX_PER_LEVEL,
	defaultColumnPixels,
	pixelsToColumnWidth,
} from './units';

/** Measures `text` in `font`, in CSS pixels at 100% zoom (injected: canvas, DOM or a font table). */
export type MeasureText = (text: string, font: FontView) => number;

interface ColStyleInfo {
	readonly numFmt: string;
	readonly plainFmt: boolean;
	readonly horizontal: string;
	readonly indent: number;
	readonly baseFont: Font;
	readonly fontView: FontView;
}

interface MergedRows {
	start: number;
	through: number;
}

const NO_MERGED_ROWS: readonly MergedRows[] = [];

/** Each start records the farthest row reached by any merge starting there or earlier. */
function mergedRowsInColumn(merges: readonly CellRange[], col: number): MergedRows[] | undefined {
	let rows: MergedRows[] | undefined;
	for (const { start, end } of merges) {
		if (start.col !== end.col && col >= start.col && col <= end.col && start.row <= end.row)
			(rows ??= []).push({ start: start.row, through: end.row });
	}
	if (!rows || rows.length === 1) return rows;
	rows.sort((a, b) => a.start - b.start);
	let through = -Infinity;
	for (const span of rows) {
		through = Math.max(through, span.through);
		span.through = through;
	}
	return rows;
}

function isMergedRow(merges: readonly MergedRows[], row: number): boolean {
	let lo = 0;
	let hi = merges.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (merges[mid]!.start <= row) lo = mid + 1;
		else hi = mid;
	}
	const span = merges[lo - 1];
	return span !== undefined && row <= span.through;
}

/**
 * The file width (as `ColumnInfo.width`) that fits every cell in column `col`, like Excel's
 * AutoFit: the widest display text plus the 5 px cell padding and the 1 px gridline. Cells inside merges spanning several
 * columns are ignored, as Excel does; multi-line text uses its longest line. A column without
 * text gets the sheet's default width.
 */
export function autoFitColumnWidth(
	sheet: Worksheet | number,
	workbook: Workbook,
	col: number,
	measure: MeasureText,
	mdw = DEFAULT_MAX_DIGIT_WIDTH,
): number {
	const sheetIndex = typeof sheet === 'number' ? sheet : workbook.sheets.indexOf(sheet);
	const ws = workbook.sheets[sheetIndex];
	if (!ws) return pixelsToColumnWidth(defaultColumnPixels(undefined, mdw), mdw);
	const colMerges =
		(ws.merges.length ? mergedRowsInColumn(ws.merges, col) : undefined) ?? NO_MERGED_ROWS;
	const showFormulas = ws.view.showFormulas === true;
	const showZeros = ws.view.showZeros;
	const fmtOpts = { date1904: workbook.date1904 };
	const defaultFont = workbook.styles[0]?.font ?? {};
	const styleCache = new Map<number, ColStyleInfo>();
	const styleInfo = (styleId: number): ColStyleInfo => {
		let info = styleCache.get(styleId);
		if (!info) {
			const style = styleAt(workbook, styleId);
			const baseFont = cellFont(style.font, defaultFont);
			const alignment = style.alignment;
			const numFmt = style.numFmt || 'General';
			info = {
				numFmt,
				plainFmt: numFmt === 'General' || numFmt === '@',
				horizontal: alignment?.horizontal ?? 'general',
				indent: alignment?.indent ?? 0,
				baseFont,
				fontView: fontView(baseFont, workbook.theme),
			};
			styleCache.set(styleId, info);
		}
		return info;
	};
	let widest = 0;
	for (const [row, cells] of ws.rows) {
		const cell = cells.get(col);
		if (!cell) continue;
		if (colMerges.length && isMergedRow(colMerges, row)) continue;
		const info = styleInfo(cell.styleId ?? 0);
		const value: CellValue = cell.value;
		const formulaText =
			showFormulas && cell.formula !== undefined
				? displayFormula(workbook, cell.formula, row, col)
				: undefined;
		let text: string;
		if (formulaText !== undefined) {
			text = formulaText;
		} else if (cell.inCellPicture || cell.valueMetadata !== undefined || isCellError(value)) {
			const picture = pictureView(workbook, cell);
			const linked = linkedDataCard(workbook, cell);
			if (picture || linked) text = linked?.text ?? '';
			else text = isCellError(value) ? value.error : '';
		} else if (value === null || value === '') {
			continue;
		} else if (typeof value === 'number') {
			if (value === 0 && !showZeros) continue;
			text = formatValue(value, info.numFmt, fmtOpts).text;
		} else if (typeof value === 'boolean') {
			text = value ? 'TRUE' : 'FALSE';
		} else {
			text = info.plainFmt ? value : formatValue(value, info.numFmt, fmtOpts).text;
		}
		if (!text) continue;
		let width = 0;
		if (cell.richText?.length && typeof value === 'string') {
			for (const run of cell.richText) {
				const fv = run.font
					? fontView(richRunFont(run.font, info.baseFont, defaultFont), workbook.theme)
					: info.fontView;
				width += measure(run.text, fv);
			}
		} else if (text.includes('\n')) {
			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				const w = measure(lines[i]!, info.fontView);
				if (w > width) width = w;
			}
		} else {
			width = measure(text, info.fontView);
		}
		const hAlign =
			info.horizontal !== 'general'
				? info.horizontal
				: formulaText !== undefined
					? 'left'
					: generalAlignment(value);
		const indentable = hAlign === 'left' || hAlign === 'right' || hAlign === 'distributed';
		const total = width + (indentable ? info.indent * INDENT_PX_PER_LEVEL : 0);
		if (total > widest) widest = total;
	}
	if (widest <= 0)
		return ws.defaultColWidth ?? pixelsToColumnWidth(defaultColumnPixels(undefined, mdw), mdw);
	return pixelsToColumnWidth(Math.ceil(widest) + COLUMN_PADDING_PX + 1, mdw);
}
