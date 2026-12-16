import { parseColor, type PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import { CALC_PRINT_UNIT } from './calc-print';

/** Calc paints clipped colour bands on its integer drawing grid. */
export function paintCalcDataBarGradient(
	page: PdfVectorPage,
	box: PixelBox,
	fill: string,
	reverse: boolean,
): void {
	const color = parseColor(fill);
	if (!color) return;
	const red = Math.round(color.r * 255);
	const green = Math.round(color.g * 255);
	const blue = Math.round(color.b * 255);
	const steps = Math.max(3, 255 - Math.min(red, green, blue));
	const unit = CALC_PRINT_UNIT;
	const width = Math.round(box.w / unit);
	const origin = Math.round(box.x / unit);
	// The clip is the interior of the inclusive cell decoration rectangle.
	const top = Math.round(box.y / unit) + 2;
	const height = Math.round(box.h / unit) - 3;
	if (width < 2 || height <= 0) return;
	page.save();
	page.rect((origin + 1) * unit, top * unit, (width - 1) * unit, height * unit);
	page.op('W n');
	// Extend the endpoint bands past the clip, as Calc does before rotating the gradient.
	const direction = reverse ? -1 : 1;
	const start = reverse ? origin + width + 2 : origin - 1;
	const topEdge = ((top - 1) * unit).toFixed(6);
	const bottomEdge = ((top + height + 1) * unit).toFixed(6);
	const boundary = (step: number) => start + direction * Math.trunc((step * (width + 3)) / steps);
	for (let step = 0; step < steps; step++) {
		const left = boundary(step);
		const next = boundary(step + 1);
		if (left === next) continue;
		const alpha = step / (steps - 1);
		const value = (channel: number) => Math.trunc(channel * (1 - alpha) + 255 * alpha) / 255;
		page.fillColor(value(red), value(green), value(blue));
		const x0 = (Math.min(left, next) * unit).toFixed(6);
		const x1 = (Math.max(left, next) * unit).toFixed(6);
		page.op(
			`${x0} ${bottomEdge} m ${x0} ${topEdge} l ${x1} ${topEdge} l ${x1} ${bottomEdge} l h f*`,
		);
	}
	page.restore();
}
