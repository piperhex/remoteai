import { mapCharts } from '../drawing-charts';
import { RELATIONSHIP_TYPES } from '../../opc/index';
import type { FormControlObject, Workbook, Worksheet } from '../model';
import { movedControlsVml, removedControlIds } from './form-control-anchor';
import { newButtonDrawing } from './form-buttons';
import { linkedVmlControls } from './form-control';
import {
	mergeComments,
	parseLegacyComments,
	parsePersons,
	parseThreadedComments,
	threadedCommentEnvelope,
} from '../read/comments';
import { parseDrawing } from '../read/drawing';
import { NoteBoxes } from '../read/note-box';
import { CONTENT_TYPES, type SourceIndex } from '../read/package';
import { parseTable } from '../read/tables';
import { xlsxChartKit } from '../chart-engine';
import { commentParts, type PersonRegistry } from './comments';
import { CommentIds } from './comment-ids';
import { createGridMetrics } from '../layout/metrics';
import { relativeTarget, savedDrawingShape, writeDrawing } from './drawing';
import { embeddedObjectXml, mergeOleObjects } from './local-object';
import type { MetadataPlan } from './metadata';
import type { PackageWriter, RelationshipSet } from './package-writer';
import type { SharedStringTable } from './shared-strings';
import { sameModel } from './snapshot';
import type { StyleWriter } from './styles';
import { stripNoteShapes, vmlAllocatorFor, vmlIdmapBlocks } from './vml-ids';
import { unresolvedTable } from './sort-state';
import { sourceRelIds, sourceVmlPart } from './source-rel-ids';

export { sourceRelIds };
import { patchTableXml } from './table-patch';
import { copyQueries } from './copied-queries';
import { resolveTableColumns, resolveTableNames, tableXml, totalsRowFormulas } from './tables';

/** Worksheet dependents: comments (+ VML, threads), tables and the drawing part. */
export interface SaveContext {
	pivots?: import('../pivot/write').PivotWritePlan;
	slicers?: import('../slicer/write-plan').SlicerWritePlan;
	writer: PackageWriter;
	workbook: Workbook;
	source: SourceIndex | undefined;
	styles: StyleWriter;
	strings: SharedStringTable;
	persons: PersonRegistry;
	commentIds?: CommentIds;
	/** Part names of the source package, avoided when naming new parts. */
	reserved: ReadonlySet<string>;
	tableIds: Set<number>;
	/** Revision identities already written by x14 validation rules, including copied sheets. */
	validationIds?: Set<string>;
	/** Set when a threaded comment part was written or kept. */
	threaded: { used: boolean };
	/** Set when a dynamic-array formula was written (see `DYNAMIC_ARRAY_METADATA_XML`). */
	dynamicArrays?: { used: boolean };
	/**
	 * The cell metadata plan (`new MetadataPlan(sourceMetadataXml)`); when present the source
	 * `xl/metadata.xml` is kept and cells write their `vm` and source `cm` indices.
	 */
	metadata?: MetadataPlan;
	richValues?: import('./rich-values').RichValueWritePlan;
}

