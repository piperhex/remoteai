/** Shared helpers for the chart SVG painters. */

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export const TEXT_COLOR = '#595959';
export const GRID_COLOR = '#D9D9D9';
export const AXIS_COLOR = '#BFBFBF';
export const FONT_SIZE = 10;
export const CHART_INSET_PX = 8;

const ESC_NEEDED = /[&<>"']/;
const ESC_PATTERN = /[&<>"']/g;
const ESC_MAP: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};

/** Escapes text for SVG content and attribute values. */
export function esc(text: string): string {
	if (!ESC_NEEDED.test(text)) return text;
	return text.replace(ESC_PATTERN, (ch) => ESC_MAP[ch] ?? ch);
}

/** A coordinate with at most two decimals. */
export const n = (value: number): string => String(Math.round(value * 100) / 100);

/** Rough text width for layout (no measurement available in a DOM-free painter). */
export const textWidth = (text: string, size = FONT_SIZE): number => text.length * size * 0.55;

export function text(
	x: number,
	y: number,
	content: string,
	attrs: {
		anchor?: 'start' | 'middle' | 'end';
		size?: number;
		weight?: string;
		baseline?: string;
		fill?: string;
		family?: string;
		italic?: boolean;
		underline?: boolean;
		filter?: string;
		precisePosition?: boolean;
		length?: number;
		proportionalPdfAdvances?: boolean;
		pdfDeviceFontSize?: number;
		pdfLayoutFontSize?: number;
		pdfWidthScale?: number;
		pdfPairPlacement?: boolean;
		roundPdfOrigin?: boolean;
	} = {},
): string {
	const coord = attrs.precisePosition ? (value: number) => value.toFixed(4) : n;
	const parts = [`x="${coord(x)}"`, `y="${coord(y)}"`];
	parts.push(`font-size="${attrs.size ?? FONT_SIZE}"`);
	parts.push(`fill="${esc(attrs.fill ?? TEXT_COLOR)}"`);
	if (attrs.length !== undefined) parts.push(`textLength="${n(attrs.length)}"`);
	if (attrs.proportionalPdfAdvances) parts.push('data-pdf-proportional-advances="true"');
	if (attrs.pdfDeviceFontSize !== undefined)
		parts.push(`data-pdf-device-font-size="${attrs.pdfDeviceFontSize}"`);
	if (attrs.pdfLayoutFontSize !== undefined)
		parts.push(`data-pdf-layout-font-size="${attrs.pdfLayoutFontSize}"`);
	if (attrs.pdfWidthScale !== undefined)
		parts.push(`data-pdf-width-scale="${attrs.pdfWidthScale}"`);
	if (attrs.pdfPairPlacement) parts.push('font-kerning="normal" data-pdf-pair-placement="true"');
	if (attrs.roundPdfOrigin) parts.push('data-pdf-round-origin="true"');
	if (attrs.anchor && attrs.anchor !== 'start') parts.push(`text-anchor="${attrs.anchor}"`);
	if (attrs.weight) parts.push(`font-weight="${attrs.weight}"`);
	if (attrs.baseline) parts.push(`dominant-baseline="${attrs.baseline}"`);
	if (attrs.family) parts.push(`font-family="${esc(attrs.family)}"`);
	if (attrs.filter) parts.push(`filter="${esc(attrs.filter)}"`);
	if (attrs.italic !== undefined) parts.push(`font-style="${attrs.italic ? 'italic' : 'normal'}"`);
	if (attrs.underline !== undefined)
		parts.push(`text-decoration="${attrs.underline ? 'underline' : 'none'}"`);
	return `<text ${parts.join(' ')}>${esc(content)}</text>`;
}

export const line = (
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	stroke: string,
	width = 1,
): string =>
	`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${stroke}" stroke-width="${width}"/>`;

export const rect = (
	x: number,
	y: number,
	w: number,
	h: number,
	fill: string,
	filter?: string,
): string =>
	`<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, w))}" height="${n(Math.max(0, h))}" fill="${fill}"${filter ? ` filter="${esc(filter)}"` : ''}/>`;

/** Shortens text to fit `maxWidth` (estimated) with an ellipsis. */
export function fit(content: string, maxWidth: number, size = FONT_SIZE): string {
	if (textWidth(content, size) <= maxWidth) return content;
	const chars = Math.max(1, Math.floor(maxWidth / (size * 0.55)) - 1);
	return `${content.slice(0, chars)}…`;
}
