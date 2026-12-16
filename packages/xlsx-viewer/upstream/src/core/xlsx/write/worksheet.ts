import { refreshFormControlParts } from './form-control';
import { copiedControls } from './copied-controls';
import { copyPrintParts } from './copied-print';
import { copyQueries } from './copied-queries';
import {
	movedControlsFragments,
	removedControlIds,
	removedControlLinks,
} from './form-control-anchor';
import { NAMED_SHEET_VIEW_REL } from '../read/named-sheet-views';
import { writeNamedSheetViews } from './named-sheet-views';
import { isFormControl } from '../read/form-control';
import { RELATIONSHIP_TYPES } from '../../opc/index';
import { NS } from '../../xml/index';
import { formatRange } from '../address';
import type { Worksheet } from '../model';
import { CONTENT_TYPES } from '../read/package';
import { printOptionsXml } from '../read/print-options';
import { conditionalFormatsXml } from './conditional';
import { dataValidationsXml } from './data-validations';
import { validationExtensionsXml } from '../validation-extensions';
import { conditionalExtensionsXml } from '../conditional-extensions';
import { RelationshipSet } from './package-writer';
import { relativeTarget } from './drawing';
import { pageXml } from './page-setup';
import { reusableSheetDataXml } from './sheet-data-cache';
import {
	sourceRelIds,
	writeComments,
	writeSheetDrawing,
	writeTables,
	type SaveContext,
} from './sheet-parts';
import { sheetSortStateXml } from './sort-state';
import {
	autoFilterXml,
	colsXml,
	dimensionXml,
	mergeCellsXml,
	protectionXml,
	sheetFormatXml,
	sheetPrXml,
	sheetViewsXml,
} from './sheet-props';
import { scenariosXml } from './scenarios';
import { customSheetViewsXml } from './custom-views';
import { ignoredErrorsXml } from './ignored-errors';
import { WORKSHEET_CHILD_ORDER as ORDER } from '../read/worksheet-children';
import { XML_HEADER, attrs, inlineFragment, xstring } from './xml-out';

export type { SaveContext } from './sheet-parts';

/** Relationship types the writer regenerates from the model instead of keeping. */
const REGENERATED = new Set<string>([
	RELATIONSHIP_TYPES.hyperlink,
	RELATIONSHIP_TYPES.comments,
	RELATIONSHIP_TYPES.threadedComment,
	RELATIONSHIP_TYPES.table,
	RELATIONSHIP_TYPES.drawing,
]);

const NS_XR2 = 'http://schemas.microsoft.com/office/spreadsheetml/2015/revision2';

