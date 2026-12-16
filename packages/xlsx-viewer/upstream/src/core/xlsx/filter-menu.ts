// The model behind an AutoFilter drop-down: the value checklist, the colours on offer, the kind
// of the column and the criteria the menu's presets build. Pure, so the DOM only paints it.
import { getCell } from './cells';
import {
	cellFillColor,
	cellFontColor,
	compileAutoFilter,
	type FilterEvalOptions,
} from './filter-criteria';
import { displayText } from './display-text';
import { compareText } from './formula/text-compare';
import { createConditionalFormatEvaluator } from './layout/cf-evaluator';
import { serialToDate } from './numfmt/date';
import { isDateFormat } from './numfmt/format';
import type {
	AutoFilter,
	AutoFilterColumn,
	CustomFilterCondition,
	CustomFilters,
	FilterCriteria,
	FilterOperator,
	IconFilter,
	Workbook,
	Worksheet,
} from './model';
import { styleAt } from './styles';

export type FilterColumnKind = 'text' | 'number' | 'date';

export interface FilterMenuIcon {
	iconSet: IconFilter['iconSet'];
	iconId: number;
}

export interface FilterMenuValue {
	text: string;
	checked: boolean;
	/** Date or number value of the first row showing the text. */
	number?: number;
	/** Calendar date parts when the cell carries a date number format (for the Y/M/D tree). */
	date?: { year: number; month: number; day: number };
}

export interface FilterMenuModel {
	kind: FilterColumnKind;
	/** Distinct non-blank display texts of the rows the other columns leave visible. */
	values: FilterMenuValue[];
	/** Present when the candidate rows hold blank cells. */
	blanks?: { checked: boolean };
	/** `#RRGGBB` fills of the candidate rows (including conditional formats); `noFill` when some have none. */
	fills: string[];
	noFill: boolean;
	fonts: string[];
	/** Distinct conditional-format icons present in the candidate rows. */
	icons: FilterMenuIcon[];
	hasCriteria: boolean;
}

// The checklist scans the whole filter range, as Excel lists every row: the criteria it builds
// are an inclusion list (`<filters>` lists the shown values), so a value it did not list would be
// hidden without the user unticking it. The values sort as Excel orders text (`compareText`, the
// same order as Data > Sort), which caches what it works out per text so a large column stays fast.

/** Whether a column has any criteria (its drop-down shows the funnel). */
export const hasFilterCriteria = (column: AutoFilterColumn | undefined): boolean =>
	!!column &&
	!!(
		column.values ||
		column.blank ||
		column.dateGroups?.length ||
		column.custom ||
		column.top10 ||
		column.dynamic ||
		column.color ||
		column.icon
	);

/** Number, date or text, by the majority of the column's non-blank cells. */
export function filterColumnKind(
	workbook: Workbook,
	sheet: Worksheet,
	filter: AutoFilter,
	offset: number,
): FilterColumnKind {
	const col = filter.range.start.col + offset;
	let numbers = 0;
	let dates = 0;
	let texts = 0;
	const end = Math.min(filter.range.end.row, filter.range.start.row + 2000);
	for (let row = filter.range.start.row + 1; row <= end; row++) {
		const cell = getCell(sheet, row, col);
		if (typeof cell?.value === 'number') {
			numbers++;
			if (isDateFormat(styleAt(workbook, cell.styleId).numFmt)) dates++;
		} else if (cell?.value !== null && cell?.value !== undefined && cell.value !== '') texts++;
	}
	if (numbers === 0 || texts > numbers) return 'text';
	return dates * 2 > numbers ? 'date' : 'number';
}

