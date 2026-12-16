import { prepareXlsxGeometryEngine, workbookNeedsGeometry } from '../geometry-engine';
import { loadHintedAdvances, workbookWrapsText } from '../layout/hinted-advances';
import { printBound } from '../layout/print-layout';
import { loadXlsxShapePaintEngine } from '../layout/shape-paint-engine';
import { printTitles } from '../layout/print-titles';
import { INDENT_PX_PER_LEVEL } from '../layout/units';
import { calcDrawingCoordinate } from '../../drawingml/print-font-size';
import {
	buildVectorPdf,
	pdfALevel,
	PdfVectorPage,
	staticPdfFonts,
	staticPdfText,
	type PdfOptimizeOptions,
	type StaticPdfFontOptions,
} from '../../pdf/write';
import {
	cellView,
	createCalcEngine,
	createConditionalFormatEvaluator,
	createPrintMergeIndex,
	columnLabel,
	overflowExtent,
	paginateWorksheet,
	printRange,
	type CellView,
	type PixelBox,
	type PrintLayout,
	type Workbook,
	type Worksheet,
} from '..';
import {
	CALC_PRINT_UNIT,
	calcCenteredPrintLeft,
	calcPrintingTheme,
	calcPrintPages,
} from './calc-print';
import { calcPrintBorders } from './calc-print-borders';
import { calcPrintFills } from './calc-print-fills';
import { calcFormulaCaptions } from './calc-formula-caption';
import { calcDataTablePrintValues } from './calc-data-table-print';
import {
	CALC_MISSING_OPERATOR,
	calcCachedIntersectionError,
	calcOperatorValues,
} from './calc-formula-values';
import { getCell } from '../cells';
import { isSpilledCell } from '../formula/spill';
import {
	calcUsesEditText,
	fillRect,
	paintCellBorders,
	paintCellSurface,
	paintCellText,
	type PdfCellView,
} from './paint-cell';
import { hiddenDrawingBounds, prepareDrawings } from './paint-drawing';
import { calcIconPainter } from './paint-conditional-icon';
import { countsPages, paintPrintHeaders } from './paint-header';
import { WorksheetMetafiles } from './metafile-pictures';
import { paintMergedBorders } from './paint-merged-borders';
import { pdfGridMetrics } from './print-metrics';
import { printIndentUnit } from './print-wrap';
import { excelPrintPages } from './print-pages';
import { nearestCellLeftOf, overflowEndColumn, overflowPrintEnd } from './print-overflow';
import { calcTableStyles, tableStyles } from '../layout/table-style';
import { calcPivotPrint } from './calc-pivot-print';
import { calcCompactCells, calcCompactReports, calcCompactText } from './calc-pivot-compact';
import { refreshedPivotsOnPage } from './calc-pivot-paint-refresh';
import { SourceIndex } from '../read/package';
import { sheetSparklineGroups } from '../read/sparklines';
import { SheetOverlayIndex } from '../layout/sheet-overlay-index';
import { pairKerning } from '../../text/truetype/kerning';
import { PIXELS_PER_INCH, TWIPS_PER_INCH } from '../../units/constants';
import { numberFormatLocale } from '../numfmt/locale';

