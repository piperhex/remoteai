// Workbook cell formats to OpenDocument automatic styles (`ce<id>` table-cell styles), fonts
// and data styles. Only what differs from the workbook's normal format is written.
import { resolveColor } from '../layout/colors';
import { styleAt } from '../styles';
import { cellFont, fontFamilyName } from '../layout/style-view';
import type {
	Border,
	BorderEdge,
	CellStyle,
	Color,
	DifferentialStyle,
	Font,
	Workbook,
} from '../model';
import { NumberStyleWriter } from './number-styles-write';
import { esc } from './odf';

const BORDER_WIDTH: Record<string, string> = {
	hair: '0.26pt',
	thin: '0.75pt',
	dotted: '0.75pt',
	dashed: '0.75pt',
	dashDot: '0.75pt',
	dashDotDot: '0.75pt',
	medium: '1.5pt',
	mediumDashed: '1.5pt',
	mediumDashDot: '1.5pt',
	mediumDashDotDot: '1.5pt',
	slantDashDot: '1.5pt',
	thick: '2.25pt',
	double: '2.25pt',
};

/** `#RRGGBB` of a colour, resolving theme slots through the workbook theme. */
export function colorHex(workbook: Workbook, color: Color | undefined): string | undefined {
	const hex = resolveColor(color, workbook.theme)?.replace('#', '').slice(-6);
	return hex && /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toUpperCase()}` : undefined;
}

function edge(workbook: Workbook, e: BorderEdge | undefined): string {
	if (!e) return 'none';
	const kind = /dotted|Dot/.test(e.style)
		? e.style === 'dotted'
			? 'dotted'
			: 'dashed'
		: /dashed/i.test(e.style)
			? 'dashed'
			: e.style === 'double'
				? 'double'
				: 'solid';
	return `${BORDER_WIDTH[e.style] ?? '0.75pt'} ${kind} ${colorHex(workbook, e.color) ?? '#000000'}`;
}

function borders(workbook: Workbook, b: Border, sparse = false): string {
	const sides = ['top', 'bottom', 'left', 'right'] as const;
	if (!sides.some((s) => b[s]) && !b.diagonal) return '';
	let out = sides
		.filter((s) => !sparse || b[s])
		.map((s) => ` fo:border-${s}="${edge(workbook, b[s])}"`)
		.join('');
	if (b.diagonal) {
		if (b.diagonalUp) out += ` style:diagonal-bl-tr="${edge(workbook, b.diagonal)}"`;
		if (b.diagonalDown) out += ` style:diagonal-tl-br="${edge(workbook, b.diagonal)}"`;
	}
	return out;
}

export interface WrittenStyles {
	/** Markup of the automatic styles (number and cell styles). */
	xml: string[];
	named: string[];
	differential(style: DifferentialStyle, loss: Set<string>): string;
	fonts: Set<string>;
	textStyle(font: Font): string;
	/** The `style:name` of the format and its number format kind. */
	use(styleId: number | undefined): {
		name: string;
		kind: 'date' | 'time' | 'percent' | 'number' | 'text' | 'general';
		numFmt: string;
	};
}

/** Collects the styles of the cells written; `use` allocates each one on first sight. */
export function createStyleWriter(workbook: Workbook): WrittenStyles {
	const data = new NumberStyleWriter();
	const namedData = new NumberStyleWriter('CFN');
	const named = new Map<string, string>();
	const used = new Map<number, ReturnType<WrittenStyles['use']>>();
	const xml: string[] = [];
	const fonts = new Set<string>();
	const normal = workbook.styles[0] as CellStyle;
	const textStyles = new Map<string, string>();
	const fontProperties = (f: Font, run = false, sparse = false): string => {
		const n: Font = run || sparse ? {} : normal.font;
		const text: string[] = [];
		if (f.name && f.name !== n.name) {
			fonts.add(f.name);
			text.push(` style:font-name="${esc(f.name)}"`);
		}
		if (f.size && f.size !== n.size) text.push(` fo:font-size="${f.size}pt"`);
		if (f.bold) text.push(' fo:font-weight="bold"');
		else if (run || (sparse && f.bold === false)) text.push(' fo:font-weight="normal"');
		if (f.italic) text.push(' fo:font-style="italic"');
		else if (run || (sparse && f.italic === false)) text.push(' fo:font-style="normal"');
		if (f.underline)
			text.push(
				` style:text-underline-style="solid" style:text-underline-type="${/double/i.test(f.underline) ? 'double' : 'single'}"`,
			);
		else if (run) text.push(' style:text-underline-style="none"');
		if (f.strike) text.push(' style:text-line-through-style="solid"');
		else if (run || (sparse && f.strike === false))
			text.push(' style:text-line-through-style="none"');
		const color = colorHex(workbook, f.color) ?? (run ? '#000000' : undefined);
		if (f.color?.auto) {
			if (!n.color?.auto) text.push(' style:use-window-font-color="true"');
		} else if (color && color !== colorHex(workbook, n.color)) text.push(` fo:color="${color}"`);
		if (f.vertAlign)
			text.push(
				` style:text-position="${f.vertAlign === 'superscript' ? 'super 58%' : 'sub 58%'}"`,
			);
		else if (run) text.push(' style:text-position="0% 100%"');
		return text.length ? `<style:text-properties${text.join('')}/>` : '';
	};
	const build = (id: number): ReturnType<WrittenStyles['use']> => {
		const style = styleAt(workbook, id);
		const number = data.styleFor(style.numFmt);
		const props = [fontProperties(style.font)];
		const cell: string[] = [];
		if (style.fill.type === 'pattern' && style.fill.pattern === 'solid') {
			const bg = colorHex(workbook, style.fill.fgColor);
			if (bg) cell.push(` fo:background-color="${bg}"`);
		}
		const b = borders(workbook, style.border);
		if (b) cell.push(b);
		const a = style.alignment;
		if (a?.vertical)
			cell.push(
				` style:vertical-align="${a.vertical === 'center' ? 'middle' : a.vertical === 'top' ? 'top' : 'bottom'}"`,
			);
		if (a?.wrapText) cell.push(' fo:wrap-option="wrap"');
		if (a?.shrinkToFit) cell.push(' style:shrink-to-fit="true"');
		if (a?.textRotation && a.textRotation <= 180)
			cell.push(
				` style:rotation-angle="${a.textRotation <= 90 ? a.textRotation : 360 - (a.textRotation - 90)}"`,
			);
		if (style.protection && (style.protection.locked === false || style.protection.hidden))
			cell.push(
				` style:cell-protect="${style.protection.hidden ? (style.protection.locked === false ? 'formula-hidden' : 'protected formula-hidden') : 'none'}"`,
			);
		if (cell.length) props.push(`<style:table-cell-properties${cell.join('')}/>`);
		const para: string[] = [];
		const h = a?.horizontal;
		if (h === 'left') para.push(' fo:text-align="start"');
		else if (h === 'right') para.push(' fo:text-align="end"');
		else if (h === 'center' || h === 'centerContinuous') para.push(' fo:text-align="center"');
		else if (h === 'justify' || h === 'distributed') para.push(' fo:text-align="justify"');
		if (a?.indent) para.push(` fo:margin-left="${Math.min(a.indent, 250) * 10}pt"`);
		if (para.length) props.push(`<style:paragraph-properties${para.join('')}/>`);
		const name = `ce${id}`;
		xml.push(
			`<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${number ? ` style:data-style-name="${number.name}"` : ''}>${props.join('')}</style:style>`,
		);
		return { name, kind: number?.kind ?? 'general', numFmt: style.numFmt };
	};
	return {
		get xml() {
			return [...data.xml, ...xml];
		},
		get named() {
			return [
				...namedData.xml,
				...Array.from(named, ([body, name]) => `<style:style style:name="${name}"${body}`),
			];
		},
		differential(style, loss) {
			let props = style.border ? borders(workbook, style.border, true) : '';
			if (style.fill) {
				const fill = style.fill;
				const color =
					fill.type === 'pattern' && fill.pattern === 'solid'
						? colorHex(workbook, fill.bgColor ?? fill.fgColor)
						: undefined;
				if (color) props += ` fo:background-color="${color}"`;
				else loss.add('Some conditional fills could not be saved in .ods.');
			}
			const number = style.numFmt && namedData.styleFor(style.numFmt);
			const format = number ? ` style:data-style-name="${number.name}"` : '';
			const text = style.font ? fontProperties(style.font, false, true) : '';
			const cell = props ? `<style:table-cell-properties${props}/>` : '';
			const body = ` style:family="table-cell" style:parent-style-name="Default"${format}>${text}${cell}</style:style>`;
			const existing = named.get(body);
			if (existing) return existing;
			const name = `CF${named.size + 1}`;
			named.set(body, name);
			return name;
		},
		fonts,
		textStyle(font) {
			const resolved = cellFont(font, normal.font);
			resolved.name = fontFamilyName(resolved, workbook.theme);
			const properties = fontProperties(resolved, true);
			let name = textStyles.get(properties);
			if (!name) {
				name = `T${textStyles.size + 1}`;
				textStyles.set(properties, name);
				xml.push(
					`<style:style style:name="${name}" style:family="text">${properties}</style:style>`,
				);
			}
			return name;
		},
		use(styleId) {
			const id = styleId ?? 0;
			let entry = used.get(id);
			if (!entry) used.set(id, (entry = build(id)));
			return entry;
		},
	};
}