export function filterMenuModel(
	workbook: Workbook,
	sheet: Worksheet,
	filter: AutoFilter,
	offset: number,
	options: FilterEvalOptions = {},
): FilterMenuModel {
	const column = filter.columns?.find((c) => c.offset === offset);
	const col = filter.range.start.col + offset;
	let formatAt = options.formatAt;
	if (!formatAt && sheet.conditionalFormats.length > 0) {
		const sheetIndex = workbook.sheets.indexOf(sheet);
		if (sheetIndex >= 0) {
			try {
				const cf = createConditionalFormatEvaluator(workbook, sheetIndex, () => null);
				formatAt = (r, c) => cf.at(r, c);
			} catch {
				// Formula-only CF without an evaluator falls back to direct cell styles.
			}
		}
	}
	const evalOpts: FilterEvalOptions = formatAt ? { ...options, formatAt } : options;
	const others = compileAutoFilter(
		workbook,
		sheet,
		{
			range: filter.range,
			columns: (filter.columns ?? []).filter((c) => c.offset !== offset),
		},
		evalOpts,
	);
	const own = compileAutoFilter(
		workbook,
		sheet,
		{
			range: filter.range,
			columns: column ? [column] : [],
		},
		evalOpts,
	);
	const seen = new Map<string, FilterMenuValue>();
	const fills = new Set<string>();
	const fonts = new Set<string>();
	const iconMap = new Map<string, FilterMenuIcon>();
	const directColorStyles = formatAt ? undefined : new Set<number>();
	let blanks: { checked: boolean } | undefined;
	let noFill = false;
	for (let row = filter.range.start.row + 1; row <= filter.range.end.row; row++) {
		if (!others(row)) continue;
		const cell = getCell(sheet, row, col);
		const cf = formatAt?.(row, col);
		const checked = own(row);
		const text = displayText(workbook, cell);
		if (text === '') blanks = { checked: (blanks?.checked ?? false) || checked };
		else {
			const known = seen.get(text);
			if (known) known.checked ||= checked;
			else {
				let date: { year: number; month: number; day: number } | undefined;
				if (
					typeof cell?.value === 'number' &&
					isDateFormat(styleAt(workbook, cell.styleId).numFmt)
				) {
					const d = serialToDate(Math.floor(cell.value), workbook.date1904);
					date = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
				}
				seen.set(text, {
					text,
					checked,
					...(typeof cell?.value === 'number' ? { number: cell.value } : {}),
					...(date ? { date } : {}),
				});
			}
		}
		if (directColorStyles) {
			const styleId = cell?.styleId ?? 0;
			if (directColorStyles.has(styleId)) continue;
			directColorStyles.add(styleId);
		}
		const fill = cellFillColor(workbook, cell, cf);
		if (fill) fills.add(fill);
		else noFill = true;
		fonts.add(cellFontColor(workbook, cell, cf));
		if (cf?.icon) {
			const key = `${cf.icon.set}:${cf.icon.index}`;
			if (!iconMap.has(key)) iconMap.set(key, { iconSet: cf.icon.set, iconId: cf.icon.index });
		}
	}
	const values = [...seen.values()].sort((a, b) =>
		a.number !== undefined && b.number !== undefined
			? a.number - b.number
			: a.number !== undefined
				? -1
				: b.number !== undefined
					? 1
					: compareText(a.text, b.text),
	);
	const icons = [...iconMap.values()].sort((a, b) =>
		a.iconSet === b.iconSet ? a.iconId - b.iconId : a.iconSet.localeCompare(b.iconSet),
	);
	return {
		kind: filterColumnKind(workbook, sheet, filter, offset),
		values,
		...(blanks ? { blanks } : {}),
		fills: [...fills].sort(),
		noFill,
		fonts: [...fonts].sort(),
		icons,
		hasCriteria: hasFilterCriteria(column),
	};
}

/** Criteria for filtering a column by a conditional-format icon. */
export function iconFilterCriteria(iconSet: IconFilter['iconSet'], iconId: number): FilterCriteria {
	return { icon: { iconSet, iconId } };
}

/** The criteria for a checklist choice; `undefined` (clear the filter) when everything is ticked. */
export function checklistCriteria(
	model: FilterMenuModel,
	checked: ReadonlySet<string>,
	blanksChecked: boolean,
): FilterCriteria | undefined {
	const all = model.values.every((v) => checked.has(v.text)) && (!model.blanks || blanksChecked);
	if (all) return undefined;
	return {
		values: model.values.filter((v) => checked.has(v.text)).map((v) => v.text),
		...(blanksChecked && model.blanks ? { blank: true as const } : {}),
	};
}

// --- Presets of the Text, Number and Date filter submenus ------------------------------------

