import type { PivotDateGroup, PivotTable } from '../model';
import { pivotColumnFields, pivotRowFields } from '../pivot/axes';
import { evaluateDatePeriods, pivotToday } from '../pivot/date-condition';
import { pivotDateColumns, pivotSourceDateFormats, roundDateRecords } from '../pivot/dates';
import type { EditContext } from './context';

/**
 * The fields an update from the cache newly types as dates: a field grouped by date, or moved
 * onto an axis, whose cached values are all numbers its source column shows as dates. Their
 * dates are rounded to the second as the cache keeps them. Mutates `pivot.records`.
 */
export function newCacheDateFields(
	ctx: EditContext,
	s: number,
	pivot: PivotTable,
	dates: readonly string[],
	groups: readonly PivotDateGroup[],
): string[] {
	const grouped = groups.map(({ field }) => field);
	const pages = pivot.pageFilter ? [pivot.pageFilter.field] : [];
	const candidates = [
		...grouped,
		...pages,
		...pivotRowFields(pivot),
		...pivotColumnFields(pivot),
	].filter((field, at, all) => {
		const index = pivot.fields.indexOf(field);
		return (
			all.indexOf(field) === at &&
			index >= 0 &&
			!dates.includes(field) &&
			pivot.records.every((record) => typeof record[index] === 'number')
		);
	});
	if (!candidates.length) return [];
	let groupable: string[];
	try {
		const skip = new Set(pivot.fields.filter((field) => !candidates.includes(field)));
		groupable = pivotDateColumns(ctx.workbook, s, pivot.source, pivot.fields, skip, pivot.records);
	} catch (error) {
		// Grouping needs the source's formats; a field only moved keeps its type without them.
		if (candidates.some((field) => grouped.includes(field))) throw error;
		return [];
	}
	const typed = candidates.filter((field) => groupable.includes(field));
	roundDateRecords(pivot, typed, ctx.workbook.date1904);
	return typed;
}

/**
 * Keeps `dateFormats` in line with `dateFields`: a refresh from the source takes each date
 * column's format again; an update from the cache keeps the formats it has and reads the source
 * only for fields that just became date fields. Mutates `pivot`.
 */
export function setDateFormats(
	ctx: EditContext,
	s: number,
	pivot: PivotTable,
	data: 'source' | 'cache',
): void {
	const dates = pivot.dateFields ?? [];
	const kept =
		data === 'cache' ? (pivot.dateFormats ?? []).filter(({ field }) => dates.includes(field)) : [];
	const missing =
		data === 'cache'
			? dates.filter((field) => !(pivot.dateFormats ?? []).some((entry) => entry.field === field))
			: dates;
	let read: NonNullable<PivotTable['dateFormats']> = [];
	if (missing.length)
		try {
			read = pivotSourceDateFormats(ctx.workbook, s, pivot.source, pivot.fields, missing);
		} catch {
			// A source that cannot be read leaves the short date format.
		}
	const formats = [...kept, ...read];
	if (formats.length) pivot.dateFormats = formats;
	else delete pivot.dateFormats;
}

/**
 * Evaluates every date filter on a period relative to today again, for the editor's clock (the
 * calculation clock, so tests and hosts can fix the day). Mutates `pivot`.
 */
export function evaluatePivotDatePeriods(ctx: EditContext, pivot: PivotTable): void {
	if (!pivot.condition && !pivot.moreConditions?.length) return;
	const date1904 = ctx.workbook.date1904;
	const today = pivotToday(ctx.now?.() ?? new Date(), date1904);
	if (pivot.condition)
		pivot.condition = evaluateDatePeriods([pivot.condition], today, date1904)[0]!;
	if (pivot.moreConditions)
		pivot.moreConditions = evaluateDatePeriods(pivot.moreConditions, today, date1904);
}
