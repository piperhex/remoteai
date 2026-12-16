import { staticPdfText, type PdfFontSet } from '../../pdf/write';
import { isEastAsianLetter } from '../../text/east-asian';
import { TWIPS_PER_INCH, TWIPS_PER_POINT } from '../../units/constants';
import { rangeContains } from '../address';
import { createPrintGridMetrics, type GridMetrics } from '../layout/metrics';
import { fitRowHeights } from '../layout/row-autofit';
import { cellFont, fontFamilyName } from '../layout/style-view';
import type { FontView } from '../layout/types';
import type { PrintWrap } from '../layout/wrap-fit';
import {
	columnWidthToPixels,
	defaultColumnPixels,
	COLUMN_PADDING_PX,
	DEFAULT_MAX_DIGIT_WIDTH,
} from '../layout/units';
import type { Font, Workbook, Worksheet } from '../model';
import { hasImplicitDefaultRowHeight } from '../read/worksheet';
import { styleAt } from '../styles';
import { CALC_CELL_PADDING, CALC_PRINT_UNIT } from './calc-print';
import { fontFittedRowInfo, standardRowPoints } from './print-font-rows';
import { printAutomaticRowPoints, printLinePoints } from './print-line-height';
import { pdfMeasure, printedWrap, printIndentUnit } from './print-wrap';

interface PdfGridMetrics extends GridMetrics {
	printRowHeight?: (row: number) => number;
	printColWidth?: (col: number) => number;
}

const DIGITS = '0123456789';
const SCREEN_DPI = 96;
const PRINT_DPI = 600;

// Regular-face digit advances observed in the fonts embedded by Excel's native PDF export.
const STANDARD_DIGIT_ADVANCE = new Map([
	['calibri', 1038 / 2048],
	['aptos narrow', 1038 / 2048],
	['arial', 1139 / 2048],
]);

function digitAdvance(font: Font, family: string, fonts: PdfFontSet): number | undefined {
	const supplied = fonts.fonts.find(
		(face) =>
			face.family.trim().toLowerCase() === family &&
			face.bold === !!font.bold &&
			face.italic === !!font.italic &&
			face.covers(DIGITS),
	);
	return supplied
		? Math.max(...Array.from(DIGITS, (digit) => supplied.width(digit)))
		: font.bold || font.italic
			? undefined
			: STANDARD_DIGIT_ADVANCE.get(family);
}

/**
 * Maximum digit widths, in 600 dpi units, that Excel measures on its print device where the
 * hinted width differs from the outline rounded up: Arial 10 digits are 46.35 units wide in the
 * outline and print 46 wide (64 px default columns print 50.6 pt wide, nine on a 460 pt line).
 * Calibri 10 digits (42.23 units) print 42 wide, so a 105 px column prints 75.6 pt.
 */
const PRINT_DIGIT_UNITS = new Map([
	['arial 8', 37],
	['arial 10', 46],
	['calibri 9', 38],
	['calibri 10', 42],
	['calibri 16', 67],
]);

function digitWidths(font: Font, family: string, fonts: PdfFontSet) {
	const size = font.size ?? 11;
	const points = (digitAdvance(font, family, fonts) ?? 0) * size;
	if (!Number.isFinite(points) || points <= 0)
		return { screen: DEFAULT_MAX_DIGIT_WIDTH, print: DEFAULT_MAX_DIGIT_WIDTH };
	const measured =
		font.bold || font.italic ? undefined : PRINT_DIGIT_UNITS.get(`${family} ${size}`);
	return {
		screen: Math.max(1, Math.round((points * SCREEN_DPI) / 72)),
		print: (measured ?? Math.ceil((points * PRINT_DPI) / 72)) * (SCREEN_DPI / PRINT_DPI),
	};
}

const CALC_DIGIT_ADVANCE = new Map([
	['calibri', 5.663 / 11],
	['arial narrow', 5.146 / 11],
	['arial', 5.55 / 10],
]);

