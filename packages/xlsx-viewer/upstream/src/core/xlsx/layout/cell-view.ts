import { type CellRange } from '../address';
import { getCell } from '../cells';
import { displayFormula } from '../formula/reference-style';
import type {
	Alignment,
	Cell,
	CellStyle,
	CellValue,
	DifferentialStyle,
	Hyperlink,
	Workbook,
	Worksheet,
} from '../model';
import { isCellError } from '../model';
import { formatValue } from '../numfmt/index';
import type { NumberFormatLocale } from '../numfmt/locale';
import type { FormattedValue } from '../numfmt/types';
import { linkedDataCard, pictureView } from '../rich-values';
import { styleAt } from '../styles';
import {
	bordersView,
	cellFont,
	fillView,
	fontView,
	mergeBorder,
	mergeFont,
	richRunFont,
} from './style-view';
import type { SheetOverlayIndex } from './sheet-overlay-index';
import type { CellView, ConditionalFormatEvaluator, HAlignView } from './types';
import { sparklineViewAt } from './sparkline-data';
import { INDENT_PX_PER_LEVEL } from './units';

const contains = (r: CellRange, row: number, col: number): boolean =>
	row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col;

const styleIdForCell = (
	sheet: Worksheet,
	cell: Cell | undefined,
	row: number,
	col: number,
	overlay?: SheetOverlayIndex,
): number => {
	if (cell?.styleId !== undefined) return cell.styleId;
	if (cell) return 0;
	const rowStyle = sheet.rowInfo.get(row)?.styleId;
	if (rowStyle !== undefined) return rowStyle;
	if (overlay) return overlay.columnStyleId(col);
	const cols = sheet.columns;
	for (let i = 0; i < cols.length; i++) {
		const c = cols[i]!;
		if (col >= c.min && col <= c.max) return c.styleId ?? 0;
	}
	return 0;
};

/** The style id that applies to a cell: its own, else its row's, else its column's. */
export function effectiveStyleId(sheet: Worksheet, row: number, col: number): number {
	return styleIdForCell(sheet, getCell(sheet, row, col), row, col);
}

/** Excel's `General` horizontal alignment: numbers right, booleans and errors centred, text left. */
export function generalAlignment(value: CellValue): 'left' | 'center' | 'right' {
	if (typeof value === 'number') return 'right';
	if (typeof value === 'boolean' || isCellError(value)) return 'center';
	return 'left';
}

/** Converts `textRotation` (0-90 up, 91-180 down, 255 stacked) to degrees counter-clockwise. */
export function rotationDegrees(textRotation: number | undefined): {
	rotation: number;
	vertical: boolean;
} {
	if (textRotation === undefined || textRotation === 0) return { rotation: 0, vertical: false };
	if (textRotation === 255) return { rotation: 0, vertical: true };
	if (textRotation > 90 && textRotation <= 180)
		return { rotation: -(textRotation - 90), vertical: false };
	return { rotation: Math.max(-90, Math.min(90, textRotation)), vertical: false };
}

export interface CellViewOptions {
	/** Known merge membership from a render index; skips scanning all sheet merges. */
	merged?: boolean;
	/** Pixels per indent level (default 9, Excel's step with 11pt Calibri). */
	indentPx?: number;
	/** Prebuilt overlay index for this sheet (from `CellViewCache`), avoiding linear scans. */
	overlay?: SheetOverlayIndex;
	/** Calc print conventions and the unformatted value for width-dependent General. */
	calcPrint?: boolean;
	/** Apply Excel's printed error display without changing the underlying cell. */
	printErrors?: boolean;
	/** Table formatting under direct cell fills, borders and conditional formatting. */
	tableStyle?: DifferentialStyle;
	/** Regional settings for number formats (separators, short date, names); en-US when absent. */
	numberLocale?: NumberFormatLocale;
	/** Report where a number format repeats its fill character (`*x`), for a painter that measures text. */
	numberFill?: boolean;
}

function displayText(
	value: CellValue,
	style: CellStyle,
	numFmt: string,
	workbook: Workbook,
	sheet: Worksheet,
	calcPrint?: boolean,
	locale?: NumberFormatLocale,
	numberFill?: boolean,
	printErrors?: boolean,
): FormattedValue {
	if (value === null || value === '') return { text: '' };
	if (typeof value === 'number' && value === 0 && !sheet.view.showZeros) return { text: '' };
	if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' };
	if (isCellError(value)) {
		switch (printErrors ? sheet.pageSetup?.errors : undefined) {
			case 'blank':
				return { text: '' };
			case 'dash':
				return { text: '--' };
			case 'NA':
				return { text: '#N/A' };
			default:
				return { text: value.error };
		}
	}
	const code = numFmt || style.numFmt || 'General';
	return formatValue(value, code, {
		date1904: workbook.date1904,
		...(calcPrint && { calendar: 'calc' }),
		...((calcPrint || numberFill) && { includeFill: true }),
		...(locale && { locale }),
		...(code === style.declaredNumFmt && { declared: true }),
	});
}