/** Writes one worksheet part with its relationships and dependent parts. */
export function writeWorksheet(
	ctx: SaveContext,
	sheet: Worksheet,
	index: number,
	partName: string,
	copiedDrawing?: string,
): void {
	const { writer, source } = ctx;
	const rels = new RelationshipSet();
	let sourceDrawing = copiedDrawing;
	const copiedSheet = sheet.preserved.get('source:copiedSheet')?.[0];
	if (copiedSheet && !sheet.partName) copyQueries(ctx, copiedSheet, partName, rels);
	if (source && sheet.partName && source.has(sheet.partName)) {
		const ids = sourceRelIds(source, sheet.partName);
		const removedLinks = removedControlLinks(sheet);
		const localObjectRels = new Set(sheet.preserved.get('source:localObjectRels'));
		if (localObjectRels.size)
			for (const [key, fragments] of sheet.preserved) {
				if (key.startsWith('source:')) continue;
				for (const xml of fragments)
					for (const match of xml.matchAll(/\br:(?:id|embed|link|pict)="([^"]*)"/g))
						localObjectRels.delete(match[1] ?? '');
			}
		for (const [id, rel] of source.rels(sheet.partName)) {
			if (
				removedLinks.has(id) &&
				(rel.type === RELATIONSHIP_TYPES.control || rel.type.endsWith('/ctrlProp'))
			)
				continue;
			if (sheet.namedViewsChanged && rel.type === NAMED_SHEET_VIEW_REL) continue;
			const target = source.target(sheet.partName, rel);
			if (
				rel.type === RELATIONSHIP_TYPES.pivotTable &&
				target &&
				sheet.preserved.get('source:pivotTables')?.includes(target)
			)
				continue;
			if (rel.type === RELATIONSHIP_TYPES.drawing && id === ids.drawing) sourceDrawing = target;
			if (target && ctx.workbook.slicers?.removedParts?.includes(target)) continue;
			if (
				REGENERATED.has(rel.type) ||
				localObjectRels.has(id) ||
				sheet.preserved.get('source:backgroundPicture')?.includes(id) ||
				(rel.type === RELATIONSHIP_TYPES.vmlDrawing && id === ids.legacy)
			)
				continue;
			rels.keep(id, rel);
			if (target) writer.carry(target);
		}
	}
	const blocks = new Map<string, string>();
	writeNamedSheetViews(ctx, sheet, partName, rels);
	const headerText = new Map<string, string>();
	const formulas = new Map<string, string>();
	const tableParts = writeTables(ctx, sheet, partName, rels, headerText, formulas);
	blocks.set('sheetPr', sheetPrXml(sheet));
	blocks.set('dimension', dimensionXml(sheet));
	blocks.set('sheetViews', sheetViewsXml(sheet, index === ctx.workbook.activeSheet));
	blocks.set('sheetFormatPr', sheetFormatXml(sheet));
	blocks.set('cols', colsXml(sheet, ctx.workbook.styles.length));
	blocks.set(
		'sheetData',
		reusableSheetDataXml(
			{
				strings: ctx.strings,
				styleCount: ctx.workbook.styles.length,
				headerText,
				formulas,
				...(ctx.dynamicArrays ? { dynamicArrays: ctx.dynamicArrays } : {}),
				...(ctx.metadata ? { metadata: ctx.metadata } : {}),
				...(ctx.richValues ? { richValues: ctx.richValues } : {}),
			},
			sheet,
		),
	);
	blocks.set('sheetProtection', protectionXml(sheet));
	blocks.set('scenarios', scenariosXml(sheet.scenarios));
	blocks.set('customSheetViews', customSheetViewsXml(sheet.customViews));
	blocks.set('autoFilter', autoFilterXml(sheet, ctx.styles));
	blocks.set('sortState', sheetSortStateXml(sheet, ctx.styles));
	blocks.set('mergeCells', mergeCellsXml(sheet));
	blocks.set('ignoredErrors', ignoredErrorsXml(sheet.ignoredErrors));
	blocks.set('conditionalFormatting', conditionalFormatsXml(sheet.conditionalFormats, ctx.styles));
	blocks.set('dataValidations', dataValidationsXml(sheet.dataValidations));
	const links = sheet.hyperlinks.map((link) => {
		const id = link.target ? rels.add(RELATIONSHIP_TYPES.hyperlink, link.target, true) : undefined;
		return `<hyperlink${attrs({ ref: formatRange(link.range), 'r:id': id, location: link.location, tooltip: xstring(link.tooltip), display: xstring(link.display) })}/>`;
	});
	blocks.set('hyperlinks', links.length ? `<hyperlinks>${links.join('')}</hyperlinks>` : '');
	const page = pageXml(sheet);
	if (!sheet.partName) copyPrintParts(ctx, sheet, partName, rels, index, page, blocks);
	blocks.set('printOptions', printOptionsXml(sheet.printOptions));
	blocks.set('pageMargins', page.margins);
	// A copied sheet (or one whose source rels are gone) must not point at relationships it lacks.
	blocks.set(
		'pageSetup',
		page.setup.replace(/\sr:id="([^"]*)"/, (attr, id: string) =>
			rels.entries.get(id)?.type === RELATIONSHIP_TYPES.printerSettings ? attr : '',
		),
	);
	blocks.set('headerFooter', page.headerFooter);
	const picture = sheet.backgroundPicture;
	const pictureBytes = picture && source?.bytes(picture.partName);
	if (picture && !pictureBytes?.length)
		throw new Error(`Cannot save the missing background picture on "${sheet.name}".`);
	if (picture && pictureBytes) {
		if (!writer.has(picture.partName))
			writer.add(picture.partName, pictureBytes, picture.contentType);
		const id = rels.ensure(RELATIONSHIP_TYPES.image, relativeTarget(partName, picture.partName));
		blocks.set('picture', `<picture r:id="${id}"/>`);
	}
	const copied = copiedControls(ctx, sheet, partName, rels, index);
	const drawingSheet = copied?.drawingSheet ?? sheet;
	const drawing = writeSheetDrawing(ctx, drawingSheet, partName, rels, sourceDrawing);
	blocks.set('drawing', drawing.drawing);
	blocks.set('oleObjects', drawing.oleObjects);
	refreshFormControlParts(writer, ctx.workbook, drawingSheet, copied?.parts);
	blocks.set(
		'legacyDrawing',
		writeComments(ctx, drawingSheet, index, partName, rels, copied?.base),
	);
	blocks.set('tableParts', tableParts);
	ctx.pivots?.writeSheet(writer, sheet, partName, rels);
	const extensions = validationExtensionsXml(
		sheet,
		conditionalExtensionsXml(sheet),
		(ctx.validationIds ??= new Set()),
	);
	blocks.set(
		'extLst',
		ctx.slicers?.active ? ctx.slicers.writeSheet(sheet, partName, rels, extensions) : extensions,
	);
	for (const [key, list] of drawingSheet.preserved) {
		if (
			key.startsWith('source:') ||
			!ORDER.includes(key) ||
			(blocks.get(key) ?? '') !== '' ||
			key === 'extLst'
		)
			continue;
		const fragments =
			key === 'controls'
				? movedControlsFragments(
						list,
						drawingSheet.drawings.filter(isFormControl),
						copied ? undefined : removedControlIds(sheet),
					)
				: list;
		const valid = fragments.filter((xml) =>
			[...xml.matchAll(/\br:(?:id|embed|link|pict)="([^"]*)"/g)].every((m) =>
				rels.entries.has(m[1] ?? ''),
			),
		);
		if ((key === 'controls' || key === 'oleObjects') && valid.length !== fragments.length)
			throw new Error(`Cannot save a missing control or object relationship on "${sheet.name}".`);
		blocks.set(key, valid.map(inlineFragment).join(''));
	}
	const body = ORDER.map((name) => inlineFragment(blocks.get(name) ?? '')).join('');
	const root = `<worksheet xmlns="${NS.x}" xmlns:r="${NS.r}" xmlns:mc="${NS.mc}" mc:Ignorable="x14ac xr xr2 xr3" xmlns:x14ac="${NS.x14ac}" xmlns:xr="${NS.xr}" xmlns:xr2="${NS_XR2}" xmlns:xr3="${NS.xr3}">`;
	writer.add(partName, `${XML_HEADER}${root}${body}</worksheet>`, CONTENT_TYPES.worksheet);
	writer.rels(partName, rels);
}
