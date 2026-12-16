import { WORKSHEET_CHILD_ORDER } from './worksheet-children';
import { RELATIONSHIP_TYPES } from '../../opc/index';
import { LiteDeclinedError, elements, relAttr, type XmlElement } from '../../xml/index';
import { parseRange } from '../address';
import type { DifferentialStyle, Hyperlink, Worksheet } from '../model';
import { createWorksheet, DEFAULT_ROW_HEIGHT } from '../workbook';
import { attachThreads, parseLegacyComments } from './comments';
import { readConditionalFormats } from './conditional';
import { readDataValidations } from './data-validations';
import { readValidationExtensions } from '../validation-extensions';
import { readConditionalExtensions } from '../conditional-extensions';
import { parseDrawing } from './drawing';
import { readEmbeddedDeclarations } from './local-object';
import { attachFormControls } from './form-control';
import { readNamedSheetViews } from './named-sheet-views';
import { readCustomSheetViews } from './custom-views';
import { imageContentType } from '../../drawingml/image-content-type';
import { readHeaderFooterImages } from './header-footer-images';
import { parseReadOnlyDataXml } from './limits';
import type { SourceIndex } from './package';
import { readSheetData, type CellContext } from './sheet-data';
import { splitSheetData, type SplitSheetData } from './sheet-data-source';
import {
	readAutoFilter,
	readColumns,
	readFitToPage,
	readPageSetup,
	readProtection,
	readSheetFormat,
	readSheetView,
	readWindowViews,
	readTabColor,
} from './sheet-props';
import { readIgnoredErrors } from './ignored-errors';
import { readScenarios } from './scenarios';
import { readSortState } from './sort-state';
import { readPrintOptions } from './print-options';
import { parseTable } from './tables';
import { att, xAtt, outerXml, selfContainedXml, xChildren } from './xml-util';

export interface SheetContext extends CellContext {
	source: SourceIndex;
	dxfs: readonly DifferentialStyle[];
	persons: ReadonlyMap<string, string>;
	/** `XlsxLoadLimits.maxXmlElements`; left out, `parseDataXml` applies the default. */
	maxXmlElements?: number;
}

/**
 * Elements the model represents but whose source XML is kept under `source:<name>` in
 * {@link Worksheet.preserved}, so a save can write the original back when the modelled part of
 * it did not change (keeping attributes the model does not carry).
 */
export const SNAPSHOT_ELEMENTS = [
	'sheetPr',
	'sheetViews',
	'sheetFormatPr',
	'sheetProtection',
	'autoFilter',
	'pageMargins',
	'pageSetup',
	'headerFooter',
] as const;
export const snapshotKey = (local: string) => `source:${local}`;

/** The imported worksheet leaves its row default to the application. */
export const hasImplicitDefaultRowHeight = (sheet: Worksheet): boolean =>
	!!sheet.partName &&
	sheet.defaultRowHeight === DEFAULT_ROW_HEIGHT &&
	!sheet.format?.customHeight &&
	!sheet.preserved.has(snapshotKey('sheetFormatPr'));

/** Elements written from the model; never kept verbatim. */
const MODELLED = new Set([
	'dimension',
	'cols',
	'sheetData',
	'mergeCells',
	'conditionalFormatting',
	'dataValidations',
	'hyperlinks',
	'printOptions',
	'drawing',
	'legacyDrawing',
	'tableParts',
	'scenarios',
	'customSheetViews',
	'ignoredErrors',
]);

/** An element outside the worksheet schema cannot be written back in place, so it is reported. */
function reportUnplaceable(ctx: SheetContext, sheet: string, element: string): void {
	ctx.warn(
		`Sheet "${sheet}": the element "${element}" is not part of the worksheet schema and is dropped on save.`,
	);
}

function keep(sheet: Worksheet, key: string, xml: string): void {
	const list = sheet.preserved.get(key);
	if (list) list.push(xml);
	else sheet.preserved.set(key, [xml]);
}

/** The local name an `mc:AlternateContent` stands in for (its first choice's content). */
function alternateContentName(node: XmlElement): string | undefined {
	const choice = elements(node)[0];
	return choice ? (elements(choice)[0]?.localName ?? undefined) : undefined;
}

function readHyperlinks(
	ctx: SheetContext,
	partName: string,
	node: XmlElement | undefined,
): Hyperlink[] {
	if (!node) return [];
	const rels = ctx.source.rels(partName);
	const out: Hyperlink[] = [];
	for (const link of xChildren(node, 'hyperlink')) {
		const range = parseRange(att(link, 'ref') ?? '');
		if (!range) continue;
		const hyperlink: Hyperlink = { range };
		const rel = rels.get(relAttr(link, 'id') ?? '');
		if (rel) hyperlink.target = rel.target;
		const location = att(link, 'location');
		if (location) hyperlink.location = location;
		const tooltip = xAtt(link, 'tooltip');
		if (tooltip) hyperlink.tooltip = tooltip;
		const display = xAtt(link, 'display');
		if (display) hyperlink.display = display;
		out.push(hyperlink);
	}
	return out;
}

