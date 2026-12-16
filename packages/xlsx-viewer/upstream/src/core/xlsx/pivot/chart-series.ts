import { columnLabel } from '../address';
import type { ChartDataCache, ChartDataSource } from '../../chart/model-series';
import type { ChartSeries, PivotTable } from '../model';
import type { PivotGrid } from './aggregate';
import { pivotColumnFields, pivotRowFields, pivotValuesIndex } from './axes';
import { pivotItemLabeler } from './item-labels';
import { pivotMeasures } from './measures';

const MAX_SERIES = 128;
const MAX_POINTS = 50_000;
const MAX_LABEL = 256;

export interface PivotChartSeries extends ChartSeries {
	levels?: ChartDataCache[];
}

/** Excel caches the leaf labels first and emits a parent only at the start of
 * each contiguous run. A repeated parent under a different ancestor starts a run. */
function categoryLevels(rows: { path: string[] }[]): ChartDataCache[] {
	const levels = rows[0]!.path.map((): ChartDataCache => ({ type: 'string', points: [] }));
	for (const [index, { path }] of rows.entries()) {
		const prior = rows[index - 1]?.path;
		let changed = false;
		for (const [level, value] of path.entries()) {
			changed ||= prior?.[level] !== value;
			if (changed || level === path.length - 1) levels[level]!.points.push({ index, value });
		}
	}
	return levels.reverse();
}

/** The flat chart preview and a detached chart's literal cache show the full
 * path. Never expand a sparse source beyond the chart's bounded point view. */
export function pivotCategoryLabels(source: ChartDataSource, count: number): string[] {
	const levels = source.levels ?? [];
	if (!levels.length || count > MAX_POINTS || levels.length > 64) return [];
	const values = levels.map((level) => {
		const points = new Map<number, string>();
		let next = 0;
		for (const point of level.points) {
			const index = point.index ?? next;
			if (index < count) points.set(index, point.value);
			next = Math.max(next, index + 1);
		}
		return points;
	});
	const path: string[] = [];
	return Array.from({ length: count }, (_, index) => {
		for (let i = values.length - 1; i >= 0; i--) {
			const point = values[i]!.get(index);
			if (point !== undefined || i === 0) path[values.length - 1 - i] = point ?? '';
		}
		return chartLabel(path);
	});
}

function chartLabel(values: Iterable<unknown>): string {
	let text = '';
	for (const value of values) {
		if (text) text += ' / ';
		text += String(value ?? '').slice(0, MAX_LABEL - text.length);
		if (text.length >= MAX_LABEL - 3) break;
	}
	return text;
}

/** A series corresponds to a Values field and one leaf combination of the column fields. */
export function pivotChartColumns(
	pivot: PivotTable,
	grid: PivotGrid,
	label = pivotItemLabeler(pivot),
	maxSeries = MAX_SERIES,
) {
	const measures = pivotMeasures(pivot);
	const onRows = pivot.valuesAxis === 'rows';
	const columns = pivotColumnFields(pivot);
	const result = [];
	for (const [i, entry] of (grid.columnEntries ?? []).entries()) {
		if (entry.kind !== (columns.length ? 'leaf' : 'grand')) continue;
		const path = entry.values.map((value, level) => label(columns[level] ?? '', value));
		for (const [measure, value] of measures.entries()) {
			const offset = (grid.rowLabelColumns ?? 1) + (onRows ? i : i * measures.length + measure);
			const name = path.length
				? chartLabel([...path, ...(pivot.additionalValues?.length ? [value.caption] : [])])
				: value.caption.slice(0, MAX_LABEL);
			result.push({ entry, offset, measure, name });
			if (result.length === maxSeries) return result;
		}
	}
	return result;
}

export function pivotChartSeries(
	pivot: PivotTable,
	grid: PivotGrid,
	sheet: string,
	combo = false,
): PivotChartSeries[] {
	const label = pivotItemLabeler(pivot);
	const rowFields = pivot.display?.collapsed ? [pivot.rowField] : pivotRowFields(pivot);
	const valuesAt = pivotValuesIndex(pivot);
	// Never mistake truncation for a change to the number of series.
	const series = pivotChartColumns(pivot, grid, label, combo ? MAX_SERIES + 1 : MAX_SERIES);
	if (series.length > MAX_SERIES) return [];
	const limit = Math.floor(MAX_POINTS / Math.max(1, series.length));
	const rows = new Map<number, { row: number; path: string[] }[]>();
	for (const [i, entry] of (grid.rowEntries ?? []).entries()) {
		if (entry.type || entry.indices.length !== rowFields.length + Number(valuesAt >= 0)) continue;
		const measure = entry.measure ?? 0;
		let list = rows.get(measure);
		if (!list) rows.set(measure, (list = []));
		if (list.length >= limit) {
			if (combo) return [];
			continue;
		}
		const path = rowFields.map((field, level) => {
			const index = entry.indices[level + Number(valuesAt >= 0 && level >= valuesAt)];
			return String(label(field, grid.axisItems?.[level]?.[index ?? -1] ?? null) ?? '').slice(
				0,
				MAX_LABEL,
			);
		});
		list.push({ row: grid.firstDataRow + i, path });
	}
	const start = pivot.location.start;
	const cell = (row: number, col: number) =>
		`$${columnLabel(start.col + col)}$${start.row + row + 1}`;
	const prefix = `'${sheet.replaceAll("'", "''")}'!`;
	return series.map(({ offset, measure, name }) => {
		const data = rows.get(valuesAt < 0 ? 0 : measure) ?? [];
		const multi = combo && rowFields.length > 1 && data.length > 0;
		const first = multi ? grid.firstDataRow : data[0]?.row;
		const last = multi ? grid.values.length - 1 : data.at(-1)?.row;
		const ref = (col: number, endCol = col) =>
			first === undefined || last === undefined
				? undefined
				: `${prefix}${cell(first, col)}:${cell(last, endCol)}`;
		const categoriesRef = ref(0, multi ? (grid.rowLabelColumns ?? 1) - 1 : 0);
		const valuesRef = ref(offset);
		return {
			name,
			// Excel names a series from the column header rows below the report filter.
			...(combo
				? {
						nameRef: `${prefix}${cell(pivot.pageFilter ? 2 : 0, offset)}:${cell(grid.firstDataRow - 1, offset)}`,
					}
				: {}),
			categories: data.map(({ path }) => chartLabel(path)),
			...(multi ? { levels: categoryLevels(data) } : {}),
			values: data.map(({ row }) => {
				const value = grid.values[row]?.[offset];
				return typeof value === 'number' && Number.isFinite(value) ? value : null;
			}),
			...(categoriesRef ? { categoriesRef } : {}),
			...(valuesRef ? { valuesRef } : {}),
		};
	});
}
