import type { AutoFilter, AutoFilterColumn, DifferentialStyle } from '../model';
import type {
	CustomFilterCondition,
	DateGroupItem,
	DynamicFilter,
	DynamicFilterType,
} from '../model-filter';
import { RT } from './ids';
import { ICON_SETS } from '../conditional-icons';
import { Cursor, XlsbError } from './records';

const groupings = ['year', 'month', 'day', 'hour', 'minute', 'second'] as const;
const operators = [
	'lessThan',
	'equal',
	'lessThanOrEqual',
	'greaterThan',
	'notEqual',
	'greaterThanOrEqual',
] as const;
const periods: readonly DynamicFilterType[] = [
	'tomorrow',
	'today',
	'yesterday',
	'nextWeek',
	'thisWeek',
	'lastWeek',
	'nextMonth',
	'thisMonth',
	'lastMonth',
	'nextQuarter',
	'thisQuarter',
	'lastQuarter',
	'nextYear',
	'thisYear',
	'lastYear',
	'yearToDate',
	'Q1',
	'Q2',
	'Q3',
	'Q4',
	'M1',
	'M2',
	'M3',
	'M4',
	'M5',
	'M6',
	'M7',
	'M8',
	'M9',
	'M10',
	'M11',
	'M12',
];

function readDateGroup(cursor: Cursor): DateGroupItem | undefined {
	const year = cursor.u16();
	const month = cursor.u16();
	const day = cursor.u32();
	const hour = cursor.u16();
	const minute = cursor.u16();
	const second = cursor.u16();
	cursor.skip(6);
	const level = cursor.u32();
	const grouping = groupings[level];
	if (
		!grouping ||
		year < 1000 ||
		year > 9999 ||
		(level >= 1 && (month < 1 || month > 12)) ||
		(level >= 2 && (day < 1 || day > 31)) ||
		(level >= 3 && hour > 23) ||
		(level >= 4 && minute > 59) ||
		(level >= 5 && second > 59)
	)
		return undefined;
	const item: DateGroupItem = { year, grouping };
	if (level >= 1) item.month = month;
	if (level >= 2) item.day = day;
	if (level >= 3) item.hour = hour;
	if (level >= 4) item.minute = minute;
	if (level >= 5) item.second = second;
	return item;
}

function readDynamic(cursor: Cursor): DynamicFilter | undefined {
	const code = cursor.u32();
	const type = code === 1 ? 'aboveAverage' : code === 2 ? 'belowAverage' : periods[code - 8];
	const applied = cursor.u8() & 1;
	const value = cursor.f64();
	const maxValue = cursor.f64();
	if (!type) return undefined;
	const result: DynamicFilter = { type };
	if (applied && code <= 23 && Number.isFinite(value)) result.value = value;
	if (applied && code >= 8 && code <= 23 && Number.isFinite(maxValue)) result.maxValue = maxValue;
	return result;
}

function readCustom(cursor: Cursor): CustomFilterCondition | undefined {
	const kind = cursor.u8();
	const operator = operators[cursor.u8() - 1];
	if (!operator) return undefined;
	if (kind === 4) {
		const value = cursor.f64();
		return Number.isFinite(value) ? { operator, value: String(value) } : undefined;
	}
	if (kind === 8) {
		const value = cursor.u8();
		cursor.skip(7);
		return value <= 1 ? { operator, value: value ? 'TRUE' : 'FALSE' } : undefined;
	}
	cursor.skip(8);
	if (kind === 6) return { operator, value: cursor.wide() };
	if (kind === 12 || kind === 14)
		return { operator: kind === 12 ? 'equal' : 'notEqual', value: ' ' };
	return undefined;
}

/** Only attach a column when its entire group closes. Bad or unknown records in
 * one column leave the other columns and the original hidden row state intact. */
export class FilterReader {
	private readonly seen = new Set<number>();
	private column: AutoFilterColumn | undefined;
	private state: 'start' | 'list' | 'custom' | 'complete' | 'skip' = 'start';