export interface XlsxPdfOptions extends StaticPdfFontOptions, PdfOptimizeOptions {
	/** Defaults to visible worksheets. Explicit indices are zero-based. */
	sheets?: 'visible' | 'active' | 'all' | readonly number[];
	/** Use Calc's print geometry, empty-page rules and imported formula display. Defaults to Excel. */
	printProfile?: 'excel' | 'calc';
	/** Display DPI for Calc's imported screen-pixel dimensions. Defaults to 96. */
	calcDisplayDpi?: number;
	/** The date and time header and footer fields show. Defaults to the time of the export. */
	now?: Date;
	/** The file name the `&F` header and footer field shows. */
	fileName?: string;
	/**
	 * The BCP 47 locale Excel would take from the machine's regional settings (`de-DE`). It sets
	 * the header and footer dates and the locale-aware parts of number formats: the decimal and
	 * group separators of `0.00`, `#,##0` and General, the short date of built-in formats 14 and
	 * 22, and the month and weekday names of `mmm`, `mmmm`, `ddd` and `dddd`. Quoted literals are
	 * kept. Absent (or a tag `Intl` rejects): en-US, as before.
	 */
	locale?: string;
	/**
	 * Paper size code (`9` for A4, `1` for Letter) for sheets without `<pageSetup>` or with
	 * `paperSize="0"`, as Excel takes it from the default printer. A `<pageSetup>` that omits
	 * `paperSize` means Letter, the schema default, as in Excel; sheets with a saved paper size keep
	 * it, except a Letter sheet fit to pages, which Excel's PDF export fits onto A4 when this is 9.
	 * Defaults to 1.
	 */
	defaultPaperSize?: number;
	/**
	 * The most pages one sheet may print. Defaults to 10000, ten times an on-screen preview's
	 * bound: a sheet can declare a print area of every cell, and laying out each of its pages costs
	 * time and memory. A positive integer; `Infinity` lifts the bound.
	 */
	maxPages?: number;
	/**
	 * The most cells one sheet's print range, and its pages, may hold. Defaults to 50 million,
	 * fifty times an on-screen preview's bound. A positive integer; `Infinity` lifts the bound.
	 */
	maxCells?: number;
}

// The PDF export's default maxPages and maxCells.
const XLSX_PDF_MAX_PAGES = 10_000;
const XLSX_PDF_MAX_CELLS = 50_000_000;

export interface XlsxPdfReport {
	pages: number;
	sheets: { index: number; name: string; pages: number }[];
	embeddedFonts: string[];
	substitutedFonts: string[];
	omitted: { sheet: number; kind: string; reason: string }[];
	notes: string[];
	pdfA?: { part: 2; level: 'B' | 'U'; conformant: boolean };
	/** Number of pictures downsampled/recompressed when `optimizeFor: 'minimumSize'` was requested. */
	downsampledPictures?: number;
}

export function listXlsxPdfSheets(workbook: Workbook) {
	return workbook.sheets.map((sheet, index) => ({
		index,
		name: sheet.name,
		visible: sheet.state === 'visible',
	}));
}

function selectSheets(workbook: Workbook, selection: NonNullable<XlsxPdfOptions['sheets']>) {
	const sheets = listXlsxPdfSheets(workbook);
	if (selection === 'visible') return sheets.filter((sheet) => sheet.visible);
	if (selection === 'all') return sheets;
	const indices = selection === 'active' ? [workbook.activeSheet] : [...new Set(selection)];
	return indices.map((index) => {
		const sheet = sheets[index];
		if (!sheet) throw new RangeError(`Worksheet index ${index} does not exist.`);
		return sheet;
	});
}

function offsets(indices: readonly number[], size: (index: number) => number, origin: number) {
	const positions = [origin];
	for (const index of indices) positions.push(positions.at(-1)! + size(index));
	return positions;
}

const POINTS_PER_PIXEL = 72 / 96;
const HEADING_PIXELS = 24;