/** The comparison operators of the Custom AutoFilter dialog. */
export type CustomOperator =
	| 'equals'
	| 'notEquals'
	| 'greaterThan'
	| 'greaterThanOrEqual'
	| 'lessThan'
	| 'lessThanOrEqual'
	| 'beginsWith'
	| 'notBeginsWith'
	| 'endsWith'
	| 'notEndsWith'
	| 'contains'
	| 'notContains';

const FILE_OPERATOR: Record<string, FilterOperator> = {
	equals: 'equal',
	notEquals: 'notEqual',
	greaterThan: 'greaterThan',
	greaterThanOrEqual: 'greaterThanOrEqual',
	lessThan: 'lessThan',
	lessThanOrEqual: 'lessThanOrEqual',
};

/** Escapes `* ? ~` so they match themselves inside a wildcard pattern. */
const escapeWildcards = (text: string): string => text.replace(/[~*?]/g, '~$&');

/** One dialog row as a stored condition (wildcards carry begins / ends / contains). */
export function encodeCondition(op: CustomOperator, value: string): CustomFilterCondition {
	const direct = FILE_OPERATOR[op];
	if (direct) return { operator: direct, value };
	const safe = escapeWildcards(value);
	const negated = op.startsWith('not');
	const kind = op.replace(/^not/, '').replace(/^./, (c) => c.toLowerCase());
	const pattern =
		kind === 'beginsWith' ? `${safe}*` : kind === 'endsWith' ? `*${safe}` : `*${safe}*`;
	return { operator: negated ? 'notEqual' : 'equal', value: pattern };
}

/** The dialog row a stored condition shows as; wildcard patterns that fit no preset stay `equals`. */
export function decodeCondition(condition: CustomFilterCondition): {
	op: CustomOperator;
	value: string;
} {
	const { operator, value } = condition;
	const direct = (Object.keys(FILE_OPERATOR) as CustomOperator[]).find(
		(key) => FILE_OPERATOR[key] === operator,
	);
	if ((operator === 'equal' || operator === 'notEqual') && /[*?]/.test(value.replace(/~./g, ''))) {
		const not = operator === 'notEqual';
		const unescape = (s: string) => s.replace(/~(.)/g, '$1');
		const inner = value.slice(1, -1);
		const plain = (s: string) => !/[*?]/.test(s.replace(/~./g, ''));
		if (value.length > 2 && value.startsWith('*') && value.endsWith('*') && plain(inner))
			return { op: not ? 'notContains' : 'contains', value: unescape(inner) };
		if (value.endsWith('*') && plain(value.slice(0, -1)))
			return { op: not ? 'notBeginsWith' : 'beginsWith', value: unescape(value.slice(0, -1)) };
		if (value.startsWith('*') && plain(value.slice(1)))
			return { op: not ? 'notEndsWith' : 'endsWith', value: unescape(value.slice(1)) };
	}
	return { op: direct ?? 'equals', value };
}

/** A custom filter from one or two dialog rows. */
export function customFilter(
	rows: ReadonlyArray<{ op: CustomOperator; value: string }>,
	and: boolean,
): FilterCriteria {
	const conditions = rows.slice(0, 2).map((r) => encodeCondition(r.op, r.value));
	const custom: CustomFilters = {
		...(and && conditions.length > 1 ? { and: true } : {}),
		conditions,
	};
	return { custom };
}

/** Between: greater than or equal to `low` AND less than or equal to `high`. */
export const betweenFilter = (low: string, high: string): FilterCriteria =>
	customFilter(
		[
			{ op: 'greaterThanOrEqual', value: low },
			{ op: 'lessThanOrEqual', value: high },
		],
		true,
	);

/** A fill or font colour filter for a `#RRGGBB` colour (`undefined`: no fill / automatic). */
export function colorFilterCriteria(color: string | undefined, cellColor: boolean): FilterCriteria {
	const rgb = color && `FF${color.replace('#', '').toUpperCase()}`;
	const style = cellColor
		? {
				fill: rgb
					? { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { rgb } }
					: { type: 'pattern' as const, pattern: 'none' as const },
			}
		: rgb
			? { font: { color: { rgb } } }
			: {};
	return { color: { cellColor, style } };
}

export const topFilterCriteria = (
	top: boolean,
	percent: boolean,
	value: number,
): FilterCriteria => ({
	top10: { top, percent, value },
});
