// OpenDocument styles to the workbook's resolved cell formats, column widths and row heights.
// A cell style is the "Default" cell style, then its parent chain, then its own properties;
// number formats come from the style:data-style-name of the same chain.
import { defaultCellStyle } from '../workbook';
import { internStyle } from '../styles';
import { pixelsToColumnWidth } from '../layout/units';
import type {
	Alignment,
	Border,
	BorderEdge,
	BorderStyle,
	CellStyle,
	DifferentialStyle,
	Fill,
	Font,
	Workbook,
} from '../model';
import { NS, attr, is, kids, lengthToPoints } from './odf';
import { readNumberStyles } from './number-styles-read';

type Props = Map<string, string>;

const GROUPS: Record<string, string> = {
	'text-properties': 'text',
	'table-cell-properties': 'cell',
	'paragraph-properties': 'para',
	'table-column-properties': 'column',
	'table-row-properties': 'row',
	'table-properties': 'table',
};

function collect(style: Element, into: Props): void {
	for (const group of kids(style)) {
		const prefix = group.namespaceURI === NS.style ? GROUPS[group.localName] : undefined;
		if (!prefix) continue;
		const list = group.attributes;
		for (let i = 0; i < list.length; i++) {
			const a = list.item(i);
			if (a) into.set(`${prefix}:${a.localName}`, a.value);
		}
		// Automatic foreground and explicit black have different UNO CharColor
		// values. Keep one key so a child style can override either choice.
		if (prefix === 'text' && attr(group, NS.style, 'use-window-font-color') === 'true')
			into.set('text:color', 'auto');
	}
}

export const rgb = (hex: string | undefined): string | undefined =>
	hex && /^#[0-9a-fA-F]{6}$/.test(hex) ? `FF${hex.slice(1).toUpperCase()}` : undefined;