	constructor(
		private readonly filter: AutoFilter,
		private readonly dxfs?: readonly (DifferentialStyle | undefined)[],
	) {}

	get complete(): boolean {
		return !this.column && this.state === 'start';
	}

	read(type: number, cursor: Cursor): boolean {
		try {
			if (this.consume(type, cursor) && !cursor.remaining) return true;
		} catch (error) {
			if (!(error instanceof XlsbError)) throw error;
		}
		this.column = undefined;
		this.state = 'skip';
		return false;
	}

	private consume(type: number, cursor: Cursor): boolean {
		if (type === RT.endFilterColumn) {
			if (cursor.remaining) return false;
			const done = this.column && (this.state === 'start' || this.state === 'complete');
			if (done && this.column) (this.filter.columns ??= []).push(this.column);
			this.column = undefined;
			this.state = 'start';
			return !!done;
		}
		if (type === RT.beginFilterColumn && this.complete) {
			const offset = cursor.u32();
			const flags = cursor.u16();
			const { start, end } = this.filter.range;
			if (offset > end.col - start.col || this.seen.has(offset) || flags & 2) return false;
			this.seen.add(offset);
			this.column = { offset };
			if (flags & 1) this.column.hiddenButton = true;
			return true;
		}
		const column = this.column;
		if (!column) return false;
		if (this.state === 'list') {
			if (type === RT.filter) (column.values ??= []).push(cursor.wide());
			else if (type === RT.filterDateGroup) {
				const item = readDateGroup(cursor);
				if (!item) return false;
				(column.dateGroups ??= []).push(item);
			} else if (type === RT.endFilters) this.state = 'complete';
			else return false;
			return true;
		}
		if (this.state === 'custom' && column.custom) {
			const { conditions } = column.custom;
			if (type === RT.endCustomFilters && conditions.length) this.state = 'complete';
			else if (type === RT.customFilter && conditions.length < 2) {
				const condition = readCustom(cursor);
				if (!condition) return false;
				conditions.push(condition);
			} else return false;
			return true;
		}
		if (this.state !== 'start') return false;
		switch (type) {
			case RT.colorFilter: {
				const style = this.dxfs?.[cursor.u32()];
				const cellColor = cursor.u32();
				if (!style || cellColor > 1 || (cellColor ? !style.fill : !style.font?.color)) return false;
				column.color = { cellColor: !!cellColor, style };
				this.state = 'complete';
				return true;
			}
			case RT.iconFilter: {
				const set = cursor.i32();
				const iconId = cursor.i32();
				if (set === -1 && iconId === -1) return true;
				const iconSet = ICON_SETS[set];
				if (!iconSet || iconId < 0 || iconId >= Number(iconSet[0])) return false;
				column.icon = { iconSet, iconId };
				this.state = 'complete';
				return true;
			}
			case RT.beginFilters:
				if (cursor.u32()) column.blank = true;
				cursor.skip(4);
				this.state = 'list';
				return true;
			case RT.beginCustomFilters: {
				// BrtBeginCustomFilters.fAnd uses zero for AND and one for OR.
				const join = cursor.u32();
				if (join > 1) return false;
				column.custom = { conditions: [] };
				if (join === 0) column.custom.and = true;
				this.state = 'custom';
				return true;
			}
			case RT.top10Filter: {
				const flags = cursor.u8();
				const value = cursor.f64();
				const cutoff = cursor.f64();
				if (!Number.isFinite(value) || value <= 0) return false;
				column.top10 = { top: !!(flags & 1), percent: !!(flags & 2), value };
				if (flags & 4 && Number.isFinite(cutoff)) column.top10.filterValue = cutoff;
				this.state = 'complete';
				return true;
			}
			case RT.dynamicFilter: {
				const dynamic = readDynamic(cursor);
				if (!dynamic) return false;
				column.dynamic = dynamic;
				this.state = 'complete';
				return true;
			}
			default:
				return false;
		}
	}
}
