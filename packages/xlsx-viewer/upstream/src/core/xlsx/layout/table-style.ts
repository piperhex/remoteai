import type {
	Border,
	BorderEdge,
	Color,
	DifferentialStyle,
	Table,
	TableStyleElement,
	Workbook,
	Worksheet,
} from '../model';
import { mergeDxf } from './cf-helpers';
import { BUILTIN_TABLE_STYLE_GROUPS } from './table-style-presets';

function outline(edge: BorderEdge): Border {
	return { top: edge, right: edge, bottom: edge, left: edge };
}

function stripe(color: Color): TableStyleElement {
	return {
		region: 'firstRowStripe',
		size: 1,
		style: { fill: { type: 'pattern', pattern: 'solid', fgColor: color } },
	};
}

function solidHeader(color: Color): TableStyleElement {
	return {
		region: 'headerRow',
		size: 1,
		style: {
			fill: { type: 'pattern', pattern: 'solid', fgColor: color },
			font: { bold: true, color: { rgb: 'FFFFFF' } },
		},
	};
}

function lightOutline(color: Color): readonly TableStyleElement[] {
	const edge: BorderEdge = { style: 'thin', color };
	return [
		{
			region: 'wholeTable',
			size: 1,
			style: { border: outline(edge) },
			insideHorizontal: edge,
		},
		solidHeader(color),
		{
			region: 'totalRow',
			size: 1,
			style: { border: { top: { style: 'double', color } }, font: { bold: true } },
		},
	];
}

const BLACK: BorderEdge = { style: 'thin', color: { rgb: '000000' } };
const ACCENT: Color = { theme: 4 };
const ACCENT_EDGE: BorderEdge = { style: 'thin', color: { ...ACCENT, tint: 0.4 } };

// Presets verified by the Calc corpus. Other built-in style names have no projection yet.
const CALC_TABLE_STYLES = new Map<string, readonly TableStyleElement[]>([
	[
		'tablestylelight1',
		[
			stripe({ rgb: 'D9D9D9' }),
			{ region: 'wholeTable', size: 1, style: { border: { top: BLACK, bottom: BLACK } } },
			{ region: 'headerRow', size: 1, style: { border: { bottom: BLACK }, font: { bold: true } } },
			{ region: 'totalRow', size: 1, style: { border: { top: BLACK }, font: { bold: true } } },
		],
	],
	['tablestylelight8', lightOutline({ rgb: '000000' })],
	['tablestylelight9', lightOutline(ACCENT)],
	[
		'tablestylemedium2',
		[
			stripe({ ...ACCENT, tint: 0.8 }),
			{
				region: 'wholeTable',
				size: 1,
				style: { border: outline(ACCENT_EDGE) },
				insideHorizontal: ACCENT_EDGE,
			},
			solidHeader(ACCENT),
			{
				region: 'totalRow',
				size: 1,
				style: { border: { top: { style: 'double', color: ACCENT } }, font: { bold: true } },
			},
		],
	],
]);

function stripedRegion(
	offset: number,
	first: TableStyleElement | undefined,
	second: TableStyleElement | undefined,
) {
	const size = first?.size ?? 1;
	return offset % (size + (second?.size ?? 1)) < size ? first : second;
}

function wholeTableBorder(
	element: TableStyleElement,
	table: Table,
	row: number,
	col: number,
): Border {
	const { start, end } = table.range;
	const { top, bottom, left, right, ...border } = element.style.border ?? {};
	const t = row === start.row ? top : element.insideHorizontal;
	const b = row === end.row ? bottom : element.insideHorizontal;
	const l = col === start.col ? left : element.insideVertical;
	const r = col === end.col ? right : element.insideVertical;
	return {
		...border,
		...(t ? { top: t } : {}),
		...(b ? { bottom: b } : {}),
		...(l ? { left: l } : {}),
		...(r ? { right: r } : {}),
	};
}