function calcGridMetrics(
	sheet: Worksheet,
	font: Font,
	family: string,
	fonts: PdfFontSet,
	calcAuthored: boolean,
	exactRows: ReadonlySet<number>,
	displayScale: number,
) {
	const face = fonts.has(family)
		? fonts.pick(family, !!font.bold, !!font.italic, DIGITS)
		: undefined;
	const name =
		face?.family.trim().toLowerCase() ?? (family === 'aptos narrow' ? 'arial narrow' : family);
	// Calc's import uses character widths measured by its reference device, in twips.
	const measured = !font.bold && !font.italic ? CALC_DIGIT_ADVANCE.get(name) : undefined;
	const advance = measured ?? digitAdvance(font, name, fonts) ?? 5.663 / 11;
	const digit = (advance * (font.size ?? 11) * 96) / 72;
	const suppliedAdvance =
		name === 'calibri' || name === 'arial narrow' ? digitAdvance(font, name, fonts) : undefined;
	// The reference device reports the digit advance in whole twips for authored widths.
	const explicitDigit =
		suppliedAdvance !== undefined
			? Math.floor(suppliedAdvance * (font.size ?? 11) * 20 + 1e-7) / 15
			: digit;
	const column = (width: number) => Math.max(0, Math.round(width * digit * 15) / 15);
	const authoredColumn = (width: number) =>
		Math.max(0, Math.round(width * explicitDigit * 15) / 15);
	const base = sheet.format?.baseColWidth;
	const displayPadding = (COLUMN_PADDING_PX * displayScale) / digit;
	// With no authored base, the default width already includes the reference screen's padding.
	const implicitWidth = 8.5 + (COLUMN_PADDING_PX * (displayScale - 1)) / digit;
	const defaultColumn =
		sheet.defaultColWidth && sheet.defaultColWidth > 0
			? authoredColumn(sheet.defaultColWidth)
			: base && base > 0
				? column(base + displayPadding)
				: name === 'arial'
					? column(8 + displayPadding)
					: column(implicitWidth);
	// The native Calc references retain twip heights on Calc-authored files. Imported
	// Excel heights follow Calc's integer screen-pixel compatibility layout.
	const row = (points: number, index?: number) => {
		if (!(points > 0)) return 0;
		return calcAuthored || (index !== undefined && exactRows.has(index))
			? Math.round(points * 20) / 15
			: Math.max(1, Math.floor((points * 96) / 72 + 1e-7));
	};
	// Without sheetFormatPr, Calc uses its standard default of 256 twips.
	const defaultRow = hasImplicitDefaultRowHeight(sheet) ? 256 / 15 : row(sheet.defaultRowHeight);
	// Calc truncates each row and column to whole hundredths of a millimeter when printing.
	const deviceUnits = (value: number): number =>
		Math.floor(value / CALC_PRINT_UNIT + 1e-9) * CALC_PRINT_UNIT;
	const metrics = createPrintGridMetrics(sheet, {
		defaultColumn,
		defaultRow: sheet.format?.zeroHeight ? 0 : defaultRow,
		column: authoredColumn,
		row,
	});
	return {
		...metrics,
		printRowHeight: (index: number) => deviceUnits(metrics.rowHeight(index)),
		printColWidth: (index: number) => deviceUnits(metrics.colWidth(index)),
	};
}