export function writeComments(
	ctx: SaveContext,
	sheet: Worksheet,
	index: number,
	partName: string,
	rels: RelationshipSet,
	copiedVml?: string,
): string {
	const { writer, source } = ctx;
	const name = (pattern: (n: number) => string) => writer.uniqueName(pattern, ctx.reserved);
	const fromSource = source && sheet.partName && source.has(sheet.partName);
	const sourceThreaded = fromSource
		? source.targetOfType(sheet.partName ?? '', RELATIONSHIP_TYPES.threadedComment)
		: undefined;
	const threadEnvelope =
		sheet.threadedCommentsXml ??
		threadedCommentEnvelope(sourceThreaded ? source?.text(sourceThreaded) : undefined);
	const sourceVml = fromSource ? sourceVmlPart(source, sheet.partName ?? '') : undefined;
	const notes = new NoteBoxes();
	// Form controls and other non-comment shapes of the source drawing survive a regeneration.
	const kept =
		source && sourceVml && !writer.has(sourceVml)
			? stripNoteShapes(source.text(sourceVml) ?? '', notes)
			: undefined;
	// A moved form control takes its new place in its VML shape too.
	const controls = linkedVmlControls(
		ctx.workbook,
		sheet,
		sheet.drawings.filter((object): object is FormControlObject => object.kind === 'formControl'),
	);
	const removed = removedControlIds(sheet);
	const moved =
		removed.size > 0 ||
		controls.some((control) => control.moved || control.edited || control.assignmentEdited);
	const buttons = controls.filter((c) => c.vmlOnly && c.controlType !== 'other' && !c.activeX);
	let base = copiedVml && moved ? movedControlsVml(copiedVml, controls) : copiedVml;
	if (!base && kept?.kept) {
		const xml = moved ? movedControlsVml(kept.xml, controls, removed) : kept.xml;
		if (!removed.size || stripNoteShapes(xml).kept) base = xml;
	} else if (!base && buttons.length) {
		base = newButtonDrawing(sheet, buttons, vmlAllocatorFor(ctx, source), index + 1);
	}
	const writeVml = (xml: string) => {
		let vmlPart = sourceVml;
		if (base && vmlPart) {
			writer.carry(vmlPart);
			writer.add(vmlPart, xml, CONTENT_TYPES.vml);
		} else {
			vmlPart = name((n) => `xl/drawings/vmlDrawing${n}.vml`);
			const from =
				sheet.preserved.get('source:copiedSheet')?.[0] ??
				sheet.preserved.get('source:copiedControls')?.[0];
			const original = copiedVml && from && source && sourceVmlPart(source, from);
			if (original) writer.carry(original, vmlPart);
			writer.add(vmlPart, xml, CONTENT_TYPES.vml);
		}
		return `<legacyDrawing r:id="${rels.add(RELATIONSHIP_TYPES.vmlDrawing, relativeTarget(partName, vmlPart))}"/>`;
	};
	if (!sheet.comments.length) return base ? writeVml(base) : '';
	if (source && sheet.partName && source.has(sheet.partName)) {
		const legacyPart = source.targetOfType(sheet.partName, RELATIONSHIP_TYPES.comments);
		const threadedPart = source.targetOfType(sheet.partName, RELATIONSHIP_TYPES.threadedComment);
		const vmlPart = sourceVml;
		const personsPart = source.workbookPart()
			? source.targetOfType(source.workbookPart() ?? '', RELATIONSHIP_TYPES.person)
			: undefined;
		const before = mergeComments(
			parseLegacyComments(legacyPart ? source.text(legacyPart) : undefined),
			parseThreadedComments(
				threadedPart ? source.text(threadedPart) : undefined,
				parsePersons(personsPart ? source.text(personsPart) : undefined),
				personsPart ? source.text(personsPart) : undefined,
			),
		);
		notes.attach(before);
		const free = [legacyPart, threadedPart, vmlPart].every((p) => !p || !writer.has(p));
		const envelope = threadedCommentEnvelope(threadedPart ? source.text(threadedPart) : undefined);
		if (
			legacyPart &&
			vmlPart &&
			free &&
			!moved &&
			sameModel(before, sheet.comments) &&
			(sheet.threadedCommentsXml === undefined || sheet.threadedCommentsXml === envelope)
		) {
			writer.carry(legacyPart);
			writer.carry(vmlPart);
			rels.add(RELATIONSHIP_TYPES.comments, relativeTarget(partName, legacyPart));
			if (threadedPart) {
				writer.carry(threadedPart);
				rels.add(RELATIONSHIP_TYPES.threadedComment, relativeTarget(partName, threadedPart));
				ctx.threaded.used = true;
			}
			return `<legacyDrawing r:id="${rels.add(RELATIONSHIP_TYPES.vmlDrawing, relativeTarget(partName, vmlPart))}"/>`;
		}
	}
	const own = base ? vmlIdmapBlocks(base) : [];
	const layout = vmlAllocatorFor(ctx, source).allocate(sheet.comments.length, index + 1, own);
	const parts = commentParts(
		sheet.comments,
		index + 1,
		ctx.persons,
		sheet.name,
		{
			...layout,
			...(base ? { base } : {}),
		},
		{
			...(threadEnvelope ? { envelope: threadEnvelope } : {}),
			ids: (ctx.commentIds ??= new CommentIds(ctx.workbook)),
		},
		createGridMetrics(sheet, { zoom: 100 }),
	);
	const commentsPart = name((n) => `xl/comments${n}.xml`);
	writer.add(commentsPart, parts.comments, CONTENT_TYPES.comments);
	rels.add(RELATIONSHIP_TYPES.comments, relativeTarget(partName, commentsPart));
	if (parts.threaded) {
		const threadedPart = name((n) => `xl/threadedComments/threadedComment${n}.xml`);
		writer.add(threadedPart, parts.threaded, CONTENT_TYPES.threadedComments);
		rels.add(RELATIONSHIP_TYPES.threadedComment, relativeTarget(partName, threadedPart));
		ctx.threaded.used = true;
	}
	return writeVml(parts.vml);
}

