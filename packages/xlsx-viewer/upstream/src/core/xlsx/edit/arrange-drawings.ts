import { anchorToPixelBox, pixelBoxToAnchor } from '../layout/anchors';
import { createGridMetrics } from '../layout/metrics';
import type { DrawingObject } from '../model';
import { type EditContext, sheetAt } from './context';
import { NS, buildXml, elements, parseXml } from '../../xml/index';
import { holdsChart } from './group-tree';
import { editDrawings, isWorksheetShape } from './native-shapes';

export type DrawingAlignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export function reorderDrawing(
	ctx: EditContext,
	s: number,
	index: number,
	direction: -1 | 1,
): number {
	const sheet = sheetAt(ctx.workbook, s);
	const drawing = sheet.drawings[index];
	const destination = index + direction;
	if (!drawing || !sheet.drawings[destination]) return index;
	return editDrawings(ctx, s, direction === 1 ? 'Bring forward' : 'Send backward', () => {
		sheet.drawings.splice(index, 1);
		sheet.drawings.splice(destination, 0, drawing);
		return destination;
	});
}

export function alignDrawings(
	ctx: EditContext,
	s: number,
	indices: readonly number[],
	alignment: DrawingAlignment,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const metrics = createGridMetrics(sheet, { zoom: 100 });
	const items = [...new Set(indices)].flatMap((index) => {
		const drawing = sheet.drawings[index];
		return drawing && drawing.kind !== 'formControl'
			? [{ drawing, box: anchorToPixelBox(sheet, drawing.anchor, metrics) }]
			: [];
	});
	if (items.length < 2) return;
	const horizontal = alignment === 'left' || alignment === 'center' || alignment === 'right';
	const axis = horizontal ? 'x' : 'y';
	const size = horizontal ? 'w' : 'h';
	const start = Math.min(...items.map(({ box }) => box[axis]));
	const end = Math.max(...items.map(({ box }) => box[axis] + box[size]));
	const position = (span: number) => {
		if (alignment === 'left' || alignment === 'top') return start;
		if (alignment === 'right' || alignment === 'bottom') return end - span;
		return (start + end - span) / 2;
	};
	editDrawings(ctx, s, 'Align objects', () => {
		for (const { drawing, box } of items) {
			const point = position(box[size]);
			if (box[axis] !== point)
				drawing.anchor = pixelBoxToAnchor(
					sheet,
					{ ...box, [axis]: point },
					metrics,
					drawing.anchor,
				);
		}
	});
}

/**
 * Excel rotates and flips pictures, shapes, text boxes, connectors and groups, and refuses charts,
 * SmartArt and form controls (so also a group that holds a chart).
 */
export function canRotateDrawing(drawing: DrawingObject | undefined): boolean {
	if (drawing?.kind === 'image') return true;
	return isWorksheetShape(drawing) && !holdsChart(drawing.shape);
}

export function rotateDrawing(ctx: EditContext, s: number, index: number, degrees: number): void {
	const drawing = sheetAt(ctx.workbook, s).drawings[index];
	if (!drawing || !Number.isFinite(degrees) || !canRotateDrawing(drawing)) return;
	const rotated = (old: number) => (((old + degrees) % 360) + 360) % 360;
	if (isWorksheetShape(drawing)) {
		editDrawings(ctx, s, 'Rotate object', () => {
			drawing.shape.rotation = rotated(drawing.shape.rotation ?? 0);
			if (drawing.sourceXml) drawing.shapeEdit = { ...drawing.shapeEdit, transform: true };
		});
	} else if (drawing.kind === 'image') {
		editDrawings(ctx, s, 'Rotate object', () => {
			drawing.rotation = rotated(drawing.rotation ?? 0);
		});
	}
}

/** A mirror reverses the turn it is applied to: a shape turned 30 degrees and flipped reads 330. */
const mirrored = (rotation: number | undefined) => (360 - (rotation ?? 0)) % 360;

export function flipDrawing(
	ctx: EditContext,
	s: number,
	index: number,
	axis: 'horizontal' | 'vertical',
): void {
	const drawing = sheetAt(ctx.workbook, s).drawings[index];
	const horizontal = axis === 'horizontal';
	if (!canRotateDrawing(drawing)) return;
	if (isWorksheetShape(drawing)) {
		editDrawings(ctx, s, 'Flip object', () => {
			if (horizontal) drawing.shape.flipH = !drawing.shape.flipH;
			else drawing.shape.flipV = !drawing.shape.flipV;
			if (drawing.shape.rotation) drawing.shape.rotation = mirrored(drawing.shape.rotation);
			if (drawing.sourceXml) drawing.shapeEdit = { ...drawing.shapeEdit, transform: true };
		});
	} else if (drawing?.kind === 'image') {
		editDrawings(ctx, s, 'Flip object', () => {
			if (horizontal) drawing.flipH = !drawing.flipH;
			else drawing.flipV = !drawing.flipV;
			if (drawing.rotation) drawing.rotation = mirrored(drawing.rotation);
		});
	}
}

export function drawingHidden(drawing: DrawingObject): boolean {
	if (isWorksheetShape(drawing)) return !!drawing.shape.hidden;
	return 'hidden' in drawing && !!drawing.hidden;
}

/** Every drawing Excel can hide in the Selection Pane that the model keeps the visibility of. */
export function canHideDrawing(drawing: DrawingObject | undefined): boolean {
	if (!drawing) return false;
	if (drawing.kind === 'image' || drawing.kind === 'chart') return true;
	if (isWorksheetShape(drawing)) return true;
	return (drawing.kind === 'smartArt' || drawing.kind === 'unsupported') && !!drawing.sourceXml;
}

/** Sets or clears `hidden` on the first non-visual properties of a kept anchor's content. */
function patchHidden(xml: string, hidden: boolean): string {
	const doc = parseXml(xml);
	const frame = elements(doc.documentElement).find(
		(child) => !['from', 'to', 'ext', 'pos', 'clientData'].includes(child.localName),
	);
	// An mc:AlternateContent frame holds a Choice and a Fallback, each with its own properties.
	const roots = frame?.localName === 'AlternateContent' ? elements(frame) : frame ? [frame] : [];
	const all = roots
		.map((root) => root.getElementsByTagNameNS(NS.xdr, 'cNvPr')[0])
		.filter((node): node is Element => !!node);
	if (all.length === 0) return xml;
	for (const properties of all) {
		if (hidden) properties.setAttribute('hidden', '1');
		else properties.removeAttribute('hidden');
	}
	return buildXml(doc);
}

export function setDrawingHidden(
	ctx: EditContext,
	s: number,
	index: number,
	hidden: boolean,
): void {
	const drawing = sheetAt(ctx.workbook, s).drawings[index];
	if (!drawing || !canHideDrawing(drawing) || drawingHidden(drawing) === hidden) return;
	const label = hidden ? 'Hide object' : 'Show object';
	if (isWorksheetShape(drawing)) {
		editDrawings(ctx, s, label, () => {
			drawing.shape.hidden = hidden;
			if (drawing.sourceXml) drawing.shapeEdit = { ...drawing.shapeEdit, visibility: true };
		});
	} else if (drawing.kind === 'image' || drawing.kind === 'chart') {
		editDrawings(ctx, s, label, () => {
			drawing.hidden = hidden;
		});
	} else if (drawing.kind === 'smartArt' || drawing.kind === 'unsupported') {
		editDrawings(ctx, s, label, () => {
			drawing.hidden = hidden;
			if (drawing.sourceXml) drawing.sourceXml = patchHidden(drawing.sourceXml, hidden);
		});
	}
}
