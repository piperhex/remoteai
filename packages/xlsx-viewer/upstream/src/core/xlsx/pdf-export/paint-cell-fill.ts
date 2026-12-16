import { parseColor, PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import { rectPathGradientSides } from '../../drawingml/rect-path-gradient';
import { PATTERN_TILES } from '../layout/fill-tiles';
import type { CellGradient, FillView } from '../layout/types';

/** Pattern coordinates are grid pixels, before print scaling. */
export function paintCellPattern(
	page: PdfVectorPage,
	box: PixelBox,
	fill: Extract<FillView, { pattern: unknown }>,
): void {
	const rows = PATTERN_TILES[fill.pattern];
	const bg = parseColor(fill.bg);
	const fg = parseColor(fill.fg);
	if (!bg || !fg || box.w <= 0 || box.h <= 0) return;
	page.save();
	page.concat([1, 0, 0, 1, box.x, box.y]);
	if (rows) {
		const tile = new PdfVectorPage(4, 4);
		tile.fillColor(bg.r, bg.g, bg.b);
		tile.rect(0, 0, 4, 4);
		tile.op('f');
		tile.fillColor(fg.r, fg.g, fg.b);
		rows.forEach((row, y) => {
			for (let x = 0; x < row.length; x++) if (row[x] === '#') tile.rect(x, y, 1, 1);
		});
		tile.op('f');
		page.fillPattern(tile);
	} else {
		const color = fill.pattern === 'solid' ? fg : bg;
		page.fillColor(color.r, color.g, color.b);
	}
	page.rect(0, 0, box.w, box.h);
	page.op('f');
	page.restore();
}

export function paintCellGradient(page: PdfVectorPage, box: PixelBox, paint: CellGradient): void {
	const { x, y, w, h } = box;
	if (w <= 0 || h <= 0) return;
	const stops = paint.stops.map(({ position, color }) => {
		const { r, g, b } = parseColor(color) ?? { r: 1, g: 1, b: 1 };
		return { offset: position, r, g, b };
	});
	if (!stops.length) return;
	// PDF stitching functions span the full unit interval, even if the
	// first and last stops lie inside the cell.
	if (stops[0]!.offset > 0) stops.unshift({ ...stops[0]!, offset: 0 });
	if (stops.at(-1)!.offset < 1) stops.push({ ...stops.at(-1)!, offset: 1 });
	page.save();
	page.rect(x, y, w, h);
	page.op('W n');
	if (paint.path) {
		page.concat([w, 0, 0, h, x, y]);
		const first = stops[0]!;
		page.fillColor(first.r, first.g, first.b);
		page.rect(0, 0, 1, 1);
		page.op('f');
		const { left, top, right, bottom } = paint.path;
		const bands = rectPathGradientSides({
			left: left * 100,
			top: top * 100,
			right: right * 100,
			bottom: bottom * 100,
		});
		for (const { pts, v } of bands) {
			page.save();
			for (let i = 0; i < pts.length; i += 2)
				page.op(`${(pts[i]! / 100).toFixed(7)} ${(pts[i + 1]! / 100).toFixed(7)} ${i ? 'l' : 'm'}`);
			page.op('h W n');
			page.paintShading({ kind: 'axial', coords: v.map((value) => value / 100), stops });
			page.restore();
		}
	} else {
		const radians = ((paint.degree % 360) * Math.PI) / 180;
		const dx = Math.cos(radians),
			dy = Math.sin(radians);
		const half = (w * Math.abs(dx) + h * Math.abs(dy)) / 2;
		const cx = x + w / 2,
			cy = y + h / 2;
		const coords = [cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half];
		page.paintShading({ kind: 'axial', coords, stops });
	}
	page.restore();
}