const shiftAccents = (elements: readonly TableStyleElement[], by: number): TableStyleElement[] =>
	JSON.parse(
		JSON.stringify(elements).replace(
			/"theme":(\d+)/g,
			(_m, theme: string) => `"theme":${Number(theme) >= 4 ? Number(theme) + by : theme}`,
		),
	) as TableStyleElement[];

const builtinCache = new Map<string, readonly TableStyleElement[] | null>();

/**
 * The elements of a built-in table style (`TableStyleMedium2`, case-insensitive) as ECMA-376
 * defines them, or undefined for another name.
 */
export function builtinTableStyle(name: string): readonly TableStyleElement[] | undefined {
	const key = name.trim().toLowerCase();
	const cached = builtinCache.get(key);
	if (cached !== undefined) return cached ?? undefined;
	const match = /^tablestyle(light|medium|dark)(\d+)$/.exec(key);
	const index = match ? Number(match[2]) : Number.NaN;
	const group = BUILTIN_TABLE_STYLE_GROUPS.find(
		(g) => g.family.toLowerCase() === match?.[1] && index >= g.first && index <= g.last,
	);
	const elements = group
		? index === group.first
			? group.plain
			: shiftAccents(group.accent, (index - group.first - 1) * group.step)
		: null;
	builtinCache.set(key, elements);
	return elements ?? undefined;
}

/** Project saved table formatting onto cells as LibreOffice Calc prints it (PDF export profile). */
export function calcTableStyles(workbook: Workbook, sheet: Worksheet) {
	return projectTableStyles(workbook, sheet, (name) => CALC_TABLE_STYLES.get(name));
}

/**
 * Project each table's style (the workbook's own, else the built-in one it names) onto its cells
 * as Excel draws it, without editing the sheet's own styles. The cell view puts direct formatting
 * over it.
 */
export function tableStyles(workbook: Workbook, sheet: Worksheet) {
	return projectTableStyles(workbook, sheet, builtinTableStyle);
}

function projectTableStyles(
	workbook: Workbook,
	sheet: Worksheet,
	preset: (name: string) => readonly TableStyleElement[] | undefined,
) {
	const styled = sheet.tables.flatMap((table) => {
		const name = table.styleName?.toLowerCase();
		const elements = name && (workbook.customTableStyles?.get(name) ?? preset(name));
		return elements
			? [{ table, parts: new Map(elements.map((entry) => [entry.region, entry])) }]
			: [];
	});
	return (row: number, col: number): DifferentialStyle | undefined => {
		const match = styled.find(
			({
				table: {
					range: { start, end },
				},
			}) => row >= start.row && row <= end.row && col >= start.col && col <= end.col,
		);
		if (!match) return undefined;
		const { table, parts } = match;
		const { start, end } = table.range;
		const whole = parts.get('wholeTable');
		let style: DifferentialStyle | undefined = whole && {
			...whole.style,
			border: wholeTableBorder(whole, table, row, col),
		};
		const apply = (element: TableStyleElement | undefined) => {
			if (element) style = style ? mergeDxf(element.style, style) : element.style;
		};
		const header = table.headerRow && row === start.row;
		const total = table.totalsRow && row === end.row;
		if (!header && !total) {
			if (table.showColumnStripes)
				apply(
					stripedRegion(
						col - start.col,
						parts.get('firstColumnStripe'),
						parts.get('secondColumnStripe'),
					),
				);
			if (table.showRowStripes)
				apply(
					stripedRegion(
						row - start.row - Number(table.headerRow),
						parts.get('firstRowStripe'),
						parts.get('secondRowStripe'),
					),
				);
		}
		if (table.showFirstColumn && col === start.col) apply(parts.get('firstColumn'));
		if (table.showLastColumn && col === end.col) apply(parts.get('lastColumn'));
		if (header) {
			apply(parts.get('headerRow'));
			if (col === start.col) apply(parts.get('firstHeaderCell'));
			if (col === end.col) apply(parts.get('lastHeaderCell'));
		} else if (total) {
			apply(parts.get('totalRow'));
			if (col === start.col) apply(parts.get('firstTotalCell'));
			if (col === end.col) apply(parts.get('lastTotalCell'));
		}
		return style;
	};
}