export function writeTables(
	ctx: SaveContext,
	sheet: Worksheet,
	partName: string,
	rels: RelationshipSet,
	headerText: Map<string, string>,
	formulas: Map<string, string>,
): string {
	const ids: string[] = [];
	for (const [index, original] of sheet.tables.entries()) {
		const { writer, source } = ctx;
		const sourcePart = original.partName ?? original.copiedFrom;
		const sourceXml = sourcePart ? source?.text(sourcePart) : undefined;
		const before =
			sourceXml && original.partName ? parseTable(sourceXml, original.partName) : undefined;
		const { name, displayName } = resolveTableNames(original, before, index + 1);
		const table =
			name === original.name && displayName === original.displayName
				? original
				: { ...original, name, displayName };
		const { names, headerText: forced } = resolveTableColumns(sheet, table);
		for (const [key, text] of forced) headerText.set(key, text);
		const totals = totalsRowFormulas(sheet, table, names);
		for (const [key, formula] of totals) formulas.set(key, formula);
		let id = table.id;
		const unchanged =
			table.partName &&
			sourceXml &&
			!writer.has(table.partName) &&
			!ctx.tableIds.has(id) &&
			forced.size === 0 &&
			totals.size === 0 &&
			table === original &&
			sameModel(unresolvedTable(before), unresolvedTable(table));
		let part: string;
		if (unchanged && table.partName) {
			part = table.partName;
			writer.carry(part);
		} else {
			while (ctx.tableIds.has(id) || id < 1) id++;
			part =
				table.partName && !writer.has(table.partName)
					? table.partName
					: writer.uniqueName((n) => `xl/tables/table${n}.xml`, ctx.reserved);
			const patched = sourceXml
				? patchTableXml(sourceXml, sheet, table, id, names, ctx.styles)
				: undefined;
			if (table.copiedFrom && !table.partName) {
				if (!patched) throw new Error('The original Excel table is unavailable for copying.');
				copyQueries(ctx, table.copiedFrom, part);
			}
			const xml = patched ?? tableXml(table, id, names, ctx.styles, { sheet });
			// Query tables belong to the table part, not necessarily the sheet.
			// Keep its relationship graph even when the range or a header changed.
			if (sourceXml && table.partName === part && source?.rels(part).size) writer.carry(part);
			writer.add(part, xml, CONTENT_TYPES.table);
		}
		ctx.tableIds.add(id);
		ids.push(rels.add(RELATIONSHIP_TYPES.table, relativeTarget(partName, part)));
	}
	return ids.length
		? `<tableParts count="${ids.length}">${ids.map((id) => `<tablePart r:id="${id}"/>`).join('')}</tableParts>`
		: '';
}

export function writeSheetDrawing(
	ctx: SaveContext,
	sheet: Worksheet,
	partName: string,
	rels: RelationshipSet,
	sourceDrawing: string | undefined,
): { drawing: string; oleObjects: string } {
	const empty = { drawing: '', oleObjects: '' };
	const frames = sheet.drawings.filter((o) => o.kind !== 'formControl' || !o.vmlOnly);
	if (!frames.length && !sourceDrawing) return empty;
	const { writer, source } = ctx;
	const hasEmbedded = sheet.drawings.some((object) => object.kind === 'embeddedObject');
	if (sheet.partName && source && sourceDrawing && source.has(sourceDrawing) && !hasEmbedded) {
		const unchanged = sameModel(
			savedDrawingShape(parseDrawing(source, sourceDrawing, () => undefined)),
			savedDrawingShape(frames),
		);
		if (unchanged) {
			const target = writer.has(sourceDrawing)
				? writer.uniqueName((n) => `xl/drawings/drawing${n}.xml`, ctx.reserved)
				: sourceDrawing;
			writer.carry(sourceDrawing, target);
			return {
				drawing: `<drawing r:id="${rels.add(RELATIONSHIP_TYPES.drawing, relativeTarget(partName, target))}"/>`,
				oleObjects: '',
			};
		}
	}
	const target =
		sourceDrawing && !writer.has(sourceDrawing)
			? sourceDrawing
			: writer.uniqueName((n) => `xl/drawings/drawing${n}.xml`, ctx.reserved);
	const drawings = frames
		.filter((object) =>
			ctx.slicers?.keepsFrame(object.kind, 'name' in object ? (object.name ?? '') : ''),
		)
		.map((object) =>
			mapCharts(object, (chart) =>
				chart.copiedFrom || !chart.partName || !source?.has(chart.partName)
					? xlsxChartKit().chartWithCurrentCaches(ctx.workbook, sheet, chart)
					: chart,
			),
		);
	const entries: string[] = [];
	const wrote = writeDrawing(writer, target, drawings, sourceDrawing, {
		theme: ctx.workbook.theme,
		sheet,
		writeEmbedded: (object, id) => {
			const entry = embeddedObjectXml(
				writer,
				rels,
				(part) => relativeTarget(partName, part),
				sheet,
				object,
				id,
			);
			if (entry) entries.push(entry);
			return entry;
		},
	});
	if (!wrote) return empty;
	return {
		drawing: `<drawing r:id="${rels.add(RELATIONSHIP_TYPES.drawing, relativeTarget(partName, target))}"/>`,
		oleObjects: mergeOleObjects(entries, sheet.preserved.get('oleObjects') ?? []),
	};
}
