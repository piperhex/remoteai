// Reads an Excel Binary Workbook (.xlsb, [MS-XLSB]) into the shared workbook model. The package is
// OPC like an .xlsx (and read under the same zip limits); the workbook, sheet, style, string and
// comment parts are BIFF12 records instead of XML, and each part's record count is held to the
// `maxXmlElements` limit. The converted copy saves as .xlsx or .xlsm with a retained project.
import { RELATIONSHIP_TYPES } from '../../opc/index';
import {
	declaresVbaProject,
	isMacroRelationshipType,
	isVbaProjectPartName,
} from '../../opc/vba-sign';
import { hasSignatureMetadata } from '../../opc/signature/detection';
import { rememberProjectSheets } from '../document-modules';
import { readFilteredRows } from '../filter-rows';
import { readTableFilteredRows } from '../slicer/table-filter';
import type { BinaryCache } from './pivot-cache';
import type { DefinedName, FormControlObject, Workbook, Worksheet } from '../model';
import { liftPrintAreas, readProperties } from '../read/book-finish';
import { resolveLoadLimits, WorkbookTooLargeError, type XlsxLoadLimits } from '../read/limits';
import { CONTENT_TYPES, SourceIndex, readZipParts } from '../read/package';
import { parseTheme } from '../read/theme';
import { stripFuturePrefixes } from '../read/formula-text';
import { createWorkbook, createWorksheet } from '../workbook';
import { quoteSheetName } from '../address';
import { readComments } from './comments';
import type { BinaryObjects, LegacyPictures } from './objects';
import { decodeFormula, type FormulaContext } from './formula';
import { XlsbError } from './records';
import { readSheet, type SheetReport } from './sheet';
import { readSharedStrings } from './strings';
import { formulaSheetIndexes, rememberBinaryPackage, worksheetIndexes } from './source';
import { readStyles } from './styles';
import { BinaryTables } from './tables';
import { isLocalXti, readBook, xtiPrefix, type XlsbBook } from './workbook';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const list = (items: readonly string[]): string =>
	items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Sheet relationships this reader does not load, by the last segment of their type. */
const SHEET_PARTS: Readonly<Record<string, string>> = {
	drawing: 'pictures, charts and shapes',
	table: 'tables (their cells are kept)',
	pivotTable: 'PivotTables',
	oleObject: 'embedded objects',
	ctrlProp: 'form controls',
	control: 'ActiveX controls',
	queryTable: 'query tables',
	threadedComment: 'threaded comments',
};

const kind = (type: string): string => type.slice(type.lastIndexOf('/') + 1);

/** The formula context of one sheet (`-1` for defined names). */
function formulaContext(book: XlsbBook, sheet: number, tables: BinaryTables): FormulaContext {
	const nameText = (index: number): string | undefined => {
		const entry = book.names[index - 1];
		if (!entry) return undefined;
		const name = entry.builtin ? `_xlnm.${entry.name}` : entry.name;
		if (entry.sheet === undefined || entry.sheet === sheet) return name;
		const owner = book.sheets[entry.sheet]?.name;
		return owner === undefined ? undefined : `${quoteSheetName(owner)}!${name}`;
	};
	return {
		table(ixti, id) {
			const xti = book.xti[ixti];
			if (!xti || !isLocalXti(book, ixti)) return undefined;
			if (book.links[xti.link] === 'same') return tables.find(id, book.sheets[sheet]?.name);
			if (xti.first !== xti.last) return undefined;
			return tables.find(id, book.sheets[xti.first]?.name);
		},
		sheetPrefix: (ixti) => xtiPrefix(book, ixti),
		name: nameText,
		nameX(ixti, index) {
			if (isLocalXti(book, ixti)) return nameText(index);
			const xti = book.xti[ixti];
			return xti && book.externalBooks?.get(xti.link)?.definedNames?.get(index);
		},
	};
}

export async function loadXlsb(
	input: Uint8Array | ArrayBuffer,
	limits: XlsxLoadLimits = {},
): Promise<Workbook> {
	const resolved = resolveLoadLimits(limits);
	if (input.byteLength > resolved.maxInputBytes)
		throw new WorkbookTooLargeError(
			'The binary workbook exceeds the input size limit.',
			'maxInputBytes',
			resolved.maxInputBytes,
		);
	const original =
		input instanceof Uint8Array ? Uint8Array.from(input) : new Uint8Array(input.slice(0));
	return readBinaryWorkbook(original, resolved, true);
}

