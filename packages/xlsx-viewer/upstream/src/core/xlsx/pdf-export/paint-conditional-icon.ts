import { drawSvgSubtree, type PdfImageResource, type PdfVectorPage } from '../../pdf/write';
import { parseXml } from '../../xml/index';
import type { PixelBox } from '../layout/anchors';
import type { IconView } from '../layout/types';
import { iconSvg } from '../ui/grid/icon-sets';
import { CALC_PRINT_UNIT } from './calc-print';

const trafficLightColors = [
	['#ed3d3b', '#ff9198'],
	['#ed8733', '#f8db8f'],
	['#309048', '#a1ddaa'],
] as const;
const NO_IMAGES: ReadonlyMap<string, PdfImageResource> = new Map();

export function calcIconPainter() {
	const icons = new Map<string, Element>();
	return (page: PdfVectorPage, icon: IconView, fontSize: number, box: PixelBox): void => {
		const key = `${icon.set}:${icon.index}`;
		let svg = icons.get(key);
		if (!svg) {
			const colors = icon.set === '3TrafficLights1' ? trafficLightColors[icon.index] : undefined;
			const markup = colors
				? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${colors[1]}"/><circle cx="8" cy="8" r="6.65" fill="${colors[0]}"/></svg>`
				: iconSvg(icon.set, icon.index);
			svg = parseXml(markup).documentElement;
			icons.set(key, svg);
		}
		const unit = CALC_PRINT_UNIT;
		const size = Math.round((fontSize || 40 / 3) / unit) * unit;
		// Calc sizes the icon from the cell font and anchors it at the lower left.
		const x = box.x + 8 * unit;
		const y = box.y + box.h - 9 * unit - size;
		page.save();
		page.rect(box.x, box.y, box.w, box.h);
		page.op('W n');
		page.concat([size / 16, 0, 0, size / 16, x, y]);
		drawSvgSubtree(page, svg, NO_IMAGES);
		page.restore();
	};
}