function borderEdge(raw: string | undefined): BorderEdge | undefined | null {
	if (raw === undefined) return undefined;
	if (raw === 'none' || raw === 'hidden') return null;
	let width = 0.75;
	let kind = 'solid';
	let color: string | undefined;
	for (const word of raw.trim().split(/\s+/)) {
		if (word === 'thin') width = 0.75;
		else if (word === 'medium') width = 1.5;
		else if (word === 'thick') width = 2.25;
		else if (/^#/.test(word)) color = rgb(word);
		else if (/^[a-z]+$/.test(word)) kind = word;
		else width = lengthToPoints(word) ?? width;
	}
	let style: BorderStyle =
		width <= 0.5 ? 'hair' : width <= 1 ? 'thin' : width <= 2 ? 'medium' : 'thick';
	if (kind === 'double') style = 'double';
	else if (kind === 'dashed') style = width > 1 ? 'mediumDashed' : 'dashed';
	else if (kind === 'dotted') style = 'dotted';
	return color ? { style, color: { rgb: color } } : { style };
}

function applyBorders(border: Border, props: Props): void {
	const all = borderEdge(props.get('cell:border'));
	for (const side of ['left', 'right', 'top', 'bottom'] as const) {
		const edge = borderEdge(props.get(`cell:border-${side}`)) ?? all;
		if (edge === null) delete border[side];
		else if (edge) border[side] = edge;
	}
	for (const [key, flag] of [
		['diagonal-bl-tr', 'diagonalUp'],
		['diagonal-tl-br', 'diagonalDown'],
	] as const) {
		const edge = borderEdge(props.get(`cell:${key}`));
		if (edge) {
			border.diagonal = edge;
			border[flag] = true;
		}
	}
}

function applyFont(font: Font, props: Props, faces: ReadonlyMap<string, string>): Font {
	const next: Font = { ...font };
	const face = props.get('text:font-name');
	const name =
		(face && faces.get(face)) ?? face ?? props.get('text:font-family')?.replace(/^['"]|['"]$/g, '');
	if (name) {
		next.name = name;
		delete next.scheme;
	}
	const size = lengthToPoints(props.get('text:font-size'));
	if (size) next.size = Math.round(size * 100) / 100;
	const weight = props.get('text:font-weight');
	if (weight) {
		if (weight === 'bold' || Number(weight) >= 600) next.bold = true;
		else delete next.bold;
	}
	const italic = props.get('text:font-style');
	if (italic) {
		if (italic === 'italic' || italic === 'oblique') next.italic = true;
		else delete next.italic;
	}
	const under = props.get('text:text-underline-style');
	if (under) {
		if (under === 'none') delete next.underline;
		else next.underline = props.get('text:text-underline-type') === 'double' ? 'double' : 'single';
	}
	const strike = props.get('text:text-line-through-style');
	if (strike) {
		if (strike === 'none') delete next.strike;
		else next.strike = true;
	}
	const color = props.get('text:color');
	if (color === 'transparent') delete next.color;
	else if (color === 'auto') next.color = { auto: true };
	else if (rgb(color)) next.color = { rgb: rgb(color) as string };
	const position = props.get('text:text-position');
	if (position) {
		const pct = /^(?:super|sub)/.test(position) ? Number.NaN : Number.parseFloat(position);
		if (position.startsWith('super') || pct > 0) next.vertAlign = 'superscript';
		else if (position.startsWith('sub') || pct < 0) next.vertAlign = 'subscript';
		else delete next.vertAlign;
	}
	return next;
}

function applyAlignment(props: Props): Alignment | undefined {
	const out: Alignment = {};
	const h = props.get('para:text-align');
	if (h === 'start' || h === 'left') out.horizontal = 'left';
	else if (h === 'end' || h === 'right') out.horizontal = 'right';
	else if (h === 'center') out.horizontal = 'center';
	else if (h === 'justify') out.horizontal = 'justify';
	const v = props.get('cell:vertical-align');
	if (v === 'top' || v === 'bottom') out.vertical = v;
	else if (v === 'middle') out.vertical = 'center';
	if (props.get('cell:wrap-option') === 'wrap') out.wrapText = true;
	if (props.get('cell:shrink-to-fit') === 'true') out.shrinkToFit = true;
	const margin = lengthToPoints(props.get('para:margin-left'));
	if (margin && margin > 0) out.indent = Math.max(1, Math.round(margin / 10));
	const angle = Number.parseFloat(props.get('cell:rotation-angle') ?? '');
	if (Number.isFinite(angle) && angle !== 0) {
		const deg = ((Math.round(angle) % 360) + 360) % 360;
		out.textRotation = deg <= 90 ? deg : deg >= 270 ? 90 + (360 - deg) : 0;
	}
	return Object.keys(out).length ? out : undefined;
}

const MAX_COLUMN_WIDTH = 255;
const MAX_ROW_HEIGHT = 409;

export interface OdsStyleBook {
	/** The workbook style id of a cell style name (0, the default, when unknown). */
	cellStyle(name: string | undefined): number;
	differential(name: string): DifferentialStyle | undefined;
	conditionalMaps(name: string): readonly Element[];
	textFont(name: string, base: Font): Font;
	columnWidth(name: string | undefined): { width?: number; hidden?: boolean };
	rowHeight(name: string | undefined): { height?: number; custom?: boolean };
	table(name: string | undefined): { visible: boolean; tabColor?: string; rtl: boolean };
}

/** Reads the styles of `roots` (the styles part, then the content part) into `workbook`. */
export function createStyleBook(workbook: Workbook, roots: readonly Element[]): OdsStyleBook {
	const named = new Map<string, Element>();
	const defaults = new Map<string, Element>();
	const faces = new Map<string, string>();
	for (const root of roots)
		for (const container of kids(root)) {
			for (const el of kids(container)) {
				if (is(el, NS.style, 'font-face')) {
					const name = attr(el, NS.style, 'name');
					const family = attr(el, NS.svg, 'font-family');
					if (name && family) faces.set(name, family.replace(/^['"]|['"]$/g, ''));
				} else if (is(el, NS.style, 'default-style')) {
					defaults.set(attr(el, NS.style, 'family') ?? '', el);
				} else if (is(el, NS.style, 'style')) {
					const name = attr(el, NS.style, 'name');
					if (name) named.set(`${attr(el, NS.style, 'family') ?? ''}:${name}`, el);
					const display = attr(el, NS.style, 'display-name');
					if (display && attr(el, NS.style, 'family') === 'table-cell')
						named.set(`table-cell:${display}`, el);
				}
			}
		}
	const formats = readNumberStyles(roots);

	const chain = (family: string, name: string | undefined): Element[] => {
		const list: Element[] = [];
		for (let n = name, i = 0; n && i < 16; i++) {
			const el = named.get(`${family}:${n}`);
			if (!el || list.includes(el)) break;
			list.unshift(el);
			n = attr(el, NS.style, 'parent-style-name');
		}
		const base = defaults.get(family);
		return base ? [base, ...list] : list;
	};
	const flatten = (family: string, name: string | undefined): { props: Props; data?: string } => {
		const props: Props = new Map();
		let data: string | undefined;
		for (const el of chain(family, name)) {
			collect(el, props);
			data = attr(el, NS.style, 'data-style-name') ?? data;
		}
		return data === undefined ? { props } : { props, data };
	};

	// The "Default" cell style is the workbook's normal style.
	const base = flatten('table-cell', 'Default');
	const normal = defaultCellStyle();
	normal.font = applyFont({ ...normal.font, color: { auto: true } }, base.props, faces);
	workbook.styles[0] = normal;
	const first = workbook.namedStyles[0];
	if (first) first.style = normal;

	const cache = new Map<string, number>();
	const overrides = new Map<string, DifferentialStyle>();
	const maps = new Map<string, Element[]>();
	const textProps = new Map<string, Props>();
	const build = (name: string): number => {
		const { props, data } = flatten('table-cell', name);
		const style: CellStyle = {
			font: applyFont(normal.font, props, faces),
			fill: { type: 'pattern', pattern: 'none' } as Fill,
			border: {},
			numFmt: (data && formats.get(data)) || 'General',
		};
		const bg = rgb(props.get('cell:background-color'));
		if (bg) style.fill = { type: 'pattern', pattern: 'solid', fgColor: { rgb: bg } };
		applyBorders(style.border, props);
		const alignment = applyAlignment(props);
		if (alignment) style.alignment = alignment;
		const protect = props.get('cell:cell-protect');
		if (protect !== undefined)
			style.protection = {
				locked: /protected/.test(protect),
				hidden: /formula-hidden/.test(protect),
			};
		return internStyle(workbook, style);
	};

	return {
		conditionalMaps(name) {
			const known = maps.get(name);
			if (known) return known;
			// Use the nearest declaration, including a map inherited from a named style.
			for (const style of chain('table-cell', name).reverse()) {
				const entries = kids(style).filter((node) => is(node, NS.style, 'map'));
				if (entries.length) {
					maps.set(name, entries);
					return entries;
				}
			}
			maps.set(name, []);
			return [];
		},
		differential(name) {
			const known = overrides.get(name);
			if (known) return known;
			if (!named.has(`table-cell:${name}`)) return undefined;
			const props: Props = new Map();
			const style: DifferentialStyle = {};
			// Inherit the named style's explicit changes without resetting the base cell font.
			for (const el of chain('table-cell', name)) {
				if (el === defaults.get('table-cell') || el === named.get('table-cell:Default')) continue;
				collect(el, props);
				const code = formats.get(attr(el, NS.style, 'data-style-name') ?? '');
				if (code) style.numFmt = code;
			}
			const font = applyFont({}, props, faces);
			if (props.has('text:font-weight')) font.bold ??= false;
			if (props.has('text:font-style')) font.italic ??= false;
			if (props.has('text:text-line-through-style')) font.strike ??= false;
			if (Object.keys(font).length) style.font = font;
			const bg = rgb(props.get('cell:background-color'));
			if (bg) style.fill = { type: 'pattern', pattern: 'solid', fgColor: { rgb: bg } };
			const border: Border = {};
			applyBorders(border, props);
			if (Object.keys(border).length) style.border = border;
			overrides.set(name, style);
			return style;
		},
		textFont(name, font) {
			if (!named.has(`text:${name}`)) return font;
			let props = textProps.get(name);
			if (!props) textProps.set(name, (props = flatten('text', name).props));
			return applyFont(font, props, faces);
		},
		cellStyle(name) {
			if (!name) return 0;
			let id = cache.get(name);
			if (id === undefined) cache.set(name, (id = build(name)));
			return id;
		},
		columnWidth(name) {
			const { props } = flatten('table-column', name);
			const pt = lengthToPoints(props.get('column:column-width'));
			const hidden = pt === 0 ? true : undefined;
			// Excel columns are 0 to 255 characters wide.
			const width = pt
				? Math.min(MAX_COLUMN_WIDTH, pixelsToColumnWidth(Math.round((pt / 72) * 96)))
				: undefined;
			return { ...(width ? { width } : {}), ...(hidden ? { hidden } : {}) };
		},
		rowHeight(name) {
			const { props } = flatten('table-row', name);
			const height = lengthToPoints(props.get('row:row-height'));
			const custom = props.get('row:use-optimal-row-height') === 'false';
			return {
				// Excel rows are 0 to 409 points high.
				...(height ? { height: Math.min(MAX_ROW_HEIGHT, Math.round(height * 100) / 100) } : {}),
				...(custom ? { custom } : {}),
			};
		},
		table(name) {
			const { props } = flatten('table', name);
			const tab = rgb(props.get('table:tab-color'));
			return {
				visible: props.get('table:display') !== 'false',
				rtl: props.get('table:writing-mode') === 'rl-tb',
				...(tab ? { tabColor: tab } : {}),
			};
		},
	};
}