/** The save planner already owns an immutable input. Avoid retaining another
 * full copy of the package just to compare the current model to its source. */
export async function readBinaryWorkbook(
	original: Uint8Array,
	resolved: Required<XlsxLoadLimits>,
	keepSource: boolean,
): Promise<Workbook> {
	const max = resolved.maxXmlElements;
	const parts = await readZipParts(original, resolved);
	const source = new SourceIndex(parts);
	const bookPart = source.workbookPart();
	const bookBytes = bookPart && /\.bin$/i.test(bookPart) ? source.bytes(bookPart) : undefined;
	if (!bookPart || !bookBytes)
		throw new XlsbError('This file is not an Excel Binary Workbook (.xlsb).', 'not-xlsb');
	const book = readBook(bookBytes, bookPart, max);
	const warnings: string[] = [
		'Opened an Excel Binary Workbook (.xlsb) as a converted copy. Save As can also keep supported cell, formatting, view and calculation changes in an .xlsb copy.',
	];
	const warn = (message: string) => {
		if (!warnings.includes(message)) warnings.push(message);
	};
	const partOf = (type: string) => source.targetOfType(bookPart, type);
	const stylesPart = partOf(RELATIONSHIP_TYPES.styles);
	const styles = readStyles(
		stylesPart ? source.bytes(stylesPart) : undefined,
		stylesPart ?? '',
		max,
		warn,
	);
	const stringsPart = partOf(RELATIONSHIP_TYPES.sharedStrings);
	const strings = readSharedStrings(
		stringsPart ? source.bytes(stringsPart) : undefined,
		stringsPart ?? '',
		max,
		styles.fonts,
	);
	const themePart = partOf(RELATIONSHIP_TYPES.theme);
	const styleOf = (xf: number) => styles.xfMap[xf] ?? 0;

	const workbook = createWorkbook();
	workbook.format = 'xlsb';
	if (book.codeName) workbook.codeName = book.codeName;
	workbook.styles = styles.styles;
	workbook.namedStyles = styles.namedStyles;
	workbook.theme = parseTheme(themePart ? source.text(themePart) : undefined);
	workbook.date1904 = book.date1904;
	workbook.warnings = warnings;
	if (book.calcMode) workbook.calcMode = book.calcMode;
	if (book.iterate) workbook.iterate = book.iterate;
	if (book.fullCalcOnLoad) workbook.fullCalcOnLoad = true;
	if (book.refMode) workbook.refMode = book.refMode;
	const protection = book.protection;
	if (protection?.structureLocked) {
		workbook.structureLocked = true;
		if (protection.passwordHash) workbook.workbookPasswordHash = protection.passwordHash;
		if (protection.modernHash) workbook.workbookModernHash = protection.modernHash;
	}

	const rels = source.rels(bookPart);
	const declaredTypes = [
		...source.contentTypes.defaults.values(),
		...source.contentTypes.overrides.values(),
	];
	if (hasSignatureMetadata(parts.keys(), declaredTypes, source.rels('').values())) {
		const { verifySignedPackage } = await import('../../opc/signature/verify/inspect');
		workbook.signatures = await verifySignedPackage(parts);
		warn(
			'Package signatures cannot be transferred to a converted copy. Keep the original .xlsb file.',
		);
	}
	if (
		[...rels.values()].some(
			(rel) => rel.type !== RELATIONSHIP_TYPES.vbaProject && isMacroRelationshipType(rel.type),
		)
	) {
		workbook.requiresMacroCopy = true;
		warn('Excel 4.0 macro sheets cannot be converted. Keep the original .xlsb file.');
	}
	if (
		[...rels.values()].some((rel) => rel.type === RELATIONSHIP_TYPES.vbaProject) ||
		[...parts.keys()].some(isVbaProjectPartName) ||
		declaresVbaProject(declaredTypes)
	) {
		const { retainBinaryProject } = await import('./vba');
		await retainBinaryProject(workbook, source, bookPart, book.codeName);
		if (workbook.vba?.trusted)
			warnings[0] =
				'Opened an Excel Binary Workbook (.xlsb) as a converted copy. Save writes an .xlsm file with the original VBA project. Macros that depend on unsupported features may behave differently.';
	}
	const sheetIndex = new Map<number, number>();
	let remapChart: ((xml: string) => string) | undefined;
	if (
		book.links.includes('external') ||
		[...rels.values()].some((rel) => rel.type === RELATIONSHIP_TYPES.externalLink)
	) {
		const { attachExternalLinks } = await import('./external-links');
		remapChart = attachExternalLinks(workbook, book, source, bookPart, max, warn);
	}
	if ([...source.rels('').values()].some((rel) => rel.type.endsWith('/ui/extensibility'))) {
		const { retainRibbons } = await import('./ribbon');
		retainRibbons(workbook, source, warn);
	}
	const sheets: Worksheet[] = [];
	const worksheetParts = new Map<number, string>();
	const chartSheetParts = new Map<number, string>();
	let allWorksheetsTyped = true;
	const reservedIds = new Set(book.sheets.map((sheet) => sheet.sheetId));
	const usedIds = new Set<number>();
	let nextId = 1;
	const reports: { name: string; report: SheetReport }[] = [];
	const drawings = new Map<Worksheet, string>();
	const threads = new Map<Worksheet, string[]>();
	const queries = new Map<Worksheet, string>();
	const slicerSheets = new Map<Worksheet, string>();
	const charts = [...rels.values()].some((rel) => rel.type === RELATIONSHIP_TYPES.chartsheet)
		? new (await import('./drawings')).BinaryChartSheets(book.windows?.length || 1)
		: undefined;
	const legacyDrawings = new Map<Worksheet, string>();
	const actions = new Map<number, { drawing?: string; vml?: string }>();
	const objects = new Map<Worksheet, BinaryObjects>();
	const activeX = new Map<Worksheet, BinaryObjects>();
	const controlFrames = new Map<Worksheet, FormControlObject[]>();
	const printImages = new Map<Worksheet, BinaryObjects>();
	const pictures = new Map<Worksheet, LegacyPictures>();
	const pivots = new Map<string, Worksheet>();
	const tables = new BinaryTables(styles.dxfs);
	const seenTables = new Set<string>();
	const deferred: (() => void)[] = [];
	const hasTables = [...parts.keys()].some((path) => /^xl\/tables\/[^/]+\.bin$/i.test(path));
	book.sheets.forEach((entry, index) => {
		const rel = entry.relId === undefined ? undefined : rels.get(entry.relId);
		const target = rel && source.target(bookPart, rel);
		const bytes = target && source.bytes(target);
		if (
			!rel ||
			(rel.type !== RELATIONSHIP_TYPES.worksheet && rel.type !== RELATIONSHIP_TYPES.chartsheet) ||
			!target ||
			!bytes ||
			!/\.bin$/i.test(target)
		) {
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			const what = rel ? kind(rel.type).replace(/^xl/, '').toLowerCase() : 'sheet';
			warn(
				`The ${what} "${entry.name}" is missing or unsupported and was skipped. Keep the original .xlsb file.`,
			);
			return;
		}
		const sheetRels = source.rels(target);
		const formulas = formulaContext(book, index, tables);
		let sheetId = entry.sheetId;
		if (!sheetId || sheetId > 0xffff || usedIds.has(sheetId)) {
			while (reservedIds.has(nextId) || usedIds.has(nextId)) nextId++;
			sheetId = nextId++;
			warn('Some sheets had missing or duplicate identifiers and were assigned new ones.');
		}
		usedIds.add(sheetId);
		if (rel.type === RELATIONSHIP_TYPES.chartsheet) {
			const sheet = createWorksheet(entry.name, sheetId);
			if (!charts?.add(source, sheet, bytes, target, max)) {
				if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
				warn(
					`Chart sheet "${entry.name}" could not be preserved and was skipped. Keep the original .xlsb file.`,
				);
				return;
			}
			sheet.state = entry.state;
			sheetIndex.set(index, sheets.length);
			if (source.contentType(target)?.toLowerCase() === 'application/vnd.ms-excel.chartsheet')
				chartSheetParts.set(sheets.length, target);
			sheets.push(sheet);
			warn(`Chart sheet "${entry.name}" is carried through on save but cannot be edited.`);
			if (sheetRels.size > 1) {
				if (
					workbook.vba?.hasProject ||
					[...sheetRels.values()].some((link) =>
						['control', 'ctrlProp', 'vmlDrawing'].includes(kind(link.type)),
					)
				)
					workbook.requiresMacroCopy = true;
				warn(
					`Additional parts on chart sheet "${entry.name}" were not converted. Keep the original .xlsb file.`,
				);
			}
			return;
		}
		if (source.contentType(target)?.toLowerCase() === 'application/vnd.ms-excel.worksheet')
			worksheetParts.set(sheets.length, target);
		else allWorksheetsTyped = false;
		const { sheet, report } = readSheet(bytes, entry.name, sheetId, {
			part: target,
			maxRecords: max,
			windowCount: book.windows?.length || 1,
			strings,
			fonts: styles.fonts,
			dxfs: styles.dxfs,
			styleOf,
			formulas,
			...(hasTables ? { deferFormulas: (resolve: () => void) => deferred.push(resolve) } : {}),
			relTarget: (id) => {
				const link = sheetRels.get(id);
				return link?.type === RELATIONSHIP_TYPES.hyperlink ? link.target : undefined;
			},
		});
		sheet.state = entry.state;
		const drawing = report.drawingId && sheetRels.get(report.drawingId);
		const drawingPart =
			drawing && drawing.type === RELATIONSHIP_TYPES.drawing
				? source.target(target, drawing)
				: undefined;
		if (drawingPart) drawings.set(sheet, drawingPart);
		else if (report.drawingId) {
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			report.unsupported.add('pictures, charts and shapes');
		}
		if (report.legacyDrawingId) {
			const link = sheetRels.get(report.legacyDrawingId);
			const path = link?.type === RELATIONSHIP_TYPES.vmlDrawing && source.target(target, link);
			if (path && source.contentType(path) === CONTENT_TYPES.vml) legacyDrawings.set(sheet, path);
			else report.unsupported.add('legacy drawings');
		}
		for (const id of report.tableIds ?? []) {
			if (sheetRels.get(id)?.type !== RELATIONSHIP_TYPES.table)
				report.unsupported.add('table references');
		}
		const objectIds = new Set(report.embedded?.map((object) => object.id));
		const controlIds = new Set(report.activeX?.map((control) => control.id));
		if (report.unsupported.has('ActiveX controls')) workbook.requiresMacroCopy = true;
		if (controlIds.size) {
			activeX.set(sheet, { target, report });
			controlFrames.set(sheet, []);
		}
		if (report.headerDrawingId || report.backgroundId) printImages.set(sheet, { target, report });
		if (objectIds.size) objects.set(sheet, { target, report });
		for (const link of sheetRels.values()) {
			if (link === drawing && drawingPart) continue;
			if (kind(link.type) === 'slicer' || kind(link.type) === 'timeline') {
				slicerSheets.set(sheet, target);
				continue;
			}
			if (link.type === RELATIONSHIP_TYPES.queryTable) {
				queries.set(sheet, target);
				continue;
			}
			if (link.type === RELATIONSHIP_TYPES.threadedComment) {
				const paths = threads.get(sheet) ?? [];
				paths.push(source.target(target, link) ?? '');
				threads.set(sheet, paths);
				continue;
			}
			if (link.type === RELATIONSHIP_TYPES.control && controlIds.has(link.id)) continue;
			if (link.type === RELATIONSHIP_TYPES.package) {
				if (!objectIds.has(link.id)) report.unsupported.add('embedded packages');
				continue;
			}
			if (link.type === RELATIONSHIP_TYPES.pivotTable) {
				const path = source.target(target, link);
				if (path && /\.bin$/i.test(path) && !pivots.has(path)) {
					pivots.set(path, sheet);
					continue;
				}
			}
			if (link.type === RELATIONSHIP_TYPES.table && report.tableIds?.has(link.id)) {
				const path = source.target(target, link);
				if (path && /\.bin$/i.test(path) && !seenTables.has(path)) {
					seenTables.add(path);
					const data = source.bytes(path);
					if (data && tables.add(sheet, data, path, max, formulas, report.unsupported)) continue;
				}
			}
			const targetKind = kind(link.type);
			if (targetKind === 'control' || targetKind === 'ctrlProp') workbook.requiresMacroCopy = true;
			const what = SHEET_PARTS[targetKind];
			if (what) report.unsupported.add(what);
			if (link.type !== RELATIONSHIP_TYPES.comments) continue;
			const part = source.target(target, link);
			const comments = part && source.bytes(part);
			if (comments) sheet.comments = readComments(comments, part, max, styles.fonts, report);
		}
		const vml = legacyDrawings.get(sheet);
		if (
			keepSource &&
			worksheetParts.has(sheets.length) &&
			(drawingPart || vml) &&
			!report.unsupported.has('pictures, charts and shapes') &&
			!report.unsupported.has('legacy drawings') &&
			(!drawingPart ||
				source.contentType(drawingPart)?.toLowerCase() === CONTENT_TYPES.drawing.toLowerCase())
		) {
			// A control with separate binary properties or ActiveX persistence
			// cannot be reassigned by changing VML alone.
			const buttons =
				!report.activeX?.length &&
				!report.unsupported.has('ActiveX controls') &&
				!report.unsupported.has('form controls') &&
				report.headerDrawingId !== report.legacyDrawingId;
			actions.set(sheets.length, {
				...(drawingPart ? { drawing: drawingPart } : {}),
				...(vml && buttons ? { vml } : {}),
			});
		}
		sheetIndex.set(index, sheets.length);
		sheets.push(sheet);
		reports.push({ name: entry.name, report });
	});
	if (!sheets.length) {
		sheets.push(createWorksheet('Sheet1', 1));
		warn('The .xlsb file has no worksheets; an empty sheet was added.');
	}
	workbook.sheets = sheets;
	workbook.activeSheet = sheetIndex.get(book.activeTab) ?? 0;
	for (const resolve of deferred) resolve();
	deferred.length = 0;
	tables.attach(workbook, reports.some(({ report }) => report.phonetic) ? styles.fonts : undefined);
	workbook.definedNames = readNames(book, sheetIndex, tables, workbook, warn);
	let caches: Map<number, BinaryCache> | undefined;
	if (pivots.size) {
		const { loadBinaryPivots } = await import('./pivots');
		caches = loadBinaryPivots(workbook, source, book, bookPart, pivots, styles.formats, max, warn);
	}
	if (drawings.size || charts?.sheets.size) {
		const { loadBinaryDrawings } = await import('./drawings');
		await loadBinaryDrawings(workbook, source, drawings, warn, remapChart, charts, controlFrames);
	}
	if (printImages.size) {
		const { attachPrintImages } = await import('./print-images');
		attachPrintImages(workbook, source, printImages);
	}
	if (legacyDrawings.size) {
		const { loadBinaryButtons } = await import('./buttons');
		loadBinaryButtons(workbook, source, legacyDrawings, max, warn, pictures);
	}
	if (activeX.size) {
		const { attachActiveX } = await import('./active-x');
		attachActiveX(workbook, source, activeX, pictures, controlFrames, warn);
	}
	if (objects.size || pictures.size) {
		const { attachBinaryObjects } = await import('./objects');
		await attachBinaryObjects(workbook, source, objects, pictures, warn);
	}
	const customXml = [...rels.values()].some((rel) => rel.type === RELATIONSHIP_TYPES.customXml);
	const connections = [...rels.values()].some((rel) => rel.type === RELATIONSHIP_TYPES.connections);
	if (
		book.windows?.length ||
		charts?.sheets.size ||
		drawings.size ||
		customXml ||
		threads.size ||
		connections
	) {
		const { attachWorkbookWindows } = await import('./project-windows');
		attachWorkbookWindows(workbook, book, sheetIndex);
	}
	if (customXml || threads.size) {
		const { retainWorkbookData } = await import('./workbook-data');
		retainWorkbookData(workbook, source, bookPart, threads, warn);
	}
	if (connections || tables.queries.length || queries.size) {
		const { attachQueries } = await import('./project-queries');
		attachQueries(workbook, source, bookPart, queries, tables.queries, max, warn);
	}
	workbook.properties = readProperties(
		textOf(source, source.targetOfType('', RELATIONSHIP_TYPES.coreProperties)),
		textOf(source, source.targetOfType('', RELATIONSHIP_TYPES.extendedProperties)),
		textOf(source, source.targetOfType('', RELATIONSHIP_TYPES.customProperties)),
		warn,
	);
	liftPrintAreas(workbook);
	readFilteredRows(workbook);
	readTableFilteredRows(workbook);
	report(reports, warn);
	if (
		slicerSheets.size ||
		[...rels.values()].some((rel) => ['slicerCache', 'timelineCache'].includes(kind(rel.type))) ||
		sheets.some((s) => s.drawings.some((d) => d.kind === 'slicer' || d.kind === 'timeline'))
	) {
		const { loadBinarySlicers } = await import('./slicers');
		loadBinarySlicers(workbook, source, bookPart, slicerSheets, caches, max, warn);
	}
	if (workbook.vba?.trusted) rememberProjectSheets(workbook);
	if (
		keepSource &&
		source.contentType(bookPart)?.toLowerCase() ===
			'application/vnd.ms-excel.sheet.binary.macroenabled.main'
	)
		rememberBinaryPackage(workbook, {
			original,
			limits: resolved,
			main: bookPart,
			worksheets: worksheetParts,
			actions,
			formulaSheets: formulaSheetIndexes(book, sheetIndex, worksheetParts),
			chartSheets: chartSheetParts,
			tabPositions: sheetIndex,
			xfMap: styles.xfMap,
			fonts: structuredClone(styles.fonts),
			...(stylesPart &&
			source.contentType(stylesPart)?.toLowerCase() === 'application/vnd.ms-excel.styles'
				? { styles: stylesPart }
				: {}),
			indexes: worksheetIndexes(source, worksheetParts.values()),
			// Renumbering the SST requires every potential consumer. Unsupported
			// tabs can still be preserved byte-for-byte on numeric edits.
			...(sheetIndex.size === book.sheets.length &&
			allWorksheetsTyped &&
			stringsPart &&
			source.contentType(stringsPart)?.toLowerCase() === 'application/vnd.ms-excel.sharedstrings'
				? { strings: stringsPart }
				: {}),
		});
	return workbook;
}