/** Uses the workbook's print settings to write selectable text and vector cells without a DOM. */
export async function exportXlsxPdf(input: Workbook, options: XlsxPdfOptions = {}) {
	const maxPages = printBound('maxPages', options.maxPages, XLSX_PDF_MAX_PAGES);
	const maxCells = printBound('maxCells', options.maxCells, XLSX_PDF_MAX_CELLS);
	await prepareXlsxGeometryEngine(input);
	// Shapes print with their effects and fills, whose painters load on demand.
	if (workbookNeedsGeometry(input)) await loadXlsxShapePaintEngine();
	// Wrapped text is measured with Excel's whole-pixel advances, which also load on demand,
	// only for a workbook whose formats wrap.
	if (workbookWrapsText(input)) await loadHintedAdvances();
	const paintIcon = calcIconPainter();
	const calcProfile = options.printProfile === 'calc';
	const theme = calcProfile ? calcPrintingTheme(input.theme) : input.theme;
	const workbook = theme === input.theme ? input : { ...input, theme };
	const selected = selectSheets(workbook, options.sheets ?? 'visible');
	const displayDpi = calcProfile ? (options.calcDisplayDpi ?? PIXELS_PER_INCH) : PIXELS_PER_INCH;
	const displayScale = PIXELS_PER_INCH / displayDpi;
	if (!Number.isFinite(displayScale) || displayScale <= 0)
		throw new RangeError('Calc display DPI must be a positive finite number.');
	const calcSource =
		calcProfile && workbook.source ? new SourceIndex(workbook.source.parts) : undefined;
	const calcPivots = calcProfile
		? workbook.sheets.map((_, index) => calcPivotPrint(workbook, index, calcSource))
		: [];
	// The refreshed report and separately selected source sheets use the same reference device.
	const fonts = staticPdfFonts(
		calcProfile
			? {
					...options,
					truncateWidths: true,
					fontSubstitutions: {
						'Aptos Narrow': 'Arial Narrow',
						宋体: 'SimSun',
						新宋体: 'NSimSun',
						微软雅黑: 'Microsoft YaHei',
						...options.fontSubstitutions,
					},
				}
			: options,
		pairKerning,
	);
	const pages: PdfVectorPage[] = [];
	const sheets: XlsxPdfReport['sheets'] = [];
	const notes = new Set<string>();
	const omitted = new Map<string, XlsxPdfReport['omitted'][number]>();
	let downsampledPictures = 0;
	const date = options.now ?? new Date();
	const numberLocale = options.locale ? numberFormatLocale(options.locale) : undefined;
	const calcCaption = calcProfile ? calcFormulaCaptions(workbook, calcSource) : undefined;
	const printValues = calcCaption
		? calcOperatorValues(calcDataTablePrintValues(workbook), date, calcCaption)
		: workbook;
	const calc = createCalcEngine(printValues, { now: () => date });
	const title = options.fileName ?? workbook.properties.title ?? '';
	const warnFor = (name: string) => (message: string) => notes.add(`${name}: ${message}`);
	// Excel's `&N` counts the pages of every printed sheet, known once all of them are laid out: a
	// sheet that shows it paints its headers and footers at the end, in their place before its body.
	const countedHeaders: ((pages: number) => void)[] = [];
	const metafiles = new WorksheetMetafiles(options.fonts);
	const newPage = (sheet: Worksheet, layout: PrintLayout, number: number, firstNumber?: number) => {
		const page = new PdfVectorPage(
			layout.paperWidth * POINTS_PER_PIXEL,
			layout.paperHeight * POINTS_PER_PIXEL,
		);
		pages.push(page);
		page.concat([POINTS_PER_PIXEL, 0, 0, -POINTS_PER_PIXEL, 0, page.height]);
		const headerAt = page.operatorCount;
		const paintHeaders = (target: PdfVectorPage, jobPages?: number) =>
			paintPrintHeaders(
				target,
				sheet,
				layout,
				number,
				{
					date,
					file: title.split(/[\\/]/).at(-1) ?? '',
					...(options.locale && { locale: options.locale }),
					...(jobPages !== undefined && { pages: jobPages }),
					themeColors: workbook.theme.colors,
				},
				fonts,
				warnFor(sheet.name),
				calcProfile,
				firstNumber,
				{ font: workbook.styles[0]?.font ?? {}, theme: workbook.theme },
				workbook.source?.parts,
				metafiles,
			);
		if (calcProfile || !countsPages(sheet.pageSetup ?? {}))
			return { page, headerInset: paintHeaders(page) };
		// The page count changes no line height, so a scratch page gives the body's offset now.
		countedHeaders.push((total) => page.drawAt(headerAt, () => paintHeaders(page, total)));
		return { page, headerInset: paintHeaders(new PdfVectorPage(page.width, page.height)) };
	};
	let firstCalcLayout: PrintLayout | undefined;
	let printIndent: number | undefined;
	let nextPage = 1;
	for (const { index, name } of selected) {
		const sheet = workbook.sheets[index]!;
		const warn = warnFor(name);
		const omit = (kind: string, reason: string) =>
			omitted.set(`${index}\u0000${kind}\u0000${reason}`, { sheet: index, kind, reason });
		const compactReports = calcProfile ? calcCompactReports(sheet) : [];
		if (!calcProfile) await metafiles.prepareHeaders(sheet, workbook.source?.parts);
		const metrics = pdfGridMetrics(
			workbook,
			index,
			sheet,
			fonts,
			calcProfile,
			compactReports.length ? (row, col) => calcCompactText(compactReports, row, col) : undefined,
			displayScale,
		);
		const drawings = await prepareDrawings(
			workbook,
			index,
			metrics,
			calc,
			fonts,
			omit,
			options,
			() => {
				downsampledPictures++;
			},
			calcProfile ? displayScale : undefined,
			metafiles,
		);
		const sparklineGroups = calcProfile ? sheetSparklineGroups(sheet) : [];
		const sparklineBounds = sparklineGroups.flatMap(({ sparklines }) =>
			sparklines.flatMap(({ host }) => {
				const { row, col } = host.start;
				if (metrics.isRowHidden(row) || metrics.isColHidden(col)) return [];
				return [
					{
						x: metrics.colLeft(col),
						y: metrics.rowTop(row),
						w: metrics.colWidth(col),
						h: metrics.rowHeight(row),
					},
				];
			}),
		);
		const printBounds = [
			...sparklineBounds,
			...drawings.map(({ bounds }) => bounds),
			...(calcProfile ? hiddenDrawingBounds(sheet, metrics) : []),
		];
		const explicitPrintArea =
			sheet.pageSetup?.printArea ||
			workbook.definedNames.some(
				(entry) => entry.localSheet === index && entry.name === '_xlnm.Print_Area',
			);
		// A worksheet with no explicit print area includes drawings beyond its used cells, and in
		// Excel the text its last cells overflow into empty columns.
		// Excel's printed range leaves out the cells of hidden rows and columns.
		const used = explicitPrintArea
			? undefined
			: printRange(
					workbook,
					index,
					calcProfile
						? undefined
						: { row: (row) => !metrics.isRowHidden(row), col: (col) => !metrics.isColHidden(col) },
				);
		const overflow =
			used && !calcProfile
				? overflowPrintEnd(
						sheet,
						metrics,
						used.end.col,
						(row, col) =>
							cellView(printValues, index, row, col, undefined, {
								...(numberLocale && { numberLocale }),
							}),
						fonts,
					)
				: undefined;
		const overflowEnd = overflow?.endCol;
		const overflows = used !== undefined && overflowEnd !== undefined && overflowEnd > used.end.col;
		const projectedWorkbook = (endCol?: number): Workbook => {
			if (
				(!printBounds.length && endCol === undefined && (calcProfile || !used)) ||
				explicitPrintArea
			)
				return workbook;
			const end = { row: used?.end.row ?? 0, col: Math.max(used?.end.col ?? 0, endCol ?? 0) };
			for (const bounds of printBounds) {
				end.row = Math.max(end.row, metrics.rowAt(Math.max(0, bounds.y + bounds.h - 0.01)));
				end.col = Math.max(end.col, metrics.colAt(Math.max(0, bounds.x + bounds.w - 0.01)));
			}
			const projected = {
				...sheet,
				pageSetup: { ...sheet.pageSetup, printArea: { start: { row: 0, col: 0 }, end } },
			};
			return {
				...workbook,
				sheets: workbook.sheets.map((candidate, i) => (i === index ? projected : candidate)),
			};
		};
		// A PDF holds the pages Excel prints past an on-screen preview's bounds, up to its own.
		const paginate = (book: Workbook) =>
			paginateWorksheet(book, index, metrics, {
				wholeScalePercent: calcProfile,
				maxPages,
				maxCells,
				...(options.defaultPaperSize !== undefined && {
					defaultPaperSize: options.defaultPaperSize,
				}),
			});
		let printWorkbook = projectedWorkbook(overflows ? overflowEnd : undefined);
		let layout: PrintLayout;
		try {
			layout = paginate(printWorkbook);
		} catch (error) {
			// The overflow columns must not push a sheet past the bounds it printed within.
			if (!overflows) throw error;
			printWorkbook = projectedWorkbook();
			layout = paginate(printWorkbook);
			warn('Text overflowing past the last used column was cut: its pages exceed the page limit.');
		}
		// Pages are numbered on from the previous sheet unless the sheet sets its first number.
		const firstNumber = calcProfile
			? sheet.pageSetup?.firstPageNumber || nextPage
			: (sheet.pageSetup?.firstPageNumber ?? nextPage);
		// Excel prints every page of a print area or of a sheet with print titles, and drops the
		// blank pages ending a used range. A page that only the text of an overflowing cell reaches
		// is printed too.
		const titles = printTitles(workbook, index);
		if (!calcProfile && !explicitPrintArea && !titles.rows && !titles.columns)
			layout.pages = excelPrintPages(workbook, sheet, metrics, layout.pages, [
				...printBounds,
				...(overflow?.boxes ?? []),
			]);
		if (calcProfile) {
			layout.pages = calcPrintPages(workbook, sheet, metrics, layout.pages, printBounds);
			firstCalcLayout ??= layout;
		}
		if (layout.pages.length) nextPage = firstNumber + layout.pages.length;
		sheets.push({ index, name, pages: layout.pages.length });
		for (const warning of layout.warnings)
			if (warning !== 'Preview does not render drawings.') warn(warning);
		if (!layout.pages.length) {
			if (sheet.drawings.length)
				omit('drawing', 'The sheet has drawings but no printable cell range.');
			continue;
		}
		const cf = createConditionalFormatEvaluator(printValues, index, calc.readScope(), {
			calcPrint: calcProfile,
		});
		const tableStyleAt = sheet.tables.length
			? (calcProfile ? calcTableStyles : tableStyles)(workbook, sheet)
			: undefined;
		const pivotView = calcPivots[index];
		const overlay = sparklineGroups.length ? new SheetOverlayIndex(sheet) : undefined;
		const baseViewAt = (row: number, col: number, merged = false) => {
			const tableStyle = tableStyleAt?.(row, col);
			const view: PdfCellView = cellView(printValues, index, row, col, cf, {
				merged,
				calcPrint: calcProfile,
				printErrors: !calcProfile,
				// Excel repeats the fill character of a number format across the printed cell.
				numberFill: true,
				...(overlay && { overlay }),
				...(tableStyle ? { tableStyle } : {}),
				...(numberLocale && { numberLocale }),
			});
			if (calcProfile && view.text) {
				const original = getCell(sheet, row, col);
				const projectedValue = getCell(printValues.sheets[index]!, row, col)?.value;
				if (projectedValue === CALC_MISSING_OPERATOR) view.text = 'Err:509';
				else {
					const caption = calcCaption?.(sheet, row, col);
					if (caption !== undefined) view.text = caption;
					else if (calcCachedIntersectionError(original)) view.text = '#NAME?';
					else if (
						typeof projectedValue === 'boolean' &&
						(original?.dynamicArray || isSpilledCell(original))
					)
						view.text = projectedValue ? '1' : '0';
				}
			}
			if (!calcProfile && view.indentPx && view.wrap) {
				printIndent ??= printIndentUnit(workbook, fonts);
				view.printIndent = Math.round(view.indentPx / INDENT_PX_PER_LEVEL) * printIndent;
			}
			return view;
		};
		const viewAt = (row: number, col: number, merged: boolean) =>
			merged || !pivotView ? baseViewAt(row, col, merged) : pivotView.view(row, col, baseViewAt);
		const mergedBordersAt = (row: number, col: number) => viewAt(row, col, true).borders;
		const headings = sheet.printOptions?.headings ? HEADING_PIXELS : 0;
		const grid = sheet.printOptions?.gridLines === true;
		if (sheet.view.rightToLeft)
			warn('Right-to-left worksheets print in left-to-right column order.');
		const worksheetRange = calcProfile ? printRange(printWorkbook, index) : undefined;
		const printEnd = explicitPrintArea ? undefined : worksheetRange?.end;
		const bodyMargin = (inches: number, centered: boolean | undefined) => {
			const pixels = inches * PIXELS_PER_INCH;
			if (!calcProfile || centered) return pixels;
			// Calc truncates the inverse zoom in twips before mapping the margin to its draw grid.
			const twips = Math.trunc(Math.round(inches * TWIPS_PER_INCH) / layout.scale);
			const printUnits = Math.floor((twips * 2540) / TWIPS_PER_INCH);
			return printUnits * CALC_PRINT_UNIT * layout.scale;
		};
		const left = bodyMargin(layout.margins.left, sheet.printOptions?.horizontalCentered);
		const bodyTop = bodyMargin(layout.margins.top, sheet.printOptions?.verticalCentered);
		for (const printed of layout.pages) {
			const { scale } = layout;
			const { page, headerInset } = newPage(sheet, layout, printed.number, firstNumber);
			const top = bodyTop + headerInset;
			let dx = 0;
			if (sheet.printOptions?.horizontalCentered) {
				const width = printed.width + headings;
				dx = calcProfile
					? calcCenteredPrintLeft(layout, width) - left
					: Math.max(0, (layout.contentWidth - width * scale) / 2);
			}
			const dy = sheet.printOptions?.verticalCentered
				? Math.max(0, (layout.contentHeight - (printed.height + headings) * scale) / 2)
				: 0;
			page.save();
			// Outer worksheet edges can extend past Calc's nominal first row and column.
			const strokeInset = calcProfile ? (5 / 3) * scale + CALC_PRINT_UNIT : 0;
			page.rect(
				left - strokeInset,
				top - strokeInset,
				layout.contentWidth + strokeInset,
				layout.contentHeight - headerInset + strokeInset,
			);
			page.op('W n');
			page.concat([scale, 0, 0, scale, left + dx, top + dy]);
			// Calc's inclusive cell rectangle starts one print unit before its nominal origin.
			const origin = headings - (calcProfile ? CALC_PRINT_UNIT : 0);
			const x = offsets(printed.columns, metrics.printColWidth ?? metrics.colWidth, origin);
			const y = offsets(printed.rows, metrics.printRowHeight ?? metrics.rowHeight, origin);
			const firstCol = printed.columns.findIndex((col) => col >= printed.range.start.col);
			// Calc paints text past the used grid on the final horizontal slice of an implicit area.
			const spillRight =
				printEnd && metrics.colLeft(printed.range.end.col + 1) >= metrics.colLeft(printEnd.col + 1)
					? (layout.contentWidth - dx) / scale
					: x.at(-1)!;
			const merges = createPrintMergeIndex(sheet.merges, printed.rows, printed.columns);
			const refreshes =
				pivotView?.refreshes.length && !printBounds.length
					? refreshedPivotsOnPage(
							pivotView.refreshes,
							printed,
							x,
							y,
							metrics,
							(layout.contentHeight - dy) / scale,
							!explicitPrintArea,
						)
					: undefined;
			const compactAt = compactReports.length
				? calcCompactCells(
						compactReports,
						workbook,
						printed.columns,
						metrics.printColWidth ?? metrics.colWidth,
						printBounds.length || sheet.merges.length ? x.at(-1)! : spillRight,
						x,
					)
				: undefined;
			if (headings) {
				const style = { family: 'Calibri', size: 11 };
				fillRect(page, { x: 0, y: 0, w: printed.width + headings, h: headings }, '#eeeeee');
				fillRect(page, { x: 0, y: headings, w: headings, h: printed.height }, '#eeeeee');
				page.fillColor(0.25, 0.25, 0.25);
				printed.columns.forEach((col, c) => {
					const value = staticPdfText(
						workbook.refMode === 'R1C1' ? String(col + 1) : columnLabel(col),
						style,
						fonts,
					);
					value.paint(page, (x[c]! + x[c + 1]! - value.width) / 2, 16);
				});
				printed.rows.forEach((row, r) => {
					const value = staticPdfText(String(row + 1), style, fonts);
					value.paint(page, (headings - value.width) / 2, (y[r]! + y[r + 1]!) / 2 + 4);
				});
			}
			const edges = calcProfile
				? calcPrintBorders(page, x.at(-1)!, y.at(-1)!, {
						...(worksheetRange &&
							firstCol === 0 &&
							metrics.colLeft(printed.range.start.col) >
								metrics.colLeft(worksheetRange.start.col) && { left: x[0]! }),
						...(worksheetRange &&
							metrics.colLeft(printed.range.end.col + 1) <
								metrics.colLeft(worksheetRange.end.col + 1) && { right: x.at(-1)! }),
					})
				: undefined;
			const fills = calcProfile ? calcPrintFills(page) : undefined;
			const paintSurface = (view: CellView, box: PixelBox) => {
				paintCellSurface(page, view, box, warn, calcProfile, fills);
				const icon = view.icon;
				if (icon && fills) fills.decoration(() => paintIcon(page, icon, view.font.sizePx, box));
				if ((!calcProfile && (icon || view.sparkline)) || view.picture)
					omit('cell decoration', 'A cell icon, sparkline or in-cell picture was left out.');
			};
			const plainText: (() => void)[] = [];
			const editText: (() => void)[] = [];
			for (const [r, row] of printed.rows.entries()) {
				const textCells: {
					c: number;
					col: number;
					box: PixelBox;
					view: CellView;
					spillRight?: number;
					clip?: PixelBox;
				}[] = [];
				for (const [c, col] of printed.columns.entries()) {
					if (refreshes?.covers(row, col)) continue;
					const merge = merges.at(row, col);
					if (merge && (merge.row !== row || merge.col !== col)) continue;
					const view = viewAt(
						merge?.range.start.row ?? row,
						merge?.range.start.col ?? col,
						!!merge,
					);
					const box = {
						x: x[c]!,
						y: y[r]!,
						w: x[c + (merge?.colspan ?? 1)]! - x[c]!,
						h: y[r + (merge?.rowspan ?? 1)]! - y[r]!,
					};
					const projected = !merge && compactAt?.(row, col, view, box);
					if (projected) {
						for (const cell of projected) {
							edges?.extendRight(cell.box.x + cell.box.w);
							paintSurface(cell.view, cell.box);
							paintCellBorders(page, cell.view.borders, cell.box, grid, edges?.add);
							if (cell.view.text) textCells.push({ c, col, ...cell });
						}
						continue;
					}
					paintSurface(view, box);
					if (merge) {
						paintMergedBorders(
							page,
							merge,
							view.borders,
							{ indices: printed.rows, positions: y, start: r },
							{ indices: printed.columns, positions: x, start: c },
							grid,
							mergedBordersAt,
							edges?.add,
						);
					} else paintCellBorders(page, view.borders, box, grid, edges?.add);
					if (view.text) {
						if (
							calcProfile &&
							merge &&
							firstCol === 0 &&
							printed.rows[0] === printed.range.start.row
						) {
							const { start, end } = merge.range;
							const left = metrics.colLeft(start.col);
							const top = metrics.rowTop(start.row);
							const mergedBox = {
								x: box.x + left - metrics.colLeft(col),
								y: box.y + top - metrics.rowTop(row),
								w: metrics.colLeft(end.col + 1) - left,
								h: metrics.rowTop(end.row + 1) - top,
							};
							textCells.push({ c, col, view, box: mergedBox, clip: box });
						} else if (merge && !calcProfile) {
							// Excel aligns a merge's text in the whole merge, hidden rows and columns taking no
							// room, and clips it to the part this page prints: across page breaks, top-aligned
							// text prints once on the merge's first page and bottom-aligned on its last.
							const { start, end } = merge.range;
							const left = metrics.colLeft(start.col);
							const top = metrics.rowTop(start.row);
							const mergedBox = {
								x: box.x + left - metrics.colLeft(col),
								y: box.y + top - metrics.rowTop(row),
								w: metrics.colLeft(end.col + 1) - left,
								h: metrics.rowTop(end.row + 1) - top,
							};
							textCells.push({ c, col, view, box: mergedBox, clip: box });
						} else textCells.push({ c, col, view, box });
					}
				}
				// Excel continues text that overflows across the left edge of the page, in a print area too,
				// where the text of a cell left of the area runs into it.
				const before = firstCol >= 0 && !calcProfile ? printed.columns[firstCol]! : undefined;
				const source =
					before !== undefined && !merges.at(row, before)
						? nearestCellLeftOf(sheet, row, before)
						: undefined;
				if (source !== undefined && !metrics.isColHidden(source)) {
					const view = viewAt(row, source, false);
					const reach = overflowEndColumn(sheet, metrics, row, source, view, fonts);
					if (reach !== undefined && reach >= before!) {
						const shift = metrics.colLeft(before!) - metrics.colLeft(source);
						const box = {
							x: x[firstCol]! - shift,
							y: y[r]!,
							w: metrics.colWidth(source),
							h: y[r + 1]! - y[r]!,
						};
						textCells.unshift({ c: firstCol, col: source, view, box });
					}
				}
				for (const { c, col, view, box, clip, spillRight: pivotSpill } of textCells) {
					const spillBounds =
						pivotSpill !== undefined
							? () => ({ left: box.x, right: pivotSpill })
							: view.overflow
								? (textWidth: number) => {
										const extent = overflowExtent(sheet, metrics, row, col, textWidth, view.hAlign);
										const offset = box.x - metrics.colLeft(col);
										const inTitles = firstCol >= 0 && c < firstCol;
										const clipRight = inTitles ? x[firstCol]! : spillRight;
										const cellRight = extent.right + offset;
										return {
											left: Math.max(
												x[inTitles || firstCol < 0 ? 0 : firstCol]!,
												extent.left + offset,
											),
											right: Math.min(clipRight, cellRight),
											rightIsCellEdge: cellRight < clipRight,
										};
									}
								: undefined;
					if (calcProfile) {
						if (spillBounds && !explicitPrintArea)
							edges?.extendForSpill(view, box, fonts, spillBounds);
						const target = calcUsesEditText(view, box, fonts) ? editText : plainText;
						target.push(() =>
							paintCellText(page, view, box, fonts, warn, spillBounds, true, clip, scale),
						);
					} else paintCellText(page, view, box, fonts, warn, spillBounds, false, clip);
				}
			}
			fills?.flush();
			edges?.flush();
			for (const paint of plainText) paint();
			for (const paint of editText) paint();
			refreshes?.paint(page, fonts, baseViewAt, warn, grid, scale);
			const firstRow = printed.rows.findIndex((row) => row >= printed.range.start.row);
			if (drawings.length && firstRow >= 0 && firstCol >= 0) {
				const sheetLeft = metrics.colLeft(printed.range.start.col);
				const sheetTop = metrics.rowTop(printed.range.start.row);
				const ox = offsets(printed.columns.slice(0, firstCol), metrics.colWidth, headings).at(-1)!;
				const oy = offsets(printed.rows.slice(0, firstRow), metrics.rowHeight, headings).at(-1)!;
				const right = x.at(-1)!;
				const bottom = y.at(-1)!;
				// Allow drawing ink past the used grid on the last slice of an implicit print area.
				const clipBottom =
					printEnd && metrics.rowTop(printed.range.end.row + 1) >= metrics.rowTop(printEnd.row + 1)
						? Math.max(bottom, (layout.contentHeight - dy - headerInset) / scale)
						: bottom;
				page.save();
				page.rect(ox, oy, Math.max(right, spillRight) - ox, clipBottom - oy);
				page.op('W n');
				for (const drawing of drawings) {
					const { bounds, box } = drawing;
					const left = bounds.x - sheetLeft + ox;
					const top = bounds.y - sheetTop + oy;
					if (left < right && top < bottom && left + bounds.w > ox && top + bounds.h > oy) {
						const inset = drawing.calcAnchorInset;
						const gridLeft = calcDrawingCoordinate(sheetLeft);
						const anchorX =
							inset === undefined
								? sheetLeft
								: (drawing.calcAnchorAtClip ? Math.min(sheetLeft, gridLeft) : gridLeft) + inset;
						const anchorY =
							inset === undefined ? sheetTop : calcDrawingCoordinate(sheetTop) + inset;
						drawing.paint(page, box.x - anchorX + ox, box.y - anchorY + oy, warn);
					}
				}
				page.restore();
			}
			page.restore();
		}
	}
	for (const paint of countedHeaders) paint(pages.length);
	if (!pages.length) {
		const first = sheets[0];
		if (!first || !firstCalcLayout)
			throw new RangeError('The selected worksheets have no printable pages.');
		newPage(workbook.sheets[first.index]!, firstCalcLayout, 1);
		first.pages = 1;
	}
	const level = pdfALevel(pages);
	const bytes = buildVectorPdf(pages, {
		...(workbook.properties.title && { title: workbook.properties.title }),
		...(options.pdfA && { pdfA: true, pdfALevel: level }),
		date,
	});
	const report: XlsxPdfReport = {
		pages: pages.length,
		sheets,
		embeddedFonts: [
			...new Set(
				pages.flatMap((page) => [...page.embeddedFonts.values()].map((font) => font.family)),
			),
		],
		substitutedFonts: [...new Set(pages.flatMap((page) => [...page.fonts.values()]))],
		omitted: [...omitted.values()],
		notes: [...notes],
		...(options.pdfA && { pdfA: { part: 2, level, conformant: level === 'U' } }),
		...(downsampledPictures > 0 ? { downsampledPictures } : {}),
	};
	return { bytes, report };
}
