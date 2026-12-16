// The shapes laid over a sheet chart (`c:userShapes`): the chart's drawing part read with the
// sheet's own shape reader, so the sheet's shape painter draws them (`layout/chart-user-shapes`).
import { CHART_DRAWING_NS, chartDrawingAnchors } from '../../chart/user-shapes';
import type { ChartShapeAnchor } from '../model-shapes';
import type { SourceIndex } from './package';
import { readShapeNode } from './shape';

/**
 * Reads a chart drawing part into sheet shapes, in document order. An anchor whose element the
 * sheet reader does not draw (a picture, a chart), or whose shape has no size, is left out and
 * counted in `skipped`. Malformed XML throws.
 */
export function readChartUserShapes(xml: string): { anchors: ChartShapeAnchor[]; skipped: number } {
	const anchors: ChartShapeAnchor[] = [];
	let skipped = 0;
	for (const { anchor, element } of chartDrawingAnchors(xml)) {
		const node = readShapeNode(element, undefined, 0, CHART_DRAWING_NS);
		if (!node || node.frame.width <= 0 || node.frame.height <= 0) skipped++;
		else anchors.push({ ...anchor, node });
	}
	return { anchors, skipped };
}

/**
 * The shapes laid over the chart in `part`, from the drawing part its `chartUserShapes`
 * relationship names; `undefined` when it has none. A drawing that cannot be read, or holds
 * shapes the sheet does not draw, is reported through `warn` and kept in the package.
 */
export function readChartUserShapesPart(
	source: SourceIndex,
	part: string,
	warn: (message: string) => void,
): ChartShapeAnchor[] | undefined {
	const rel = [...source.rels(part).values()].find((rel) => rel.type.endsWith('/chartUserShapes'));
	const target = rel && source.target(part, rel);
	const xml = target && source.text(target);
	if (!xml) return undefined;
	try {
		const { anchors, skipped } = readChartUserShapes(xml);
		if (skipped)
			warn(`Drawing ${target} over chart ${part} holds shapes that are not drawn; they are kept.`);
		return anchors.length ? anchors : undefined;
	} catch {
		warn(`Drawing ${target} over chart ${part} could not be read; it is kept but not shown.`);
		return undefined;
	}
}