function readTables(
	ctx: SheetContext,
	partName: string,
	node: XmlElement | undefined,
	sheet: Worksheet,
): void {
	if (!node) return;
	const rels = ctx.source.rels(partName);
	for (const part of xChildren(node, 'tablePart')) {
		const rel = rels.get(relAttr(part, 'id') ?? '');
		const target = rel ? ctx.source.target(partName, rel) : undefined;
		const xml = target ? ctx.source.text(target) : undefined;
		const table = target && xml ? parseTable(xml, target, ctx.dxfs) : undefined;
		if (table) sheet.tables.push(table);
		else ctx.warn('A table part could not be read and was dropped.');
	}
}

function readComments(ctx: SheetContext, partName: string, sheet: Worksheet): void {
	const legacyPart = ctx.source.targetOfType(partName, RELATIONSHIP_TYPES.comments);
	const threadedPart = ctx.source.targetOfType(partName, RELATIONSHIP_TYPES.threadedComment);
	const personsPart = ctx.source.targetOfType(
		ctx.source.workbookPart() ?? '',
		RELATIONSHIP_TYPES.person,
	);
	sheet.comments = parseLegacyComments(legacyPart ? ctx.source.text(legacyPart) : undefined);
	const xml = threadedPart && ctx.source.text(threadedPart);
	if (xml)
		attachThreads(sheet, xml, ctx.persons, personsPart ? ctx.source.text(personsPart) : undefined);
}

/** Reads one worksheet part. */
export function parseWorksheet(
	ctx: SheetContext,
	partName: string,
	name: string,
	sheetId: number,
): Worksheet {
	const xml = ctx.source.text(partName);
	if (!xml) {
		const sheet = createWorksheet(name, sheetId);
		sheet.partName = partName;
		ctx.warn(`Sheet "${name}" has no part ${partName}; it was loaded empty.`);
		return sheet;
	}
	const split = splitSheetData(xml);
	if (split) {
		try {
			return readWorksheet(ctx, partName, name, sheetId, split.xml, split);
		} catch (error) {
			// The light reader met markup it leaves to the XML parser part way through the rows: the
			// part is read again whole (warnings are kept once, so none is repeated).
			if (!(error instanceof LiteDeclinedError)) throw error;
		}
	}
	return readWorksheet(ctx, partName, name, sheetId, xml);
}

