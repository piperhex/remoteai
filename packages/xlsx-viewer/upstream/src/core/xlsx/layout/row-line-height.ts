// The height Excel gives one line of text in an automatic row, by font size, family and face.
import {
	FACE_PIXELS,
	FACE_PIXELS_OFFSET,
	ROW_PIXELS,
	ROW_PIXELS_FIRST_EM,
	ROW_PIXELS_LAST_EM,
	ROW_PIXELS_STEP_OFFSET,
} from './row-line-heights.generated';

/** Excel's row heights (points) for Calibri at common font sizes (points). */
const LINE_HEIGHTS: readonly [number, number][] = [
	[6, 8.25],
	[8, 11.25],
	[9, 12],
	[10, 12.75],
	[11, 15],
	[12, 15.75],
	[14, 18.75],
	[16, 21],
	[18, 23.25],
	[20, 26.25],
	[22, 28.5],
	[24, 31.5],
	[26, 33.75],
	[28, 36.75],
	[36, 46.5],
	[48, 63],
	[72, 93.75],
];

/** Points per pixel at 96 dpi, the step between row heights. */
const PIXEL_POINTS = 0.75;

function calibriLinePoints(sizePt: number): number {
	const first = LINE_HEIGHTS[0] as [number, number];
	const last = LINE_HEIGHTS[LINE_HEIGHTS.length - 1] as [number, number];
	if (sizePt <= first[0]) return (first[1] / first[0]) * sizePt;
	if (sizePt >= last[0]) return (last[1] / last[0]) * sizePt;
	let i = 1;
	while ((LINE_HEIGHTS[i] as [number, number])[0] < sizePt) i++;
	const [s0, h0] = LINE_HEIGHTS[i - 1] as [number, number];
	const [s1, h1] = LINE_HEIGHTS[i] as [number, number];
	return h0 + ((h1 - h0) * (sizePt - s0)) / (s1 - s0);
}

/** Rows in pixels by pixel em of the measured families, read from the table on first use. */
let familyRows: Map<string, readonly number[]> | undefined;

function familyRowPixels(family: string): readonly number[] | undefined {
	if (!familyRows) {
		familyRows = new Map();
		for (const line of ROW_PIXELS.split('\n')) {
			const [name, first, steps] = line.split('|');
			if (!name || !first || !steps) continue;
			const pixels = [+first];
			// `a` is a step of -ROW_PIXELS_STEP_OFFSET pixels, `b` one more, and so on.
			for (let i = 0, at = +first; i < steps.length; i++) {
				at += steps.charCodeAt(i) - 97 - ROW_PIXELS_STEP_OFFSET;
				pixels.push(at);
			}
			familyRows.set(name, pixels);
		}
	}
	return familyRows.get(family.trim().toLowerCase());
}

/** The pixels a face adds to a family's regular row, by `family|face`, read on first use. */
let facePixels: Map<string, string> | undefined;

/**
 * Pixels `face` adds to the regular row of `family` at the pixel em `em`; past the measured pixel
 * ems, the nearest measured one's, scaled to the em as the rows themselves are.
 */
function facePixelsAdded(family: string, face: LineFace, em: number): number {
	const code = face.bold ? (face.italic ? 'bi' : 'b') : face.italic ? 'i' : '';
	if (!code) return 0;
	if (!facePixels) {
		facePixels = new Map();
		for (const line of FACE_PIXELS.split('\n')) {
			const [name, faceCode, added] = line.split('|');
			if (name && faceCode && added) facePixels.set(`${name}|${faceCode}`, added);
		}
	}
	const added = facePixels.get(`${family.trim().toLowerCase()}|${code}`);
	if (!added) return 0;
	const measured = Math.min(Math.max(Math.round(em), ROW_PIXELS_FIRST_EM), ROW_PIXELS_LAST_EM);
	const index = measured - ROW_PIXELS_FIRST_EM;
	// Pixel ems past the end of a line add nothing.
	if (index >= added.length) return 0;
	const pixels = added.charCodeAt(index) - 97 - FACE_PIXELS_OFFSET;
	return measured === Math.round(em) ? pixels : (pixels * em) / measured;
}

/** The face of a font: bold, italic, both or neither (a cell's `Font` will do). */
export interface LineFace {
	readonly bold?: boolean | undefined;
	readonly italic?: boolean | undefined;
}

/**
 * Points one line of text in a font of `sizePt` needs in an automatic row, in whole pixels at
 * 96 dpi. Excel sizes the row to the font family and face as well as the size: families with
 * measured rows (`row-line-heights.generated`) are read at the font's whole pixel em; Calibri,
 * the families whose rows match it and families that were not measured follow Calibri's table.
 * Bold, italic and bold italic add the pixels Excel's rows for that face differ by from the
 * regular face's where they were measured to differ (`FACE_PIXELS`); the other faces, Calibri's
 * among them, take the regular rows.
 */
export function lineHeightPoints(sizePt: number, family?: string, face?: LineFace): number {
	const rows = family ? familyRowPixels(family) : undefined;
	const em = (sizePt * 96) / 72;
	let pixels: number;
	if (rows) {
		const index = Math.round(em) - ROW_PIXELS_FIRST_EM;
		const last = rows.length - 1;
		if (index < 0) pixels = ((rows[0] as number) * em) / ROW_PIXELS_FIRST_EM;
		else if (index > last) pixels = ((rows[last] as number) * em) / (ROW_PIXELS_FIRST_EM + last);
		else pixels = rows[index] as number;
	} else pixels = calibriLinePoints(sizePt) / PIXEL_POINTS;
	if (family && face) pixels += facePixelsAdded(family, face, em);
	// Row heights are whole pixels (0.75 pt at 96 dpi).
	return Math.max(PIXEL_POINTS, Math.ceil(pixels - 1e-9) * PIXEL_POINTS);
}
