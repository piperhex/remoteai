// Arrange > Group, Ungroup and Regroup for any mix of shapes, text boxes, connectors, pictures,
// charts and groups (a group grouped with other drawings is a nested `xdr:grpSp`). The group's
// children are in the sheet's own coordinates (`chOff`/`chExt` equal `off`/`ext`) as Excel writes
// them, and Excel measures the group's bounds from the children's boxes, swapped about their centre
// when a child is turned within 45 degrees of a quarter turn.
import type { DrawingAnchor, DrawingObject, ImageObject, Workbook, Worksheet } from '../model';
import { EMU_PER_PIXEL } from '../../units/constants';
import type { ShapeNode } from '../model-shapes';
import { anchorToPixelBox, pixelBoxToAnchor, type PixelBox } from '../layout/anchors';
import { createGridMetrics, type GridMetrics } from '../layout/metrics';
import { type EditContext, sheetAt } from './context';
import { editDrawings, isWorksheetShape } from './native-shapes';
import { drawingTree, emuFrame, groupChildren, groupable, liftedChartXml } from './group-tree';

const unique = (indices: readonly number[]) => [...new Set(indices)].sort((a, b) => a - b);
const normalDegrees = (degrees: number) => ((degrees % 360) + 360) % 360;

export function drawingRotation(drawing: DrawingObject | undefined): number {
	if (drawing?.kind === 'image') return drawing.rotation ?? 0;
	return isWorksheetShape(drawing) ? (drawing.shape.rotation ?? 0) : 0;
}

/** The box Excel counts for a turned drawing: width and height swap near a quarter turn. */
export function groupingBox(box: PixelBox, degrees: number): PixelBox {
	const turn = normalDegrees(degrees);
	if (!((turn >= 45 && turn < 135) || (turn >= 225 && turn < 315))) return box;
	const cx = box.x + box.w / 2;
	const cy = box.y + box.h / 2;
	return { x: cx - box.h / 2, y: cy - box.w / 2, w: box.h, h: box.w };
}

export function canGroupDrawings(sheet: Worksheet, indices: readonly number[]): boolean {
	const sorted = unique(indices);
	return sorted.length > 1 && sorted.every((index) => groupable(sheet.drawings[index]));
}

/** `base` without a trailing whitespace-and-digits suffix ("Group 8"), in linear time. */
function withoutNumberSuffix(base: string): string {
	let end = base.length;
	while (end > 0 && /\d/.test(base[end - 1] ?? '')) end--;
	if (end === base.length) return base;
	let space = end;
	while (space > 0 && /\s/.test(base[space - 1] ?? '')) space--;
	return space === end ? base : base.slice(0, space);
}

/** Excel numbers new groups ("Group 8"): the base name plus one more than the highest in use. */
export function nextGroupName(sheet: Worksheet, base: string): string {
	const stem = withoutNumberSuffix(base);
	const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`^${escaped} (\\d+)$`);
	let highest = 0;
	for (const drawing of sheet.drawings) {
		const name = drawing.kind === 'unsupported' ? drawing.shape?.name : undefined;
		const match = name ? pattern.exec(name) : null;
		if (match) highest = Math.max(highest, Number(match[1]));
	}
	return `${stem} ${highest + 1}`;
}

