// [MS-XLSB] 2.4.248, 2.4.831 and 2.5.104. An advanced filter has a type and field
// in BrtBeginSXFILTER and a single AutoFilter column carrying the actual criteria.
import type {
	AutoFilter,
	AutoFilterColumn,
	PivotCondition,
	PivotDateComparisonKind,
	PivotDateFilter,
	PivotTable,
} from '../model';
import {
	PIVOT_CAPTION_CONDITIONS,
	PIVOT_TOP_CONDITIONS,
	PIVOT_VALUE_CONDITIONS,
} from '../pivot/condition';
import { PIVOT_DATE_PERIODS } from '../pivot/date-condition';
import { setPivotDateFilters } from '../pivot/date-filters';
import { isoToSerial } from '../pivot/dates';
import { FilterReader } from './filters';
import { RT } from './ids';
import { requirePivot } from './pivot-cache';
import { Cursor, type XlsbRecord } from './records';
import { toRange } from './sheet-props';

const comparisons: Partial<Record<number, PivotDateComparisonKind>> = {
	26: 'dateEqual',
	27: 'dateOlderThan',
	28: 'dateNewerThan',
	29: 'dateBetween',
	62: 'dateNotEqual',
	63: 'dateOlderThanOrEqual',
	64: 'dateNewerThanOrEqual',
	65: 'dateNotBetween',
};

function header(cursor: Cursor) {
	const index = cursor.u32();
	requirePivot(cursor.i32() === -1);
	const code = cursor.u32();
	cursor.skip(4);
	const id = cursor.u32();
	const measure = cursor.i32();
	requirePivot(cursor.i32() === -1);
	const flags = cursor.u16();
	const name = flags & 1 ? cursor.wide() : undefined;
	if (flags & 2) cursor.wide();
	const text = flags & 4 ? cursor.wide() : undefined;
	const second = flags & 8 ? cursor.wide() : undefined;
	requirePivot(!cursor.remaining);
	return { index, code, id, measure, name, text, second };
}

/** Comparison operators must agree with the declared kind before it can be regenerated. */
function bounds(column: AutoFilterColumn, kind: string, date1904: boolean) {
	const custom = column.custom;
	const [first, last] = custom?.conditions ?? [];
	requirePivot(first);
	if (kind.endsWith('Between')) {
		const outside = kind.endsWith('NotBetween');
		requirePivot(
			last &&
				!!custom?.and !== outside &&
				first.operator === (outside ? 'lessThan' : 'greaterThanOrEqual') &&
				last.operator === (outside ? 'greaterThan' : 'lessThanOrEqual'),
		);
	} else {
		const suffix = kind
			.replace(/^(date|value)/, '')
			.replace('Older', 'Less')
			.replace('Newer', 'Greater');
		requirePivot(!last && first.operator === suffix.charAt(0).toLowerCase() + suffix.slice(1));
	}
	const numeric = (raw: string) => {
		const value = Number(raw);
		if (raw.trim() && Number.isFinite(value)) return value;
		const serial = kind.startsWith('date') ? isoToSerial(raw, date1904) : undefined;
		requirePivot(serial !== undefined);
		return serial;
	};
	return { value: numeric(first.value), ...(last ? { value2: numeric(last.value) } : {}) };
}

function condition(
	meta: ReturnType<typeof header>,
	column: AutoFilterColumn,
	wholeDay: boolean,
	date1904: boolean,
): PivotCondition {
	const { code, text, second, measure } = meta;
	const top = PIVOT_TOP_CONDITIONS[code - 1];
	if (top) {
		const rank = column.top10;
		requirePivot(rank && rank.percent === (top === 'percent'));
		return { kind: top, measure, value: rank.value, ...(!rank.top ? { bottom: true } : {}) };
	}
	const caption = PIVOT_CAPTION_CONDITIONS[code - 4];
	if (caption) {
		requirePivot(text !== undefined && (column.custom || column.values?.length === 1));
		requirePivot(caption.endsWith('Between') === (second !== undefined));
		return { kind: caption, value: text, ...(second === undefined ? {} : { value2: second }) };
	}
	const value = PIVOT_VALUE_CONDITIONS[code - 18];
	if (value) return { kind: value, measure, ...bounds(column, value, date1904) };
	const date = comparisons[code];
	if (date)
		return { kind: date, ...bounds(column, date, date1904), ...(wholeDay ? { wholeDay } : {}) };
	const period = PIVOT_DATE_PERIODS[code - 30];
	const dynamic = column.dynamic;
	requirePivot(period && dynamic?.type === period);
	return {
		kind: period,
		...(dynamic.value === undefined ? {} : { value: dynamic.value }),
		...(dynamic.maxValue === undefined ? {} : { value2: dynamic.maxValue }),
	};
}

export function readViewFilters(
	pivot: PivotTable,
	records: readonly XlsbRecord[],
	part: string,
	advanced: boolean[],
): void {
	const dates: PivotDateFilter[] = [];
	const seen = new Set<number>();
	const ids = new Set<number>();
	let count: number | undefined;
	let closed = false;
	let meta: ReturnType<typeof header> | undefined;
	let filter: AutoFilter | undefined;
	let reader: FilterReader | undefined;
	let wholeDay: boolean | undefined;
	for (const { type, data } of records) {
		if (type === RT.beginSxFilters) {
			requirePivot(count === undefined);
			count = new Cursor(data, part).u32();
			requirePivot(count <= pivot.fields.length);
		} else if (type === RT.endSxFilters) {
			requirePivot(!meta && !closed && count === seen.size);
			closed = true;
		} else if (type === RT.beginSxFilter) {
			requirePivot(!closed && !meta && count !== undefined && seen.size < count);
			meta = header(new Cursor(data, part));
			requirePivot(!seen.has(meta.index) && !ids.has(meta.id) && pivot.fields[meta.index]);
			seen.add(meta.index);
			ids.add(meta.id);
			filter = undefined;
			wholeDay = undefined;
		} else if (type === RT.endSxFilter) {
			const column = filter?.columns?.[0];
			requirePivot(meta && !reader && column && filter?.columns?.length === 1 && !column.offset);
			const field = pivot.fields[meta.index]!;
			const entry = condition(meta, column, !!wholeDay, !!pivot.date1904);
			if (meta.name !== undefined) {
				requirePivot(
					entry.kind === 'dateBetween' &&
						entry.value2 !== undefined &&
						wholeDay !== false &&
						pivot.dateFields?.includes(field) &&
						pivot.pageFilter?.field !== field,
				);
				dates.push({ field, start: entry.value, end: entry.value2 });
			} else if (field === pivot.rowField) pivot.condition = entry;
			else (pivot.moreConditions ??= []).push({ ...entry, field });
			meta = undefined;
		} else if (meta) {
			const cursor = new Cursor(data, part);
			if (type === RT.beginAFilter) {
				requirePivot(!filter);
				filter = { range: toRange(cursor.rfx()) };
				reader = new FilterReader(filter);
			} else if (type === RT.endAFilter) {
				requirePivot(reader?.complete);
				reader = undefined;
			} else if (type === RT.sxFilter15) {
				requirePivot(wholeDay === undefined);
				wholeDay = !!(cursor.u8() & 1);
			} else if (type !== RT.frtBegin && type !== RT.frtEnd) {
				requirePivot(reader?.read(type, cursor));
			}
		}
	}
	requirePivot(!meta && (count === undefined || closed));
	requirePivot(advanced.every((flag, index) => !flag || seen.has(index)));
	setPivotDateFilters(pivot, dates);
}
