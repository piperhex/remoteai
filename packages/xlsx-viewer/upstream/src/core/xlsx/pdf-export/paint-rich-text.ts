// Rich-text cells in Excel's PDF export: each run keeps its font, size, weight, slant,
// decoration, colour and script position, and wrapped cells break lines across runs at the
// spaces between words, as the grid does. Script sizes and offsets were measured from PDFs
// Excel exports (`__fixtures__/generate-excel-rich-print.ps1`): a superscript or subscript run
// prints at two thirds of its size, raised by half the base size or lowered by a fifth of it.
import { parseColor, staticPdfText, type PdfFontSet, type PdfVectorPage } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { CellView, FontView } from '../layout/types';
import { digitPixels, printWrapWidth } from '../layout/wrap-fit';
import { paintTextDecoration } from './paint-text-decoration';
import { printLinePoints } from './print-line-height';
import { richOrientation, stackedRichRuns } from './rich-text-orientation';

const SCRIPT_SCALE = 2 / 3;
const SUPERSCRIPT_RISE = 0.5;
const SUBSCRIPT_DROP = 0.2;
// Share of a printed line above the baseline, from the baselines of a wrapped cell whose lines
// use 11 and 14 point runs (15.24 pt then 18.24 pt apart).
const LINE_ASCENT_SHARE = 0.72;
// The single-line box is 1.2 em tall, with its baseline 0.92 em from the top.
const ASCENT_EM = 0.92;
const DESCENT_EM = 0.28;
const PADDING = 3;

type Layout = ReturnType<typeof staticPdfText>;

export interface RichPiece {
	text: string;
	font: FontView;
	/** Painted size in pixels (script runs are smaller). */
	size: number;
	/** Baseline offset in pixels, positive downwards. */
	shift: number;
	layout: Layout;
}

export interface RichLine {
	pieces: RichPiece[];
	/** Advance of the line without trailing spaces of a wrapped line. */
	width: number;
	/** The largest unscripted size on the line, in pixels. */
	size: number;
}

interface Fragment {
	run: number;
	text: string;
}

type Run = NonNullable<CellView['rich']>[number];

function runSize(font: FontView, scale: number): number {
	return font.sizePx * scale * (font.vertAlign ? SCRIPT_SCALE : 1);
}

function runShift(font: FontView, scale: number): number {
	const base = font.sizePx * scale;
	return font.vertAlign === 'super'
		? -base * SUPERSCRIPT_RISE
		: font.vertAlign === 'sub'
			? base * SUBSCRIPT_DROP
			: 0;
}

/** Lays rich runs out into printed lines, wrapping at `available` pixels when `wrap` is set. */
export function layoutRichLines(
	runs: readonly Run[],
	available: number,
	wrap: boolean,
	fonts: PdfFontSet,
	scale = 1,
): RichLine[] {
	const measure = (run: number, text: string): Layout => {
		const { font } = runs[run]!;
		return staticPdfText(
			text,
			{ family: font.family, size: runSize(font, scale), bold: font.bold, italic: font.italic },
			fonts,
		);
	};
	const width = (fragments: readonly Fragment[]) =>
		fragments.reduce((sum, { run, text }) => sum + measure(run, text).width, 0);
	// Paragraphs of words; a word is the fragments up to and including its trailing spaces.
	const paragraphs: Fragment[][][] = [[]];
	let word: Fragment[] = [];
	let spaced = false;
	const endWord = () => {
		if (word.length) paragraphs.at(-1)!.push(word);
		word = [];
		spaced = false;
	};
	let previousCR = false;
	for (const [run, { text }] of runs.entries()) {
		for (const token of text.match(/\r\n|\r|\n|[^\S\r\n]+|[^\s]+/gu) ?? []) {
			// A font change can split the two halves of a single paragraph break.
			const splitBreak = previousCR && token === '\n';
			previousCR = token === '\r';
			if (splitBreak) continue;
			if (/^[\r\n]/u.test(token)) {
				endWord();
				paragraphs.push([]);
				continue;
			}
			const space = /^\s/u.test(token);
			if (!space && spaced) endWord();
			word.push({ run, text: token });
			spaced ||= space;
		}
	}
	endWord();
	const lines: Fragment[][] = [];
	for (const paragraph of paragraphs) {
		let line: Fragment[] = [];
		// Advance of the line so far, with the spaces after its last word.
		let used = 0;
		const push = () => {
			lines.push(line);
			line = [];
			used = 0;
		};
		for (const words of paragraph) {
			if (!wrap) {
				line.push(...words);
				continue;
			}
			const visible = width(trimEnd(words));
			if (line.length && used + visible > available) push();
			if (visible <= available) {
				line.push(...words);
				used += width(words);
				continue;
			}
			// A word wider than the cell breaks between characters.
			for (const { run, text } of words) {
				for (const character of text) {
					const advance = measure(run, character).width;
					if (line.length && used + advance > available && !/\s/u.test(character)) {
						push();
						used = 0;
					}
					line.push({ run, text: character });
					used += advance;
				}
			}
		}
		push();
	}
	return lines.map((fragments) => {
		const merged: Fragment[] = [];
		for (const fragment of wrap ? trimEnd(fragments) : fragments) {
			const previous = merged.at(-1);
			if (previous?.run === fragment.run) previous.text += fragment.text;
			else merged.push({ ...fragment });
		}
		const pieces = merged.map(({ run, text }): RichPiece => {
			const { font } = runs[run]!;
			const layout = measure(run, text);
			return { text, font, size: runSize(font, scale), shift: runShift(font, scale), layout };
		});
		const sizes = (pieces.length ? pieces : [{ font: runs[0]!.font }]).map(
			({ font }) => font.sizePx * scale,
		);
		const advance = pieces.reduce((sum, { layout }) => sum + layout.width, 0);
		return { pieces, width: advance, size: Math.max(...sizes) };
	});
}

