// Automatic row height: the tallest line stack of a row's cells, like Excel's AutoFit.
import { isCellError, type Cell, type CellValue, type Workbook } from '../model';
import { displayFormula } from '../formula/reference-style';
import { formatValue } from '../numfmt/index';
import { linkedDataCard, pictureView } from '../rich-values';
import { styleAt } from '../styles';
import type { MeasureText } from './autofit';
import { generalAlignment } from './cell-view';
import { MergeSweep } from './merge-sweep';
import { createColumnWidths } from './metrics';
import { lineHeightPoints } from './row-line-height';
import { cellFont, fontFamilyName, fontView, richRunFont } from './style-view';
import type { FontView } from './types';
import { COLUMN_PADDING_PX, DEFAULT_MAX_DIGIT_WIDTH, INDENT_PX_PER_LEVEL } from './units';
import { indentUnit, screenWrap, type PrintWrap, type ScreenWrap } from './wrap-fit';

export { lineHeightPoints } from './row-line-height';

/** How many lines `text` wraps into within `width` px (word wrap, explicit line breaks kept). */
export function wrappedLineCount(
	text: string,
	width: number,
	measure: (text: string) => number,
): number {
	let lines = 0;
	for (const paragraph of text.split(/\r?\n/)) {
		lines++;
		if (width <= 0) continue;
		let current = '';
		for (const word of paragraph.split(/(\s+)/)) {
			if (word === '') continue;
			const next = current + word;
			if (current.trim() === '' || measure(next) <= width) current = next;
			else {
				lines++;
				current = word.trimStart();
			}
			// A single word wider than the cell breaks by character.
			while (current.length > 1 && measure(current) > width) {
				let fit = 1;
				while (fit < current.length && measure(current.slice(0, fit + 1)) <= width) fit++;
				current = current.slice(fit);
				lines++;
			}
		}
	}
	return lines;
}

/**
 * The height in points that fits every cell of `row`, as Excel's row AutoFit computes it:
 * the largest font's line height, times the wrapped line count for cells with wrap text
 * (Excel's screen wrap rule, see {@link fitRowHeights}). Cells inside merges are ignored,
 * as Excel does. A row without text gets the sheet's default height. Line heights follow the
 * font's family, face and size ({@link lineHeightPoints}).
 */
export function autoFitRowHeight(
	workbook: Workbook,
	sheetIndex: number,
	row: number,
	measure: MeasureText,
): number {
	return fitRowHeights(workbook, sheetIndex, [row], measure).get(row) ?? 15;
}

interface FitStyleInfo {
	readonly wrap: boolean;
	readonly sizePt: number;
	/** One line of the cell's font on screen. */
	readonly screenLine: number;
	/** One line of the cell's font where the row is laid out (the printer when printing). */
	readonly lineHeight: number;
	readonly numFmt: string;
	readonly plainFmt: boolean;
	readonly horizontal: string;
	readonly indent: number;
	readonly baseFont: ReturnType<typeof cellFont>;
	fontView?: FontView;
	wrapRule?: ScreenWrap;
}

function cellTextForFit(
	workbook: Workbook,
	cell: Cell,
	numFmt: string,
	formulaText: string | undefined,
	showZeros: boolean,
	fmtOpts: { date1904: boolean },
): string {
	if (formulaText !== undefined) return formulaText;
	const value: CellValue = cell.value;
	if (cell.inCellPicture || cell.valueMetadata !== undefined || isCellError(value)) {
		const picture = pictureView(workbook, cell);
		const linked = linkedDataCard(workbook, cell);
		if (picture || linked) return linked?.text ?? '';
	}
	if (value === null || value === '') return '';
	if (typeof value === 'number' && value === 0 && !showZeros) return '';
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	if (isCellError(value)) return value.error;
	return formatValue(value, numFmt, fmtOpts).text;
}