/**
 * Everything the grid needs to paint one cell: display text, resolved font, fill, borders,
 * alignment and conditional-format decorations. DOM-free; text is never measured here.
 */
export function cellView(
	workbook: Workbook,
	sheetIndex: number,
	row: number,
	col: number,
	cf?: ConditionalFormatEvaluator,
	options: CellViewOptions = {},
): CellView {
	const sheet = workbook.sheets[sheetIndex];
	if (!sheet) throw new RangeError(`No sheet at index ${sheetIndex}`);
	const overlay = options.overlay;
	const cell = getCell(sheet, row, col);
	const value: CellValue = cell?.value ?? null;
	const style = styleAt(workbook, styleIdForCell(sheet, cell, row, col, overlay));
	const conditional = cf?.at(row, col);
	const dxf = conditional?.style;
	const baseFont = workbook.styles[0]?.font ?? {};
	const tableStyle = options.tableStyle;
	// A table's font shows on cells that keep the workbook's default font, as in Excel.
	const fontWithTable =
		tableStyle?.font &&
		(style.font === baseFont || JSON.stringify(style.font) === JSON.stringify(baseFont))
			? mergeFont(style.font, tableStyle.font)
			: style.font;

	const font = mergeFont(cellFont(fontWithTable, baseFont), dxf?.font);
	// Show Formulas mode (Ctrl+`): formula cells show their text, left aligned, unformatted.
	const formulaText =
		sheet.view.showFormulas && cell?.formula !== undefined
			? displayFormula(workbook, cell.formula, row, col)
			: undefined;
	const numFmt =
		dxf?.numFmt ?? (style.numFmt === 'General' ? tableStyle?.numFmt : undefined) ?? style.numFmt;
	const next =
		options.calcPrint && typeof value === 'boolean' ? getCell(sheet, row, col + 1) : undefined;
	// On fixed-height rows, Calc skips measuring cells with occupied neighbours. A logical
	// result in one of those cells still has its stored number format when print reads it.
	const useNumericLogical =
		options.calcPrint &&
		typeof value === 'boolean' &&
		(numFmt.trim().toLowerCase() !== 'general' ||
			(sheet.rowInfo.get(row)?.customHeight &&
				next &&
				(next.formula !== undefined || next.value !== null)));
	const displayValue = useNumericLogical ? Number(value) : value;
	const shown =
		formulaText !== undefined
			? { text: formulaText }
			: displayText(
					displayValue,
					style,
					numFmt,
					workbook,
					sheet,
					options.calcPrint,
					options.numberLocale,
					options.numberFill,
					options.printErrors,
				);
	const fontViewResolved = fontView(font, workbook.theme);
	if (shown.color) fontViewResolved.color = shown.color;

	const alignment: Alignment | undefined = style.alignment;
	const horizontal = alignment?.horizontal ?? 'general';
	const hAlign: HAlignView =
		horizontal !== 'general'
			? horizontal
			: formulaText !== undefined
				? 'left'
				: options.calcPrint && (typeof value === 'boolean' || isCellError(value))
					? 'right'
					: generalAlignment(value);
	const { rotation, vertical } = rotationDegrees(alignment?.textRotation);
	const wrap = alignment?.wrapText === true || hAlign === 'justify' || hAlign === 'distributed';
	// Calc flattens formula results and rich text when the cell is printed without Wrap.
	if (
		options.calcPrint &&
		formulaText === undefined &&
		(cell?.formula !== undefined || cell?.richText?.length) &&
		typeof value === 'string' &&
		!wrap &&
		!vertical
	)
		shown.text = shown.text.replace(/[\r\n]+/gu, '');
	const shrink = alignment?.shrinkToFit === true && !wrap;
	const indentable = hAlign === 'left' || hAlign === 'right' || hAlign === 'distributed';

	let fill = dxf?.fill ? fillView(dxf.fill, workbook.theme, true) : undefined;
	if (!fill) fill = fillView(style.fill, workbook.theme);
	if (!fill && tableStyle?.fill) fill = fillView(tableStyle.fill, workbook.theme, true);
	if (conditional?.colorScale && !dxf?.fill) fill = { background: conditional.colorScale };

	const canOverflow =
		(formulaText !== undefined || (typeof value === 'string' && value !== '')) &&
		!wrap &&
		!shrink &&
		rotation === 0 &&
		!vertical &&
		hAlign !== 'fill';
	let isMerged = false;
	if (canOverflow) {
		if (options.merged !== undefined) isMerged = options.merged;
		else if (overlay) isMerged = overlay.isMerged(row, col);
		else {
			const merges = sheet.merges;
			for (let i = 0; i < merges.length; i++) {
				if (contains(merges[i]!, row, col)) {
					isMerged = true;
					break;
				}
			}
		}
	}

	let hasComment = false;
	if (overlay) {
		hasComment = overlay.hasComment(row, col);
	} else if (sheet.comments.length) {
		const comments = sheet.comments;
		for (let i = 0; i < comments.length; i++) {
			const addr = comments[i]!.address;
			if (addr.row === row && addr.col === col) {
				hasComment = true;
				break;
			}
		}
	}

	let validationList = false;
	if (overlay) {
		validationList = overlay.hasListValidation(row, col);
	} else if (sheet.dataValidations.length) {
		const dvs = sheet.dataValidations;
		outer: for (let i = 0; i < dvs.length; i++) {
			const dv = dvs[i]!;
			if (dv.type !== 'list' || dv.showDropDown === false) continue;
			for (let j = 0; j < dv.ranges.length; j++) {
				if (contains(dv.ranges[j]!, row, col)) {
					validationList = true;
					break outer;
				}
			}
		}
	}

	const b = tableStyle?.border ? mergeBorder(tableStyle.border, style.border) : style.border;
	const hasBorders = !!dxf?.border || !!(b.left || b.right || b.top || b.bottom || b.diagonal);
	const isNumber = typeof displayValue === 'number' && formulaText === undefined;
	const view: CellView = {
		text: conditional?.hideValue ? '' : shown.text,
		font: fontViewResolved,
		borders: hasBorders
			? bordersView(mergeBorder(b, dxf?.border), workbook.theme, options.calcPrint)
			: {},
		hAlign,
		vAlign: alignment?.vertical ?? 'bottom',
		wrap,
		shrink,
		indentPx: indentable ? (alignment?.indent ?? 0) * (options.indentPx ?? INDENT_PX_PER_LEVEL) : 0,
		rotation,
		isNumber,
		...(shown.fill && { numberFill: shown.fill }),
		// Excel shows a number under the Text format (`@`) as General.
		...(typeof value === 'number' &&
		isNumber &&
		(!numFmt || numFmt === '@' || numFmt.toLowerCase() === 'general')
			? {
					generalValue: value,
					...(options.numberLocale &&
						options.numberLocale.decimal !== '.' && {
							generalDecimal: options.numberLocale.decimal,
						}),
				}
			: {}),
		overflow: canOverflow && !isMerged,
		hasComment,
		hasHyperlink: false,
		validationList,
		isError: isCellError(value) && formulaText === undefined,
	};
	if (
		cell &&
		formulaText === undefined &&
		!conditional?.hideValue &&
		(cell.inCellPicture || cell.valueMetadata !== undefined || isCellError(value))
	) {
		const picture = pictureView(workbook, cell);
		const linkedData = linkedDataCard(workbook, cell);
		if (picture || linkedData) {
			view.text = linkedData?.text ?? '';
			view.isError = false;
			view.overflow = false;
		}
		if (picture) view.picture = picture;
		if (linkedData) view.linkedData = linkedData;
	}
	if (vertical) view.verticalText = true;
	if (fill) view.fill = fill;
	if (conditional?.dataBar) view.dataBar = conditional.dataBar;
	if (conditional?.icon) view.icon = conditional.icon;
	if (sheet.preserved.has('extLst')) {
		const sparkline = sparklineViewAt(
			workbook,
			sheetIndex,
			row,
			col,
			overlay?.sparklineGroups,
			options.calcPrint,
		);
		if (sparkline) view.sparkline = sparkline;
	}

	let link: Hyperlink | undefined;
	if (overlay) {
		link = overlay.hyperlinkAt(row, col);
	} else if (sheet.hyperlinks.length) {
		const links = sheet.hyperlinks;
		for (let i = 0; i < links.length; i++) {
			if (contains(links[i]!.range, row, col)) {
				link = links[i];
				break;
			}
		}
	}
	if (link) {
		view.hasHyperlink = true;
		const title = link.tooltip ?? link.target ?? link.location;
		if (title) view.title = title;
	}

	if (cell?.richText?.length && typeof value === 'string' && !conditional?.hideValue) {
		view.rich = cell.richText.map((run) => {
			// Excel and Calc read an explicit run font as a complete font from workbook defaults.
			const runFont = richRunFont(run.font, font, baseFont);
			return { text: run.text, font: fontView(mergeFont(runFont, dxf?.font), workbook.theme) };
		});
	}
	return view;
}
