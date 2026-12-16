import { parseColor, type PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { SparklineView } from '../layout/sparkline-view';
import { CALC_PRINT_UNIT } from './calc-print';

/** The Calc PDF device records the individual sparkline bars and markers inside the host cell. */
export function paintCalcSparkline(page: PdfVectorPage, view: SparklineView, box: PixelBox): void {
	const inset = 6 * CALC_PRINT_UNIT;
	const width = box.w - 2 * inset;
	const height = box.h - 2 * inset;
	if (width <= 0 || height <= 0) return;
	const printer = (value: number) => Math.round(value / CALC_PRINT_UNIT) * CALC_PRINT_UNIT;
	const x = (value: number) => printer(box.x + inset + value * width);
	const y = (value: number) => printer(box.y + inset + value * height);
	const rect = (left: number, top: number, right: number, bottom: number, color: string) => {
		const ink = parseColor(color);
		if (!ink) return;
		page.fillColor(ink.r, ink.g, ink.b);
		page.strokeColor(ink.r, ink.g, ink.b);
		page.rect(left, top, right - left, bottom - top);
		page.op('B');
	};
	page.save();
	page.rect(box.x, box.y, box.w, box.h);
	page.op('W n');
	page.lineStyle(0.1 / 0.75, 0, 0);
	for (const column of view.columns)
		rect(x(column.x), y(column.y), x(column.x + column.w), y(column.y + column.h), column.color);
	// Calc's PDF replay loses the translation of direct polylines and axes. Its square
	// markers already carry their cell offsets and survive the host cell clip.
	const radius = 2 * CALC_PRINT_UNIT;
	for (const marker of view.markers)
		rect(
			x(marker.x) - radius,
			y(marker.y) - radius,
			x(marker.x) + radius,
			y(marker.y) + radius,
			marker.color,
		);
	page.restore();
}
