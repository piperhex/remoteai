import type { CellRange } from '../address';
import type {
	CellStyle,
	CellValue,
	Color,
	HorizontalAlignment,
	Hyperlink,
	VerticalAlignment,
} from '../model';
import { type StylePatch, patchStyle } from '../styles';
import { parseCellInput } from './deps';
import type { ClipboardCell, ClipboardCells } from './types';
import { isDateValue, shiftDateSerial } from './clipboard-date-system';
import { hyperlinkFromHtmlAttributes } from './clipboard-links';
import {
	decodeHtmlEntities,
	parseCssColorHex,
	parseCssDeclarations,
	parseHtmlAttributes,
} from '../../text/html-tokens';

/** A CSS colour (`#rgb`, `#rrggbb`, `rgb()`, a basic name) as a model colour. */
export function parseCssColor(text: string): Color | undefined {
	const rgb = parseCssColorHex(text);
	return rgb ? { rgb } : undefined;
}

/** Cell text keeps `&nbsp;` as an ordinary space, as Excel's own paste does. */
export function decodeEntities(text: string): string {
	return decodeHtmlEntities(text.replace(/&nbsp;/gi, ' '));
}

const parseAttributes = parseHtmlAttributes;
const parseCss = parseCssDeclarations;

/** Excel writes `mso-number-format:"0\.00"` with `\` escapes and `\0022` for quotes. */
function decodeNumberFormat(text: string): string {
	return text
		.replace(/^["']|["']$/g, '')
		.replace(/\\([0-9A-Fa-f]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
		.replace(/\\(.)/g, '$1');
}

const H_ALIGN: Record<string, HorizontalAlignment> = {
	left: 'left',
	center: 'center',
	right: 'right',
	justify: 'justify',
};
const V_ALIGN: Record<string, VerticalAlignment> = {
	top: 'top',
	middle: 'center',
	bottom: 'bottom',
};

function stylePatchFromCss(css: Map<string, string>, inner: string): StylePatch {
	const patch: StylePatch = {};
	const font: NonNullable<StylePatch['font']> = {};
	const weight = css.get('font-weight');
	if ((weight && (weight === 'bold' || Number(weight) >= 600)) || /<(b|strong)\b/i.test(inner))
		font.bold = true;
	if (css.get('font-style') === 'italic' || /<(i|em)\b/i.test(inner)) font.italic = true;
	const decoration = css.get('text-decoration') ?? '';
	if (decoration.includes('underline') || /<u\b/i.test(inner)) font.underline = 'single';
	if (decoration.includes('line-through') || /<(s|strike)\b/i.test(inner)) font.strike = true;
	const color = css.get('color');
	const fontColor = color && parseCssColor(color);
	if (fontColor) font.color = fontColor;
	const size = /^([\d.]+)(pt|px)$/.exec(css.get('font-size') ?? '');
	if (size) font.size = Number(size[1]) * (size[2] === 'px' ? 0.75 : 1);
	const family = css
		.get('font-family')
		?.split(',')[0]
		?.trim()
		.replace(/^["']|["']$/g, '');
	if (family) font.name = family;
	if (Object.keys(font).length) patch.font = font;
	const background = css.get('background-color') ?? css.get('background');
	const fill = background && parseCssColor(background.split(/\s+/)[0] ?? '');
	if (fill) patch.fill = { type: 'pattern', pattern: 'solid', fgColor: fill };
	// Own alignment names only, so `text-align:constructor` is unknown.
	const hName = css.get('text-align') ?? '';
	const vName = css.get('vertical-align') ?? '';
	const h = Object.hasOwn(H_ALIGN, hName) ? H_ALIGN[hName] : undefined;
	const v = Object.hasOwn(V_ALIGN, vName) ? V_ALIGN[vName] : undefined;
	if (h || v) patch.alignment = { ...(h ? { horizontal: h } : {}), ...(v ? { vertical: v } : {}) };
	const numFmt = css.get('mso-number-format');
	if (numFmt) patch.numFmt = decodeNumberFormat(numFmt);
	return patch;
}

/** Drops every `<!-- ... -->` span by index scanning (no backtracking). */
function removeComments(text: string): string {
	let out = '';
	let from = 0;
	for (;;) {
		const open = text.indexOf('<!--', from);
		const close = open < 0 ? -1 : text.indexOf('-->', open + 4);
		if (close < 0) return out + text.slice(from);
		out += text.slice(from, open);
		from = close + 3;
	}
}

/** Drops every `<...>` span that holds no inner `<` or `>`, in one linear pass. */
function removeTags(text: string): string {
	let out = '';
	let i = 0;
	while (i < text.length) {
		const ch = text[i] as string;
		if (ch === '<') {
			let j = i + 1;
			while (j < text.length && text[j] !== '<' && text[j] !== '>') j++;
			if (text[j] === '>') {
				i = j + 1;
				continue;
			}
		}
		out += ch;
		i++;
	}
	return out;
}

/** Removes comments and tags, repeating until stable so nested fragments cannot reassemble. */
function stripTags(markup: string): string {
	let previous: string;
	let text = markup;
	do {
		previous = text;
		text = removeTags(removeComments(text));
	} while (text !== previous);
	return removeAll(text, ['<!--', '-->']);
}

/** Deletes every occurrence of each token, repeating until none can reassemble. */
function removeAll(text: string, tokens: string[]): string {
	let current = text;
	let previous: string;
	do {
		previous = current;
		for (const token of tokens) current = current.split(token).join('');
	} while (current !== previous);
	return current;
}

function cellText(inner: string): string {
	return decodeEntities(
		stripTags(inner.replace(/<br\s*\/?>/gi, '\u0000'))
			.replace(/\s+/g, ' ')
			.replace(/ ?\u0000 ?/g, '\n'),
	)
		.replace(/ /g, ' ')
		.trim();
}

/** How to read a pasted table into the target workbook. */
export interface HtmlParseOptions {
	/** The target workbook's date system (`Workbook.date1904`). */
	date1904?: boolean;
}

/**
 * Parses the first `<table>` of clipboard HTML (as Excel, Sheets or a browser write it) into
 * cells. Class rules in `<style>` and inline styles become formats over `base`; `x:num` and
 * `mso-number-format` are honoured; row and column spans become merges.
 */
export function parseHtmlTable(
	html: string,
	base: CellStyle,
	options: HtmlParseOptions = {},
): ClipboardCells | undefined {
	const tableMatch = /<table\b([^>]*)>([\s\S]*?)<\/table>/i.exec(html);
	const table = tableMatch?.[2];
	if (table === undefined) return undefined;
	// The date system of the workbook a table was copied from, when it says (this library writes
	// it; Excel and Sheets write nothing, so their tables read as before).
	const marker = /\bdata-ooxml-date1904="(true|false)"/i.exec(tableMatch?.[1] ?? '')?.[1];
	const sourceDate1904 = marker === undefined ? undefined : marker.toLowerCase() === 'true';
	const shiftFrom =
		sourceDate1904 !== undefined && sourceDate1904 !== (options.date1904 ?? false)
			? sourceDate1904
			: undefined;
	const classes = new Map<string, string>();
	for (const block of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
		for (const rule of removeAll(block[1] ?? '', ['<!--', '-->']).matchAll(
			/\.([\w-]+)\s*\{([^}]*)\}/g,
		))
			classes.set(rule[1] ?? '', rule[2] ?? '');
	const grid: (ClipboardCell | null)[][] = [];
	const taken = new Set<string>();
	const merges: CellRange[] = [];
	const hyperlinks: Hyperlink[] = [];
	let r = 0;
	let spanned = 0;
	for (const tr of table.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/tbody|<\/table|$)/gi)) {
		const row = (grid[r] ??= []);
		let c = 0;
		for (const td of (tr[1] ?? '').matchAll(
			/<t([dh])\b([^>]*)>([\s\S]*?)(?:<\/t[dh]>|(?=<t[dh]\b)|$)/gi,
		)) {
			while (taken.has(`${r},${c}`)) c++;
			const attrs = parseAttributes(td[2] ?? '');
			const inner = td[3] ?? '';
			const css = new Map<string, string>();
			for (const name of (attrs.get('class') ?? '').split(/\s+/))
				for (const [k, v] of parseCss(classes.get(name) ?? '')) css.set(k, v);
			for (const [k, v] of parseCss(attrs.get('style') ?? '')) css.set(k, v);
			const patch = stylePatchFromCss(css, inner);
			if (td[1]?.toLowerCase() === 'h') patch.font = { bold: true, ...patch.font };
			const text = cellText(inner);
			row[c] =
				text === '' && !Object.keys(patch).length
					? null
					: toCell(text, attrs, patch, base, shiftFrom);
			if (r >= MAX_PASTE_ROWS || c >= MAX_PASTE_COLS) continue;
			let rowSpan = clampSpan(attrs.get('rowspan'), MAX_PASTE_ROWS - r);
			let colSpan = clampSpan(attrs.get('colspan'), MAX_PASTE_COLS - c);
			// A span that would push the paste past its cell budget is not expanded.
			if (spanned + rowSpan * colSpan > MAX_PASTE_CELLS) rowSpan = colSpan = 1;
			spanned += rowSpan * colSpan;
			const anchor = /<a\b([^>]*)>/i.exec(inner);
			const linkAttrs = anchor ? parseAttributes(anchor[1] ?? '') : undefined;
			const link = hyperlinkFromHtmlAttributes(linkAttrs, {
				start: { row: r, col: c },
				end: { row: r + rowSpan - 1, col: c + colSpan - 1 },
			});
			if (link) hyperlinks.push(link);
			if (rowSpan > 1 || colSpan > 1)
				merges.push({
					start: { row: r, col: c },
					end: { row: r + rowSpan - 1, col: c + colSpan - 1 },
				});
			for (let dr = 0; dr < rowSpan; dr++)
				for (let dc = 0; dc < colSpan; dc++) {
					taken.add(`${r + dr},${c + dc}`);
					if (dr || dc) (grid[r + dr] ??= [])[c + dc] = null;
				}
			c += colSpan;
		}
		r++;
	}
	const rows = grid.length;
	let cols = 0;
	for (const g of grid) if (g && g.length > cols) cols = g.length;
	if (rows * cols > MAX_PASTE_CELLS) return undefined;
	const data = Array.from({ length: rows }, (_v, i) =>
		Array.from({ length: cols }, (_w, j) => grid[i]?.[j] ?? null),
	);
	return rows && cols ? { rows, cols, data, merges, hyperlinks } : undefined;
}

/** The most rows, columns and (expanded) cells one pasted table may fill. */
export const MAX_PASTE_ROWS = 1_048_576;
export const MAX_PASTE_COLS = 16_384;
export const MAX_PASTE_CELLS = 1_000_000;

/** A rowspan / colspan attribute as a whole number between 1 and `max`. */
function clampSpan(attr: string | undefined, max: number): number {
	const n = Math.trunc(Number(attr ?? 1));
	return Math.min(Math.max(1, Number.isFinite(n) ? n : 1), Math.max(1, max));
}

function toCell(
	text: string,
	attrs: Map<string, string>,
	patch: StylePatch,
	base: CellStyle,
	shiftFrom: boolean | undefined,
): ClipboardCell {
	let value: CellValue = text;
	const num = attrs.get('x:num');
	if (num !== undefined && num !== '' && Number.isFinite(Number(num))) {
		value = Number(num);
		// A date serial from the other date system keeps its calendar date (`shiftFrom` is the
		// source's system, set only when it differs from the target's).
		if (shiftFrom !== undefined && isDateValue(patch.numFmt, value))
			value = shiftDateSerial(value, shiftFrom) ?? text;
	} else if (attrs.has('x:bool')) value = text.toUpperCase() === 'TRUE';
	else if (patch.numFmt !== '@' && text !== '') {
		const parsed = parseCellInput(text);
		if (parsed.formula === undefined) value = parsed.value;
		if (!patch.numFmt && parsed.numFmt && typeof value === 'number') patch.numFmt = parsed.numFmt;
	}
	return { value, text, style: patchStyle(base, patch) };
}