function trimEnd(fragments: readonly Fragment[]): Fragment[] {
	const out = [...fragments];
	while (out.length) {
		const last = out.at(-1)!;
		const text = last.text.replace(/(?<!\s)\s+$/u, '');
		if (text) {
			out[out.length - 1] = { ...last, text };
			break;
		}
		out.pop();
	}
	return out;
}

/** Printed height of a line of `size` pixels in a cell whose font is `font`. */
function linePitch(font: FontView, size: number): number {
	const points = printLinePoints(font.family, font.sizePx * 0.75, font.bold, font.italic);
	const base = points === undefined ? font.sizePx * 1.2 : (points * 96) / 72;
	return (base * size) / font.sizePx;
}

/** Paints a rich-text cell for the Excel print profile. */
export function paintRichCellText(
	page: PdfVectorPage,
	view: CellView,
	box: PixelBox,
	fonts: PdfFontSet,
	warn: (message: string) => void,
	spillBounds?: (textWidth: number) => { left: number; right: number },
	clip: PixelBox = box,
): void {
	const runs = view.verticalText ? stackedRichRuns(view.text, view.rich!) : view.rich!;
	const { x, y, w, h } = box;
	const turned = !!view.rotation || !!view.verticalText;
	const orientation = turned ? richOrientation(view, box, PADDING) : undefined;
	const available = orientation?.along ?? Math.max(0, w - 2 * PADDING - view.indentPx);
	const wrap = view.wrap && !view.verticalText;
	// Excel's printer wraps text with its own margin, narrower than the padding it is drawn at.
	const font = { ...view.font, size: view.font.sizePx };
	const wrapWidth = wrap
		? Math.max(
				0,
				printWrapWidth(
					orientation ? available + 2 * PADDING + view.indentPx : w,
					view.font,
					digitPixels(view.font, (text) => staticPdfText(text, font, fonts).width),
				) - view.indentPx,
			)
		: available;
	function measure(scale: number) {
		const lines = layoutRichLines(runs, wrapWidth, wrap, fonts, scale);
		const pitches = lines.map((line) => linePitch(view.font, line.size));
		const steps = pitches.map((pitch, index) =>
			index ? pitches[index - 1]! * (1 - LINE_ASCENT_SHARE) + pitch * LINE_ASCENT_SHARE : 0,
		);
		const widest = lines.reduce((max, line) => Math.max(max, line.width), 0);
		// Steps span the baselines. The first and last lines can use different sizes,
		// especially when stacked text puts each character on a line of its own.
		const ascent = lines[0]!.size * ASCENT_EM;
		const descent = lines.at(-1)!.size * DESCENT_EM;
		const textHeight = ascent + steps.reduce((sum, step) => sum + step, 0) + descent;
		return { lines, steps, widest, textHeight, ascent };
	}
	let block = measure(1);
	if (view.shrink && !wrap) {
		const scale = orientation?.shrink(block.widest, block.textHeight) ?? available / block.widest;
		if (scale > 0 && scale < 1) block = measure(scale);
	}
	const { lines, steps, widest, textHeight, ascent } = block;
	const top =
		view.vAlign === 'center'
			? (h - textHeight) / 2
			: view.vAlign === 'bottom'
				? h - textHeight - 1
				: 1;
	let baseline = y + Math.max(1, top) + ascent;
	const spill = turned ? undefined : spillBounds?.(widest + 2 * PADDING + view.indentPx);
	page.save();
	page.rect(
		spill?.left ?? clip.x,
		clip.y,
		spill ? Math.max(0, spill.right - spill.left) : clip.w,
		clip.h,
	);
	page.op('W n');
	if (orientation) {
		orientation.position(page, widest, textHeight);
		baseline = -textHeight / 2 + ascent;
	}
	for (const [index, line] of lines.entries()) {
		baseline += steps[index]!;
		const centered = view.hAlign === 'center' || view.hAlign === 'centerContinuous';
		let pen =
			x +
			(centered
				? (w - line.width) / 2
				: view.hAlign === 'right'
					? w - PADDING - view.indentPx - line.width
					: PADDING + view.indentPx);
		if (orientation)
			pen =
				centered || view.verticalText
					? -line.width / 2
					: view.hAlign === 'right'
						? widest / 2 - line.width
						: -widest / 2;
		for (const { layout, font, size, shift } of line.pieces) {
			if (layout.missingGlyphs) warn('Some cell characters have no available font.');
			const ink = parseColor(font.color);
			page.fillColor(ink?.r ?? 0, ink?.g ?? 0, ink?.b ?? 0);
			layout.paint(page, pen, baseline + shift);
			if (font.underline || font.strike)
				paintTextDecoration(
					page,
					{ ...font, sizePx: size },
					fonts,
					pen,
					baseline + shift,
					layout.width,
				);
			pen += layout.width;
		}
	}
	page.restore();
}