export function pdfGridMetrics(
	workbook: Workbook,
	sheetIndex: number,
	sheet: Worksheet,
	fonts: PdfFontSet,
	calcProfile = false,
	printTextAt?: (row: number, col: number) => string | undefined,
	displayScale = 1,
): PdfGridMetrics {
	const font = workbook.styles[0]?.font ?? {};
	const family = fontFamilyName(font, workbook.theme).trim().toLowerCase();
	const { size = 11, bold = false, italic = false } = font;
	const printed = (screen: number) => printAutomaticRowPoints(screen, family, size, bold, italic);
	let points = sheet.defaultRowHeight;
	if (!sheet.format?.customHeight) {
		// Excel recomputes the standard row when it opens the file, and prints it at its screen
		// pixels times the default font's device ratio (12.75 pt Arial 10 rows print 12.36 pt high).
		const standard = standardRowPoints(workbook, sheet, font);
		points = printed(standard) ?? standard;
	} else if (!calcProfile && workbook.format !== 'xlsb') {
		// An authored height prints at the same device ratio (15 pt Calibri 11 rows print 14.52 pt).
		// The authored default of an XLSB prints at its saved height: every row of a native XLSB set
		// to 30 pt prints 30 pt apart.
		points = printed(points) ?? points;
	}
	const digits = digitWidths(font, family, fonts);
	const columnScale = digits.print / digits.screen;
	const row = (pt: number) => (pt > 0 ? pt * (96 / 72) : 0);
	const calcAuthored = /^LibreOffice(?:Dev)?(?:[ /]|$)/iu.test(
		workbook.properties.application ?? '',
	);
	const exactRows = new Set<number>();
	const createMetrics = (model: Worksheet) =>
		calcProfile
			? calcGridMetrics(model, font, family, fonts, calcAuthored, exactRows, displayScale)
			: createPrintGridMetrics(model, {
					column: (width) => columnWidthToPixels(width, digits.screen) * columnScale,
					defaultColumn:
						defaultColumnPixels(model.defaultColWidth, digits.screen, model.format?.baseColWidth) *
						columnScale,
					row,
					defaultRow: row(points),
				});
	// Excel sizes a row without a saved height to its fonts when it opens the file, and prints an
	// authored row height at the device ratio of the default font.
	let fittedRows = calcProfile ? undefined : fontFittedRowInfo(workbook, sheet, font);
	if (!calcProfile)
		for (const [index, info] of fittedRows ?? sheet.rowInfo) {
			if (!info.customHeight || info.height === undefined) continue;
			const height = printed(info.height);
			if (height !== undefined && height !== info.height)
				(fittedRows ??= new Map(sheet.rowInfo)).set(index, { ...info, height });
		}
	const metrics = createMetrics(fittedRows ? { ...sheet, rowInfo: fittedRows } : sheet);
	const wrappingStyles = new Set<number>();
	for (const [i, style] of workbook.styles.entries()) {
		const a = style.alignment;
		if (a?.wrapText || a?.horizontal === 'justify' || a?.horizontal === 'distributed')
			wrappingStyles.add(i);
	}
	if ((!wrappingStyles.size && !calcProfile) || sheet.format?.customHeight) return metrics;
	const automaticRows: number[] = [];
	const flattenedRows = new Set<number>();
	// Excel remeasures an automatic row with wrapped text for the printer, even with a saved height.
	const savedRows = new Map<number, number>();
	// Calc remeasures wrapped text and cells covered by color scales on the display device.
	const remeasureDisplay = calcProfile && calcAuthored && displayScale !== 1;
	const scaledColorRanges = remeasureDisplay
		? sheet.conditionalFormats.flatMap(({ ranges, rules }) =>
				rules.some(({ type }) => type === 'colorScale') ? ranges : [],
			)
		: [];
	const displayDpi = SCREEN_DPI / displayScale;
	const displayPixelsPerPoint = displayDpi / 72;
	// The display device measures 1,000 twips to establish the row-sizing conversion.
	const displayPixelsPerTwip = Math.round((1000 * displayDpi) / TWIPS_PER_INCH) / 1000;
	const marginPixels = 2 * Math.floor(displayPixelsPerTwip * TWIPS_PER_POINT);
	const measureDisplayHeight = (
		{ family, bold, italic }: Pick<FontView, 'family' | 'bold' | 'italic'>,
		size: number,
		lines: number,
	): number | undefined => {
		const face = fonts.has(family) && fonts.pick(family, bold, italic, '')?.font;
		if (!face) return undefined;
		const em = (size * displayPixelsPerPoint) / face.unitsPerEm;
		const line = Math.round(face.ascent * em) + Math.round(-face.descent * em);
		return Math.floor((lines * line + marginPixels) / displayPixelsPerTwip) / TWIPS_PER_POINT;
	};
	let rowInfo = fittedRows;
	for (const [row, cells] of sheet.rows) {
		const info = sheet.rowInfo.get(row);
		const savedHeight = info?.height ?? sheet.defaultRowHeight;
		if (
			remeasureDisplay &&
			(scaledColorRanges.length || wrappingStyles.size) &&
			!info?.customHeight &&
			!info?.hidden
		) {
			let height = savedHeight;
			for (const [col, cell] of cells) {
				const styleId = cell.styleId ?? info?.styleId ?? 0;
				const wrappedText =
					typeof cell.value === 'string' && cell.value.length > 0 && wrappingStyles.has(styleId);
				const colorScale =
					typeof cell.value === 'number' &&
					scaledColorRanges.some((range) => rangeContains(range, { row, col }));
				if (!wrappedText && !colorScale) continue;
				const style = styleAt(workbook, styleId);
				const own = cellFont(style.font, font);
				const family = fontFamilyName(own, workbook.theme);
				const measured = measureDisplayHeight(
					{ family, bold: !!own.bold, italic: !!own.italic },
					own.size ?? 11,
					1,
				);
				if (measured !== undefined) height = Math.max(height, measured);
			}
			if (height > savedHeight) {
				(rowInfo ??= new Map(sheet.rowInfo)).set(row, { ...info, height });
				exactRows.add(row);
			}
		}
		if (calcProfile && !calcAuthored && !info?.customHeight && !info?.hidden) {
			let height = sheet.defaultRowHeight;
			for (const [col, cell] of cells) {
				const text = printTextAt?.(row, col) ?? cell.value;
				if (text === null || text === '') continue;
				const style = styleAt(workbook, cell.styleId ?? info?.styleId);
				const wrapped = wrappingStyles.has(cell.styleId ?? info?.styleId ?? 0);
				const lines =
					typeof text === 'string' && (wrapped || cell.formula === undefined)
						? text.split(/\r\n|\r|\n/u)
						: [];
				if (style.alignment?.textRotation || cell.richText?.length) {
					height = 0;
					break;
				}
				const own = cellFont(style.font, font);
				const size = own.size ?? 11;
				// Calc's standard text row uses 118% of the font height, plus the cell's
				// two one-point insets and minus the default row margin adjustment (23 twips).
				const family = fontFamilyName(own, workbook.theme);
				const bold = !!own.bold;
				const italic = !!own.italic;
				if (wrapped && lines.length) {
					const merge = sheet.merges.find(({ start }) => start.row === row && start.col === col);
					const width =
						metrics.colLeft((merge?.end.col ?? col) + 1) -
						metrics.colLeft(col) -
						2 * CALC_CELL_PADDING;
					if (
						lines.some(
							(text) =>
								staticPdfText(text, { family, size: size / 0.75, bold, italic }, fonts).width >
								width,
						)
					) {
						height = 0;
						break;
					}
				}
				if (lines.length < 2) {
					const character =
						typeof text === 'string' && fonts.size ? [...text].find(isEastAsianLetter) : undefined;
					const face = character ? fonts.pick(family, bold, italic, character)?.font : undefined;
					const fallbackHeight = face
						? (size * (face.ascent - face.descent)) / face.unitsPerEm + 1.9
						: 0;
					height = Math.max(
						height,
						fallbackHeight,
						(Math.floor(size * 20 * 1.18 + 1e-7) + 17) / 20,
					);
					continue;
				}
				height = Math.max(
					height,
					measureDisplayHeight({ family, bold, italic }, size, lines.length) ??
						lines.length * size + 2,
				);
			}
			if (height && height !== savedHeight) {
				(rowInfo ??= new Map(sheet.rowInfo)).set(row, { ...info, height });
				if (height > sheet.defaultRowHeight) exactRows.add(row);
			}
		}
		if (info?.hidden || info?.customHeight) continue;
		if (calcProfile && info?.height !== undefined && info.height > sheet.defaultRowHeight) {
			for (const cell of cells.values()) {
				if (
					cell.richText?.length &&
					typeof cell.value === 'string' &&
					/[\r\n]/u.test(cell.value) &&
					!wrappingStyles.has(cell.styleId ?? 0)
				) {
					automaticRows.push(row);
					flattenedRows.add(row);
					break;
				}
			}
		}
		if ((calcProfile && info?.height !== undefined) || exactRows.has(row)) continue;
		for (const cell of cells.values()) {
			const literalBreak =
				calcProfile &&
				cell.formula === undefined &&
				!cell.richText?.length &&
				typeof cell.value === 'string' &&
				/[\r\n]/u.test(cell.value);
			if (literalBreak || (cell.value !== null && wrappingStyles.has(cell.styleId ?? 0))) {
				automaticRows.push(row);
				if (info?.height !== undefined) savedRows.set(row, info.height);
				break;
			}
		}
	}
	if (!automaticRows.length)
		return rowInfo && rowInfo !== fittedRows ? createMetrics({ ...sheet, rowInfo }) : metrics;
	const measuredRows = new Set<number>();
	// Excel prints a remeasured row at its screen pixels times the device ratio of the default font,
	// as a whole: four 17 px lines of Arial 10 in a Calibri 11 sheet print 411 units (49.32 pt), not
	// four lines of a printed line height. Rows of a sheet whose default font is not measured keep
	// the printed line heights of their own fonts.
	const wholeRowPrint = !calcProfile && printed(15) !== undefined;
	// Excel keeps the line count it found on the screen column and prints that many lines at the
	// printer's line height; the painter still breaks the text for the wider printed column, so a
	// row can print two lines high around one line of text (#752). The line count follows Excel's
	// screen wrap rule, and is never less than the lines the faces that paint the text break into
	// within the printed column, so a substituted face does not draw more lines than its row holds.
	const measure = pdfMeasure(fonts);
	const wraps = new Map<string, PrintWrap>();
	let indentPixels: number | undefined;
	const fitted = fitRowHeights(workbook, sheetIndex, automaticRows, measure, {
		columnWidth: calcProfile
			? metrics.colWidth
			: (col: number) => metrics.colWidth(col) / Math.max(1, columnScale),
		...(calcProfile
			? {
					measureOnly: true,
					wrappedHeight: (row: number, sizePt: number, lines: number, font: FontView) => {
						const height = measureDisplayHeight(font, sizePt, lines);
						if (height !== undefined) measuredRows.add(row);
						return height ?? sizePt * (lines + 0.53);
					},
					literalLineBreaks: true,
				}
			: {
					mdw: digits.screen,
					paintWrap: (col: number, font: FontView, indent: number, rich: boolean) => {
						const key = `${col}|${font.family}|${font.sizePx}|${font.bold}|${font.italic}|${indent}|${rich}`;
						let wrap = wraps.get(key);
						if (!wrap) {
							indentPixels ??= printIndentUnit(workbook, fonts);
							const column = metrics.colWidth(col);
							wrap = printedWrap(column, font, measure, indent, indentPixels, rich);
							wraps.set(key, wrap);
						}
						return wrap;
					},
					lineHeight: (sizePt: number, { family, bold, italic }: FontView) =>
						wholeRowPrint ? undefined : printLinePoints(family, sizePt, bold, italic),
				}),
	});
	rowInfo ??= new Map(sheet.rowInfo);
	for (const [row, fittedHeight] of fitted) {
		const height = wholeRowPrint ? (printed(fittedHeight) ?? fittedHeight) : fittedHeight;
		const saved = savedRows.get(row);
		if (flattenedRows.has(row))
			rowInfo.set(row, { ...rowInfo.get(row), height: Math.max(height, sheet.defaultRowHeight) });
		else if (saved !== undefined)
			rowInfo.set(row, { ...rowInfo.get(row), height: Math.max(height, Math.min(saved, points)) });
		else if (height > sheet.defaultRowHeight && height > points) {
			rowInfo.set(row, { ...rowInfo.get(row), height });
			if (measuredRows.has(row)) exactRows.add(row);
		}
	}
	return createMetrics({ ...sheet, rowInfo });
}