const textOf = (source: SourceIndex, part: string | undefined) =>
	part ? source.text(part) : undefined;

/** Defined names, their formulas decoded; `_xlfn.` function names are internal and skipped. */
function readNames(
	book: XlsbBook,
	sheetIndex: ReadonlyMap<number, number>,
	tables: BinaryTables,
	workbook: Workbook,
	warn: (message: string) => void,
): DefinedName[] {
	const names: DefinedName[] = [];
	const context = formulaContext(book, -1, tables);
	let skipped = 0;
	for (const entry of book.names) {
		if (entry.function && entry.name.startsWith('_xlfn.')) continue;
		// XLM macro sheets are not converted. An absent VBA project must not
		// leave a shortcut that could resolve to another open project's procedure.
		if (entry.procedure === 'xlm' || (entry.procedure === 'vba' && !workbook.vba?.trusted)) {
			workbook.requiresMacroCopy = true;
			warn('Macro names without a converted macro sheet or VBA project were omitted.');
			continue;
		}
		const local = entry.sheet === undefined ? undefined : sheetIndex.get(entry.sheet);
		const owner = entry.sheet === undefined ? context : formulaContext(book, entry.sheet, tables);
		const text = decodeFormula(entry.rgce, entry.extra, owner);
		if (text === undefined || (entry.sheet !== undefined && local === undefined)) {
			if (entry.procedure) workbook.requiresMacroCopy = true;
			skipped++;
			continue;
		}
		const name: DefinedName = {
			name: entry.builtin ? `_xlnm.${entry.name}` : entry.name,
			formula: stripFuturePrefixes(text),
		};
		if (local !== undefined) name.localSheet = local;
		if (entry.hidden) name.hidden = true;
		if (entry.comment) name.comment = entry.comment;
		if (entry.attributes) name.extra = entry.attributes;
		names.push(name);
	}
	if (skipped)
		warn(
			`${plural(skipped, 'defined name')} could not be decoded from the .xlsb file and ${skipped === 1 ? 'was' : 'were'} skipped.`,
		);
	return names;
}

/** One warning per kind of loss, naming the sheets for features the model does not get. */
function report(
	reports: readonly { name: string; report: SheetReport }[],
	warn: (message: string) => void,
): void {
	let undecoded = 0;
	let missing = 0;
	let phonetic = false;
	for (const { name, report } of reports) {
		undecoded += report.undecodedFormulas;
		missing += report.missingStrings;
		phonetic ||= !!report.phoneticLoss;
		if (report.unsupported.size)
			warn(
				`Sheet "${name}" has ${list([...report.unsupported])} that the .xlsb import does not load. Converted copies omit these features. Keep the original file.`,
			);
	}
	if (undecoded)
		warn(
			`${plural(undecoded, 'formula')} could not be decoded from the .xlsb file (for example external references) and ${undecoded === 1 ? 'is' : 'are'} kept as cached values.`,
		);
	if (missing) warn(`${plural(missing, 'cell')} refer to a missing shared string and are empty.`);
	if (phonetic) warn('Some phonetic guides or their formatting could not be converted from .xlsb.');
}