export function groupDrawings(
	ctx: EditContext,
	s: number,
	indices: readonly number[],
	name: string,
): number | undefined {
	const sheet = sheetAt(ctx.workbook, s);
	if (!canGroupDrawings(sheet, indices)) return undefined;
	const sorted = unique(indices);
	const metrics = createGridMetrics(sheet, { zoom: 100 });
	const items = sorted.flatMap((index) => {
		const drawing = sheet.drawings[index];
		if (!drawing) return [];
		const box = anchorToPixelBox(sheet, drawing.anchor, metrics);
		const shape = drawingTree(drawing, box);
		return shape ? [{ shape, box: groupingBox(box, drawingRotation(drawing)) }] : [];
	});
	if (items.length !== sorted.length) return undefined;
	const x = Math.min(...items.map(({ box }) => box.x));
	const y = Math.min(...items.map(({ box }) => box.y));
	const w = Math.max(...items.map(({ box }) => box.x + box.w)) - x;
	const h = Math.max(...items.map(({ box }) => box.y + box.h)) - y;
	const frame = emuFrame({ x, y, w, h });
	const group: DrawingObject = {
		kind: 'unsupported',
		description: 'group',
		anchor: pixelBoxToAnchor(sheet, { x, y, w, h }, metrics, 'twoCell'),
		shape: {
			kind: 'group',
			geometry: 'group',
			name,
			frame,
			childFrame: { ...frame },
			children: items.map(({ shape }) => shape),
		},
	};
	const top = sorted.at(-1);
	return editDrawings(ctx, s, 'Group objects', () => {
		const selected = new Set(sorted);
		sheet.drawings = sheet.drawings.flatMap((drawing, index) =>
			index === top ? [group] : selected.has(index) ? [] : [drawing],
		);
		return sheet.drawings.indexOf(group);
	});
}

export function canUngroupDrawing(drawing: DrawingObject | undefined): boolean {
	return groupChildren(drawing) !== undefined;
}

interface Placement {
	box: PixelBox;
	rotation: number;
	flipH: boolean;
	flipV: boolean;
}

/**
 * Where a child of a group lies on the sheet: its box is scaled from the group's child space onto
 * the group's box, mirrored by the group's flips and turned about the group's centre, and the
 * group's flips and turn combine with the child's own (a mirror reverses the child's turn).
 */
export function placeChild(
	group: PixelBox,
	childFrame: ShapeNode['frame'],
	scale: { x: number; y: number },
	parent: { rotation: number; flipH: boolean; flipV: boolean },
	child: ShapeNode,
): Placement {
	const w = child.frame.width * scale.x;
	const h = child.frame.height * scale.y;
	// Offsets are from the group's centre, so a group box rounded to whole pixels cannot skew them.
	let dx = (child.frame.x - childFrame.x) * scale.x + w / 2 - (childFrame.width * scale.x) / 2;
	let dy = (child.frame.y - childFrame.y) * scale.y + h / 2 - (childFrame.height * scale.y) / 2;
	if (parent.flipH) dx = -dx;
	if (parent.flipV) dy = -dy;
	const angle = (parent.rotation * Math.PI) / 180;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const cx = group.x + group.w / 2 + dx * cos - dy * sin;
	const cy = group.y + group.h / 2 + dx * sin + dy * cos;
	const mirrored = parent.flipH !== parent.flipV;
	const half = parent.flipH && parent.flipV ? 180 : 0;
	return {
		box: { x: Math.max(0, cx - w / 2), y: Math.max(0, cy - h / 2), w, h },
		rotation: normalDegrees(parent.rotation + half + (mirrored ? -1 : 1) * (child.rotation ?? 0)),
		flipH: parent.flipH && !parent.flipV ? !child.flipH : !!child.flipH,
		flipV: parent.flipV && !parent.flipH ? !child.flipV : !!child.flipV,
	};
}

function liftedDrawing(
	sheet: Worksheet,
	metrics: GridMetrics,
	child: ShapeNode,
	at: Placement,
	like: DrawingAnchor,
): DrawingObject | undefined {
	const anchor = pixelBoxToAnchor(sheet, at.box, metrics, like);
	const { rotation, flipH, flipV } = at;
	if (child.kind === 'picture' && child.member?.kind === 'image') {
		const image: ImageObject = {
			...structuredClone(child.member),
			anchor,
			rotation,
			flipH,
			flipV,
			hidden: !!child.hidden,
		};
		const size = emuFrame(at.box);
		image.resized = { cx: size.width, cy: size.height };
		delete image.fixedExtent;
		if (child.name !== undefined) image.name = child.name;
		return image;
	}
	if (child.kind === 'graphicFrame' && child.member?.kind === 'chart') {
		const chart = { ...structuredClone(child.member), anchor };
		if (chart.sourceXml) chart.sourceXml = liftedChartXml(chart.sourceXml);
		if (child.hidden) chart.hidden = true;
		else delete chart.hidden;
		if (child.name !== undefined) chart.name = child.name;
		return chart;
	}
	if (child.kind === 'picture' || child.kind === 'graphicFrame') return undefined;
	return {
		kind: 'unsupported',
		description: child.kind === 'group' ? 'group' : child.textBox ? 'text box' : 'shape',
		anchor,
		shape: {
			...child,
			rotation,
			flipH,
			flipV,
			frame: emuFrame({ x: 0, y: 0, w: at.box.w, h: at.box.h }),
		},
	};
}

