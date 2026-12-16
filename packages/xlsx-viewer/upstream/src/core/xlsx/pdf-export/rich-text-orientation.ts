import { rotateDelta } from '../../geometry/element-transform';
import type { PdfVectorPage } from '../../pdf/write';
import { graphemeSegmenter } from '../../text/graphemes';
import type { PixelBox } from '../layout/anchors';
import type { CellView } from '../layout/types';

/** Insert breaks at grapheme boundaries in the whole string, not at every
 * run boundary. A combining mark may have its own font. */
export function stackedRichRuns(text: string, runs: NonNullable<CellView['rich']>) {
	const starts = new Set<number>();
	let previousBreak = true;
	for (const part of graphemeSegmenter.segment(text)) {
		const newline = /^[\r\n]/u.test(part.segment);
		if (!previousBreak && !newline) starts.add(part.index);
		previousBreak = newline;
	}
	let offset = 0;
	return runs.map((run) => {
		let value = '';
		for (let i = 0; i < run.text.length; i++) {
			if (starts.has(offset++)) value += '\n';
			value += run.text.charAt(i);
		}
		return { ...run, text: value };
	});
}

/** Excel measures counterclockwise, the page's sheet coordinates are y-down.
 * Align the bounding rectangle after rotation, then draw lines in local axes. */
export function richOrientation(view: CellView, box: PixelBox, padding: number) {
	const { x: c, y: s } = rotateDelta(1, 0, view.rotation);
	const cos = Math.abs(c);
	const sin = Math.abs(s);
	const inset = padding + view.indentPx;
	const room = Math.max(0, box.w - 2 * padding - view.indentPx);
	const height = Math.max(0, box.h - 2);
	const along = Math.max(
		1,
		Math.min(cos < 1e-9 ? Infinity : room / cos, sin < 1e-9 ? Infinity : height / sin),
	);
	const centered = view.hAlign === 'center' || view.hAlign === 'centerContinuous';
	return {
		along,
		shrink(width: number, depth: number) {
			return Math.min(
				1,
				room / Math.max(1, cos * width + sin * depth),
				height / Math.max(1, sin * width + cos * depth),
			);
		},
		position(page: PdfVectorPage, width: number, depth: number) {
			const w = cos * width + sin * depth;
			const h = sin * width + cos * depth;
			const left = centered ? (box.w - w) / 2 : view.hAlign === 'right' ? box.w - inset - w : inset;
			const top =
				view.vAlign === 'center' ? (box.h - h) / 2 : view.vAlign === 'bottom' ? box.h - h - 1 : 1;
			page.concat([c, s, -s, c, box.x + left + w / 2, box.y + top + h / 2]);
		},
	};
}