/**
 * {@link autoFitRowHeight} for many rows of one sheet at once (a missing sheet gives an empty
 * map). The column widths and the merges are read once for all of `rows`, so the cost follows
 * the cells of those rows, not the size of the sheet.
 *
 * Wrapped text is counted in lines with Excel's screen wrap rule ({@link screenWrap}: the font's
 * whole-pixel advances against the column less a margin that grows with the text and three of the
 * Normal font's spaces per indent level), and never in
 * fewer lines than `measure` breaks it into within the width the text is painted in, so a row
 * always holds the lines drawn in it, whatever face draws them.
 */
export function fitRowHeights(
	workbook: Workbook,
	sheetIndex: number,
	rows: Iterable<number>,
	measure: MeasureText,
	print?: {
		/** The screen width of a column in pixels, which Excel's wrap rule is applied to. */
		columnWidth: (col: number) => number;
		/** The Normal font's maximum digit width on screen (default 7, Calibri 11). */
		mdw?: number;
		/**
		 * The width wrapped text with `indent` levels is painted in and the measure it is broken
		 * with (default: the column less the cell padding and indent, and `measure`).
		 */
		paintWrap?: (col: number, font: FontView, indent: number, rich: boolean) => PrintWrap;
		/** Counts lines with `measure` alone within the paint width, without Excel's rule (Calc). */
		measureOnly?: boolean;
		wrappedHeight?: (row: number, sizePt: number, lines: number, font: FontView) => number;
		/** The printed height of one line in a cell's font, when it differs from the screen. */
		lineHeight?: (sizePt: number, font: FontView) => number | undefined;
		literalLineBreaks?: boolean;
	},
): Map<number, number> {
	const heights = new Map<number, number>();
	const sheet = workbook.sheets[sheetIndex];
	if (!sheet) return heights;
	const filled: number[] = [];
	const seen = new Set<number>();
	for (const row of rows) {
		if (seen.has(row)) continue;
		seen.add(row);
		if (sheet.rows.get(row)?.size) filled.push(row);
		else heights.set(row, sheet.defaultRowHeight);
	}
	// The sweep visits the rows top to bottom and holds only the merges covering the current one.
	filled.sort((a, b) => a - b);
	const merges = new MergeSweep(sheet.merges);
	const showFormulas = sheet.view.showFormulas === true;
	const showZeros = sheet.view.showZeros;
	const fmtOpts = { date1904: workbook.date1904 };
	const defaultFont = workbook.styles[0]?.font ?? {};
	const styleCache = new Map<number, FitStyleInfo>();
	const styleInfo = (styleId: number): FitStyleInfo => {
		let info = styleCache.get(styleId);
		if (!info) {
			const style = styleAt(workbook, styleId);
			const baseFont = cellFont(style.font, defaultFont);
			const sizePt = baseFont.size && baseFont.size > 0 ? baseFont.size : 11;
			const alignment = style.alignment;
			const horizontal = alignment?.horizontal ?? 'general';
			const wrap =
				alignment?.wrapText === true || horizontal === 'justify' || horizontal === 'distributed';
			const numFmt = style.numFmt || 'General';
			const view = print?.lineHeight ? fontView(baseFont, workbook.theme) : undefined;
			const family = fontFamilyName(baseFont, workbook.theme);
			const screenLine = lineHeightPoints(sizePt, family, baseFont);
			info = {
				wrap,
				sizePt,
				screenLine,
				lineHeight: (view && print?.lineHeight?.(sizePt, view)) ?? screenLine,
				numFmt,
				plainFmt: numFmt === 'General' || numFmt === '@',
				horizontal,
				indent: alignment?.indent ?? 0,
				baseFont,
				...(view && { fontView: view }),
			};
			styleCache.set(styleId, info);
		}
		return info;
	};
	// Only wrapped text needs the column widths, so they are read on first use.
	let colWidth = print?.columnWidth;
	const mdw = print?.mdw ?? DEFAULT_MAX_DIGIT_WIDTH;
	// Excel indents by three spaces of the Normal font per level.
	let screenIndent: number | undefined;
	const indentPixels = (levels: number) =>
		levels *
		(screenIndent ??= indentUnit(
			fontView(cellFont(defaultFont, defaultFont), workbook.theme),
			measure,
			'screen',
		));
	for (const row of filled) {
		merges.moveTo(row);
		let tallest = 0;
		const rowCells = sheet.rows.get(row);
		if (rowCells) {
			for (const [col, cell] of rowCells) {
				const cover = merges.at(col);
				if (cover.spanned) continue;
				const info = styleInfo(cell.styleId ?? 0);
				const formula = showFormulas ? cell.formula : undefined;
				const value = cell.value;
				const literalLines =
					print?.literalLineBreaks &&
					cell.formula === undefined &&
					!cell.richText?.length &&
					typeof value === 'string'
						? value.split(/\r\n|\r|\n/u).length
						: 1;
				// Fast path: non-wrapped, non-richText cell without rich values.
				if (!info.wrap && !cell.richText?.length && literalLines === 1) {
					if (formula === undefined) {
						if (cell.inCellPicture || cell.valueMetadata !== undefined || isCellError(value)) {
							const picture = pictureView(workbook, cell);
							const linked = linkedDataCard(workbook, cell);
							if (picture || linked) {
								if (!linked?.text) continue;
							}
						} else {
							if (value === null || value === '') continue;
							if (typeof value === 'number' && value === 0 && !showZeros) continue;
							if (
								!info.plainFmt &&
								typeof value !== 'boolean' &&
								!formatValue(value, info.numFmt, fmtOpts).text
							)
								continue;
						}
					}
					if (info.lineHeight > tallest) tallest = info.lineHeight;
					continue;
				}
				const formulaText =
					formula !== undefined ? displayFormula(workbook, formula, row, col) : undefined;
				const text = cellTextForFit(workbook, cell, info.numFmt, formulaText, showZeros, fmtOpts);
				if (!text) continue;
				let sizePt = info.sizePt;
				let lineHeight = info.lineHeight;
				if (cell.richText?.length && typeof value === 'string') {
					sizePt = 0;
					lineHeight = 0;
					for (const run of cell.richText) {
						const merged = richRunFont(run.font, info.baseFont, defaultFont);
						const pt = merged.size && merged.size > 0 ? merged.size : 11;
						if (pt > sizePt) sizePt = pt;
						const runLine = lineHeightPoints(pt, fontFamilyName(merged, workbook.theme), merged);
						if (runLine > lineHeight) lineHeight = runLine;
					}
					// The cell's own line (printed, when printing) stands when no run needs more.
					if (sizePt === info.sizePt && lineHeight <= info.screenLine) lineHeight = info.lineHeight;
				}
				let lines = literalLines;
				if (info.wrap) {
					colWidth ??= createColumnWidths(sheet, { zoom: 100 });
					const hAlign =
						info.horizontal !== 'general'
							? info.horizontal
							: formulaText !== undefined
								? 'left'
								: generalAlignment(value);
					const indentable = hAlign === 'left' || hAlign === 'right' || hAlign === 'distributed';
					const indent = indentable ? info.indent : 0;
					const column = colWidth(col);
					const fv = (info.fontView ??= fontView(info.baseFont, workbook.theme));
					const paint = print?.paintWrap?.(col, fv, indent, !!cell.richText?.length) ?? {
						width: column - COLUMN_PADDING_PX - 1 - indent * INDENT_PX_PER_LEVEL,
						measure: (t: string) => measure(t, fv),
					};
					lines = wrappedLineCount(text, paint.width, paint.measure);
					if (!print?.measureOnly) {
						const rule = (info.wrapRule ??= screenWrap(fv, measure, mdw));
						const room = rule.room(column - (indent && indentPixels(indent)));
						lines = Math.max(lines, wrappedLineCount(text, room, rule.extent));
					}
				}
				const height =
					lines > 1 && print?.wrappedHeight
						? print.wrappedHeight(
								row,
								sizePt,
								lines,
								(info.fontView ??= fontView(info.baseFont, workbook.theme)),
							)
						: lines * lineHeight;
				if (height > tallest) tallest = height;
			}
		}
		heights.set(row, tallest > 0 ? tallest : sheet.defaultRowHeight);
	}
	return heights;
}

/** A font-size based text measure (px) for when no real text measurement is available. */
export const approximateMeasure: MeasureText = (text, font) =>
	text.length * font.sizePx * (font.bold ? 0.58 : 0.53);