/** Reads a worksheet part and the separated cell data when the part was split. */
function readWorksheet(
	ctx: SheetContext,
	partName: string,
	name: string,
	sheetId: number,
	xml: string,
	split?: SplitSheetData,
): Worksheet {
	const sheet = createWorksheet(name, sheetId);
	sheet.partName = partName;
	const root = parseReadOnlyDataXml(xml, 'XLSX worksheet', ctx.maxXmlElements).documentElement;
	const byName = new Map<string, XmlElement>();
	const cfBlocks: XmlElement[] = [];
	for (const node of elements(root)) {
		const local = node.localName ?? '';
		if (local === 'conditionalFormatting') cfBlocks.push(node);
		else if (!byName.has(local)) byName.set(local, node);
		if ((SNAPSHOT_ELEMENTS as readonly string[]).includes(local))
			keep(sheet, snapshotKey(local), outerXml(node));
		else if (local === 'AlternateContent') {
			const inner = alternateContentName(node);
			if (!WORKSHEET_CHILD_ORDER.includes(inner ?? local))
				reportUnplaceable(ctx, name, inner ?? local);
			keep(sheet, inner ?? local, selfContainedXml(node));
		} else if (!MODELLED.has(local)) {
			if (!WORKSHEET_CHILD_ORDER.includes(local)) reportUnplaceable(ctx, name, local);
			keep(sheet, local, selfContainedXml(node));
		}
	}
	const sheetPr = byName.get('sheetPr');
	const codeName = att(sheetPr, 'codeName');
	if (codeName) sheet.codeName = codeName;
	const tabColor = readTabColor(sheetPr, ctx.palette);
	if (tabColor) sheet.tabColor = tabColor;
	sheet.view = readSheetView(byName.get('sheetViews'));
	const windowViews = readWindowViews(byName.get('sheetViews'));
	if (windowViews.length) sheet.windowViews = windowViews;
	const format = readSheetFormat(byName.get('sheetFormatPr'));
	sheet.defaultRowHeight = format.defaultRowHeight;
	if (format.defaultColWidth !== undefined) sheet.defaultColWidth = format.defaultColWidth;
	if (format.format) sheet.format = format.format;
	sheet.columns = readColumns(byName.get('cols'), ctx.xfMap);
	const data = byName.get('sheetData');
	if (data) readSheetData(ctx, split?.rows ?? elements(data), sheet, split?.plain);
	const protection = readProtection(byName.get('sheetProtection'));
	if (protection) sheet.protection = protection;
	const autoFilter = readAutoFilter(byName.get('autoFilter'), ctx.dxfs);
	if (autoFilter) sheet.autoFilter = autoFilter;
	const sortState = readSortState(byName.get('sortState'), ctx.dxfs);
	if (sortState) sheet.sortState = sortState;
	sheet.merges = xChildren(byName.get('mergeCells') ?? root, 'mergeCell')
		.map((node) => parseRange(att(node, 'ref') ?? ''))
		.filter((range) => range !== undefined);
	sheet.conditionalFormats = readConditionalFormats(cfBlocks, ctx.dxfs, ctx.palette, (m) =>
		ctx.warn(m),
	);
	const ignored = readIgnoredErrors(byName.get('ignoredErrors'));
	if (ignored.length) sheet.ignoredErrors = ignored;
	const scenarios = readScenarios(byName.get('scenarios'));
	if (scenarios) sheet.scenarios = scenarios;
	sheet.dataValidations = readDataValidations(byName.get('dataValidations'));
	readValidationExtensions(sheet);
	readConditionalExtensions(sheet);
	sheet.hyperlinks = readHyperlinks(ctx, partName, byName.get('hyperlinks'));
	const page = readPageSetup(
		byName.get('pageMargins'),
		byName.get('pageSetup'),
		byName.get('headerFooter'),
		readFitToPage(sheetPr),
	);
	if (page) sheet.pageSetup = page;
	const customViews = byName.get('customSheetViews');
	if (customViews) sheet.customViews = readCustomSheetViews(customViews);
	const hfImages = readHeaderFooterImages(ctx.source, partName, byName.get('legacyDrawingHF'));
	if (hfImages) sheet.headerFooterImages = hfImages;
	const printOptions = readPrintOptions(byName.get('printOptions'));
	if (printOptions) sheet.printOptions = printOptions;
	const picture = byName.get('picture');
	const pictureId = relAttr(picture, 'id');
	const pictureRel = pictureId ? ctx.source.rels(partName).get(pictureId) : undefined;
	if (pictureId && pictureRel?.type === RELATIONSHIP_TYPES.image) {
		const image = ctx.source.target(partName, pictureRel);
		if (image && ctx.source.has(image)) {
			sheet.backgroundPicture = {
				partName: image,
				contentType: ctx.source.contentType(image) ?? imageContentType(image),
			};
			sheet.preserved.delete('picture');
			sheet.preserved.set('source:backgroundPicture', [pictureId]);
		}
	}
	const drawing = byName.get('drawing');
	if (drawing) {
		const rel = ctx.source.rels(partName).get(relAttr(drawing, 'id') ?? '');
		const target = rel ? ctx.source.target(partName, rel) : undefined;
		if (target) {
			const oleObjects = byName.get('oleObjects');
			const embedded = oleObjects
				? readEmbeddedDeclarations(ctx.source, partName, oleObjects)
				: undefined;
			sheet.drawings = parseDrawing(ctx.source, target, (m) => ctx.warn(m), embedded);
			if (oleObjects && embedded?.read.size) {
				for (const item of embedded.read) oleObjects.removeChild(item.node);
				if (elements(oleObjects).length)
					sheet.preserved.set('oleObjects', [selfContainedXml(oleObjects)]);
				else sheet.preserved.delete('oleObjects');
				sheet.preserved.set(
					'source:localObjectRels',
					[...embedded.read].flatMap((item) => item.relationIds),
				);
			}
		}
	}
	readComments(ctx, partName, sheet);
	if (drawing || byName.has('legacyDrawing'))
		attachFormControls(
			ctx.source,
			partName,
			root,
			sheet,
			byName.get('legacyDrawing'),
			ctx.maxXmlElements,
		);
	readTables(ctx, partName, byName.get('tableParts'), sheet);
	const named = readNamedSheetViews(
		ctx.source,
		partName,
		ctx.maxXmlElements,
		() => {
			sheet.preserved.set('source:lockedSheetViews', ['1']);
			ctx.warn('Unreadable or conflicting named sheet views are preserved without editing.');
		},
		sheet,
	);
	if (named.length) sheet.namedSheetViews = named;
	return sheet;
}
