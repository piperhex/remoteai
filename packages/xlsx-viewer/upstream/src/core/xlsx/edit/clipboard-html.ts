import type { CellRange } from '../address';
import type { CellStyle, Color, Hyperlink, ThemePalette } from '../model';
import { htmlHref } from './clipboard-links';
import type { ClipboardCells } from './types';

export const escapeHtml = (text: string): string =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const PLAIN_FAMILY = /^-?[\p{L}_][\p{L}\p{N}_-]*(?: -?[\p{L}_][\p{L}\p{N}_-]*)*$/u;
const CSS_WIDE = /^(?:inherit|initial|unset|revert|revert-layer|default)$/iu;

/**
 * A font name as one CSS family: the name as it is when it is plain words, otherwise quoted with
 * nothing in it that could end the string, so a name cannot add a declaration (a `url()` that
 * loads when the clipboard HTML is pasted into another application).
 */
export function cssFamilyName(name: string): string | undefined {
	const trimmed = name.trim();
	// Identifier words only: a word that starts with a digit would make the declaration invalid.
	if (trimmed.length <= 100 && PLAIN_FAMILY.test(trimmed) && !CSS_WIDE.test(trimmed)) {
		return trimmed;
	}
	const cleaned = trimmed.replace(/[\x00-\x1f\x7f\p{Zl}\p{Zp}"\\<>]/gu, '');
	return cleaned ? `"${cleaned}"` : undefined;
}

/** A colour as CSS hex; theme colours ignore tint, legacy indexed colours are skipped. */
export function cssColor(color: Color | undefined, theme: ThemePalette): string | undefined {
	if (!color || color.auto) return undefined;
	if (color.rgb) return `#${color.rgb.slice(-6)}`;
	if (color.theme !== undefined) {
		const hex = theme.colors[color.theme];
		return hex ? `#${hex}` : undefined;
	}
	return undefined;
}

function cssFor(style: CellStyle | undefined, theme: ThemePalette): string {
	if (!style) return '';
	const css: string[] = [];
	const font = style.font;
	const family = font.name ? cssFamilyName(font.name) : undefined;
	if (family) css.push(`font-family:${family}`);
	if (font.size) css.push(`font-size:${font.size}pt`);
	if (font.bold) css.push('font-weight:700');
	if (font.italic) css.push('font-style:italic');
	const decorations = [font.underline ? 'underline' : '', font.strike ? 'line-through' : ''].filter(
		Boolean,
	);
	if (decorations.length) css.push(`text-decoration:${decorations.join(' ')}`);
	const color = cssColor(font.color, theme);
	if (color && color !== '#000000') css.push(`color:${color}`);
	if (style.fill.type === 'pattern' && style.fill.pattern === 'solid') {
		const bg = cssColor(style.fill.fgColor, theme);
		if (bg) css.push(`background:${bg}`);
	}
	const h = style.alignment?.horizontal;
	if (h && h !== 'general') css.push(`text-align:${h === 'centerContinuous' ? 'center' : h}`);
	const v = style.alignment?.vertical;
	if (v) css.push(`vertical-align:${v === 'center' ? 'middle' : v}`);
	if (style.alignment?.wrapText) css.push('white-space:normal');
	if (style.numFmt !== 'General')
		css.push(`mso-number-format:"${style.numFmt.replace(/\\/g, '\\\\').replace(/"/g, '\\0022')}"`);
	return css.join(';');
}

/** The `data-ooxml-date1904` marker for a table, empty when the source date system is unknown. */
const dateSystemAttr = (cells: ClipboardCells): string =>
	cells.date1904 === undefined ? '' : ` data-ooxml-date1904="${cells.date1904}"`;

/** An HTML table for the system clipboard, with inline styles and merged cells as spans. */
export function toHtml(cells: ClipboardCells, theme: ThemePalette): string {
	const links = new Map<string, Hyperlink>();
	for (const link of cells.hyperlinks ?? [])
		for (let r = link.range.start.row; r <= link.range.end.row; r++)
			for (let c = link.range.start.col; c <= link.range.end.col; c++) links.set(`${r},${c}`, link);
	const covered = new Set<string>();
	const spans = new Map<string, CellRange>();
	for (const m of cells.merges) {
		spans.set(`${m.start.row},${m.start.col}`, m);
		for (let r = m.start.row; r <= m.end.row; r++)
			for (let c = m.start.col; c <= m.end.col; c++)
				if (r !== m.start.row || c !== m.start.col) covered.add(`${r},${c}`);
	}
	// Cells of a copied block share their format objects: one style attribute per format.
	const styleAttrs = new Map<CellStyle | undefined, string>();
	const styleAttr = (style: CellStyle | undefined): string => {
		let attr = styleAttrs.get(style);
		if (attr === undefined) {
			const css = cssFor(style, theme);
			styleAttrs.set(style, (attr = css ? `style="${escapeHtml(css)}"` : ''));
		}
		return attr;
	};
	const rows: string[] = [];
	for (let r = 0; r < cells.rows; r++) {
		const tds: string[] = [];
		for (let c = 0; c < cells.cols; c++) {
			const key = covered.size || spans.size || links.size ? `${r},${c}` : '';
			if (covered.has(key)) continue;
			const cell = cells.data[r]?.[c] ?? null;
			const attrs: string[] = [];
			const span = spans.get(key);
			if (span && span.end.row > span.start.row)
				attrs.push(`rowspan="${span.end.row - span.start.row + 1}"`);
			if (span && span.end.col > span.start.col)
				attrs.push(`colspan="${span.end.col - span.start.col + 1}"`);
			if (cell && typeof cell.value === 'number') attrs.push(`x:num="${cell.value}"`);
			const css = styleAttr(cell?.style);
			if (css) attrs.push(css);
			let text = escapeHtml(cell?.text ?? '').replace(/\n/g, '<br>');
			const link = links.get(key);
			const href = htmlHref(link);
			if (href)
				text = `<a href="${escapeHtml(href)}"${link?.tooltip ? ` title="${escapeHtml(link.tooltip)}"` : ''}>${text}</a>`;
			tds.push(`<td${attrs.length ? ` ${attrs.join(' ')}` : ''}>${text}</td>`);
		}
		rows.push(`<tr>${tds.join('')}</tr>`);
	}
	return (
		'<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>' +
		// The source date system, so a paste into the other one moves the dates.
		`<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse"${dateSystemAttr(cells)}>${rows.join('')}</table>` +
		'</body></html>'
	);
}
