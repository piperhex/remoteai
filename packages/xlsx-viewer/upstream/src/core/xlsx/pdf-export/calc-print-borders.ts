import { staticPdfText, type PdfFontSet, type PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { CellView, EdgeView } from '../layout/types';
import { calcBorderWidth, CALC_CELL_PADDING } from './calc-print';
import { paintCellEdge, type CellEdgePainter } from './paint-cell';

interface Segment {
	vertical: boolean;
	axis: number;
	start: number;
	end: number;
	edge: EdgeView | undefined;
}

const sameEdge = (a: EdgeView | undefined, b: EdgeView | undefined): boolean =>
	a?.style === b?.style && a?.color === b?.color && a?.widthPx === b?.widthPx;

function solidWidth(edge: EdgeView | undefined): number {
	if (!edge || edge.style !== 'solid' || edge.widthPx < 0.5) return 0;
	return calcBorderWidth(edge.widthPx);
}

function endpointKey(line: Segment, end: number): string {
	return line.vertical ? `${line.axis}/${end}` : `${end}/${line.axis}`;
}

/** An unequal solid T-junction overlaps by half the width of its thinner joined stroke. */
function jointExtension(line: Segment, branches: readonly Segment[]): number | undefined {
	if (branches.length !== 3) return undefined;
	const perpendicular = branches.filter((branch) => branch.vertical !== line.vertical);
	const width = solidWidth(line.edge);
	if (!width) return undefined;
	if (perpendicular.length === 2) {
		const [first = 0, second = 0] = perpendicular.map((branch) => solidWidth(branch.edge));
		if (first && second && first !== second) return Math.min(first, second) / 2;
	}
	if (perpendicular.length === 1) {
		const continuation = branches.find(
			(branch) => branch !== line && branch.vertical === line.vertical,
		);
		const otherWidth = solidWidth(continuation?.edge);
		const crossWidth = solidWidth(perpendicular[0]?.edge);
		if (otherWidth && crossWidth && width !== otherWidth)
			return width > otherWidth ? crossWidth / 2 : 0;
	}
	return undefined;
}

const coordinate = (value: number): number => Math.round(value * 10000) / 10000;

/** Paint the shared frame edges over the completed worksheet background. */
export function calcPrintBorders(
	page: PdfVectorPage,
	right: number,
	bottom: number,
	slice?: { left?: number; right?: number },
) {
	const edges = new Map<string, Segment>();
	let lastColumnEdge = coordinate(right);
	const lastRowEdge = coordinate(bottom);
	const sliceLeft = slice?.left === undefined ? undefined : coordinate(slice.left);
	const sliceRight = slice?.right === undefined ? undefined : coordinate(slice.right);
	const extendRight = (right: number): void => {
		lastColumnEdge = Math.max(lastColumnEdge, coordinate(right));
	};
	const extendForSpill = (
		view: CellView,
		box: PixelBox,
		fonts: PdfFontSet,
		spillBounds: (width: number) => { right: number },
	): void => {
		if (view.wrap || view.shrink || view.hAlign !== 'left' || view.isNumber || view.rotation)
			return;
		const width = staticPdfText(view.text, { ...view.font, size: view.font.sizePx }, fonts).width;
		const right = box.x + CALC_CELL_PADDING + view.indentPx + width;
		if (right > lastColumnEdge) extendRight(Math.min(right, spillBounds(width).right));
	};
	const add: CellEdgePainter = (edge, grid, x, y, toX, toY) => {
		if (!edge && !grid) return;
		const vertical = x === toX;
		const axis = coordinate(vertical ? x : y);
		const start = coordinate(vertical ? y : x);
		const end = coordinate(vertical ? toY : toX);
		if (start === end) return;
		const key = `${vertical ? 'v' : 'h'}${axis}/${start}/${end}`;
		const existing = edges.get(key);
		if (!existing || (edge?.widthPx ?? 0) > (existing.edge?.widthPx ?? 0))
			edges.set(key, { vertical, axis, start, end, edge });
	};
	const paint = (line: Segment, endpoints: ReadonlyMap<string, Segment[]>): void => {
		const { vertical, axis, start, end, edge } = line;
		const [x, y, toX, toY] = vertical ? [axis, start, axis, end] : [start, axis, end, axis];
		const startExtension =
			!vertical && start === sliceLeft
				? 0
				: jointExtension(line, endpoints.get(endpointKey(line, start)) ?? []);
		const endExtension =
			!vertical && end === sliceRight
				? 0
				: jointExtension(line, endpoints.get(endpointKey(line, end)) ?? []);
		const extensions =
			startExtension !== undefined || endExtension !== undefined
				? { start: startExtension, end: endExtension }
				: undefined;
		paintCellEdge(page, edge, true, x, y, toX, toY, true, extensions);
		// Calc's frame includes the final cell and the adjoining clip cell at these edges.
		if (edge && axis === (vertical ? lastColumnEdge : lastRowEdge))
			paintCellEdge(page, edge, true, x, y, toX, toY, true, extensions);
	};
	const flush = (): void => {
		const ordered = [...edges.values()].sort(
			(a, b) => Number(a.vertical) - Number(b.vertical) || a.axis - b.axis || a.start - b.start,
		);
		const lines: Segment[] = [];
		let line: Segment | undefined;
		for (const segment of ordered) {
			if (
				line &&
				line.vertical === segment.vertical &&
				line.axis === segment.axis &&
				line.end === segment.start &&
				sameEdge(line.edge, segment.edge)
			)
				line.end = segment.end;
			else {
				if (line) lines.push(line);
				line = segment;
			}
		}
		if (line) lines.push(line);
		// Calc visits frames from top to bottom; the top edge starts a vertical run.
		const top = (line: Segment) => (line.vertical ? line.start : line.axis);
		lines.sort((a, b) => top(a) - top(b) || Number(a.vertical) - Number(b.vertical));
		const endpoints = new Map<string, Segment[]>();
		for (const segment of lines) {
			for (const end of [segment.start, segment.end]) {
				const key = endpointKey(segment, end);
				const branches = endpoints.get(key);
				if (branches) branches.push(segment);
				else endpoints.set(key, [segment]);
			}
		}
		for (const segment of lines) paint(segment, endpoints);
		edges.clear();
	};
	return { add, extendRight, extendForSpill, flush };
}
