import { parseColor, type PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';

/** Adjacent cells of the same colour share a fill operation so their common edges do not antialias. */
export function calcPrintFills(page: PdfVectorPage) {
	const backgrounds = new Map<string, PixelBox[]>();
	const decorations: (() => void)[] = [];
	return {
		background(box: PixelBox, color: string) {
			const group = backgrounds.get(color);
			if (group) group.push(box);
			else backgrounds.set(color, [box]);
		},
		decoration(paint: () => void) {
			decorations.push(paint);
		},
		flush() {
			for (const [color, boxes] of backgrounds) {
				const ink = parseColor(color);
				if (!ink || ink.a === 0) continue;
				page.fillColor(ink.r, ink.g, ink.b);
				for (const { x, y, w, h } of boxes) page.rect(x, y, w, h);
				page.op('f');
			}
			for (const paint of decorations) paint();
			backgrounds.clear();
			decorations.length = 0;
		},
	};
}