/** Undo restores drawings as copies, so members are matched by what they are and where they lie. */
const signature = (drawing: DrawingObject | undefined): string =>
	JSON.stringify([
		drawing?.kind,
		drawing && 'name' in drawing ? drawing.name : undefined,
		drawing?.kind === 'unsupported' ? drawing.shape?.name : undefined,
		drawing?.anchor,
	]);

const rememberedGroups = new WeakMap<Workbook, { name: string; members: string[] }[]>();

export function ungroupDrawing(ctx: EditContext, s: number, index: number): number[] {
	const sheet = sheetAt(ctx.workbook, s);
	const drawing = sheet.drawings[index];
	const children = groupChildren(drawing);
	if (!children || !isWorksheetShape(drawing) || !drawing.shape.childFrame) return [];
	const { shape } = drawing;
	const childFrame = shape.childFrame!;
	const metrics = createGridMetrics(sheet, { zoom: 100 });
	const box = anchorToPixelBox(sheet, drawing.anchor, metrics);
	const parent = {
		rotation: shape.rotation ?? 0,
		flipH: !!shape.flipH,
		flipV: !!shape.flipV,
	};
	// The group's own size in EMU (Excel's exact row heights) scales the children, not the pixel box.
	const exact = shape.frame.width > 0 && shape.frame.height > 0;
	const scale = {
		x: (exact ? shape.frame.width / EMU_PER_PIXEL : box.w) / childFrame.width,
		y: (exact ? shape.frame.height / EMU_PER_PIXEL : box.h) / childFrame.height,
	};
	const objects = children.flatMap((child) => {
		const lifted = liftedDrawing(
			sheet,
			metrics,
			child,
			placeChild(box, childFrame, scale, parent, child),
			drawing.anchor,
		);
		return lifted ? [lifted] : [];
	});
	if (objects.length !== children.length) return [];
	return editDrawings(ctx, s, 'Ungroup objects', () => {
		sheet.drawings.splice(index, 1, ...objects);
		const memory = rememberedGroups.get(ctx.workbook) ?? [];
		memory.push({ name: shape.name ?? '', members: objects.map(signature) });
		rememberedGroups.set(ctx.workbook, memory.slice(-20));
		return objects.map((_, offset) => index + offset);
	});
}

/** The group the selected drawings were last ungrouped from, while they are still on the sheet. */
function rememberedGroup(workbook: Workbook, sheet: Worksheet, indices: readonly number[]) {
	const selected = unique(indices).map((index) => signature(sheet.drawings[index]));
	return [...(rememberedGroups.get(workbook) ?? [])]
		.reverse()
		.find(
			({ members }) =>
				members.length === selected.length && members.every((member) => selected.includes(member)),
		);
}

export function canRegroupDrawings(
	workbook: Workbook,
	s: number,
	indices: readonly number[],
): boolean {
	const sheet = workbook.sheets[s];
	return !!sheet && !!rememberedGroup(workbook, sheet, indices) && canGroupDrawings(sheet, indices);
}

/** Groups the drawings ungrouped last time again; like Excel it numbers the group anew. */
export function regroupDrawings(
	ctx: EditContext,
	s: number,
	indices: readonly number[],
): number | undefined {
	const sheet = sheetAt(ctx.workbook, s);
	const remembered = rememberedGroup(ctx.workbook, sheet, indices);
	if (!remembered) return undefined;
	const index = groupDrawings(ctx, s, indices, nextGroupName(sheet, remembered.name));
	if (index !== undefined) {
		const memory = rememberedGroups.get(ctx.workbook) ?? [];
		rememberedGroups.set(
			ctx.workbook,
			memory.filter((entry) => entry !== remembered),
		);
	}
	return index;
}
