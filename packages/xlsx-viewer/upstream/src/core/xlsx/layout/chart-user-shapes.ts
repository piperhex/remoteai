// Shapes laid over a sheet chart (`c:userShapes`), painted over the chart's SVG with the sheet's
// own shape painter, so a callout or a text box over a chart shows on the sheet and in the PDF
// export as it does in Excel.
import { chartAnchorBox } from '../../chart/user-shapes';
import { EMU_PER_PIXEL } from '../../units/constants';
import type { ThemePalette } from '../model';
import type { ChartShapeAnchor, ShapeNode } from '../model-shapes';
import { shapeSvg } from './shape-view';

/**
 * The anchors as one group in a chart `widthEmu` by `heightEmu`: each anchored shape sits in a
 * group of its own that maps the shape's box onto the anchor's place on the chart.
 */
export function chartUserShapesNode(
	anchors: readonly ChartShapeAnchor[],
	widthEmu: number,
	heightEmu: number,
): ShapeNode {
	const chart = { x: 0, y: 0, width: widthEmu, height: heightEmu };
	return {
		kind: 'group',
		geometry: 'group',
		frame: chart,
		childFrame: chart,
		children: anchors.map((anchor) => ({
			kind: 'group',
			geometry: 'group',
			frame: chartAnchorBox(anchor, widthEmu, heightEmu),
			childFrame: anchor.node.frame,
			children: [anchor.node],
		})),
	};
}

/**
 * The chart's SVG with the shapes laid over it, for a chart drawn `widthPx` by `heightPx` at
 * `scale` (the sheet zoom / 100, 1 in print). Returns the chart unchanged when there is nothing
 * to draw.
 */
export function withChartUserShapes(
	chartSvg: string,
	anchors: readonly ChartShapeAnchor[] | undefined,
	widthPx: number,
	heightPx: number,
	options: { theme?: ThemePalette | undefined; scale?: number; idPrefix?: string } = {},
): string {
	const end = chartSvg.lastIndexOf('</svg>');
	if (!anchors?.length || end < 0) return chartSvg;
	const scale = options.scale ?? 1;
	const widthEmu = (widthPx / scale) * EMU_PER_PIXEL;
	const heightEmu = (heightPx / scale) * EMU_PER_PIXEL;
	const overlay = shapeSvg(chartUserShapesNode(anchors, widthEmu, heightEmu), widthPx, heightPx, {
		theme: options.theme,
		scale,
		idPrefix: options.idPrefix ?? 'xcu',
	});
	// The overlay's own `<svg>` wrapper is dropped: its content is drawn in the chart's pixel space.
	const inner = overlay.slice(overlay.indexOf('>') + 1, overlay.lastIndexOf('</svg>'));
	return `${chartSvg.slice(0, end)}<g data-chart-user-shapes="">${inner}</g>${chartSvg.slice(end)}`;
}
