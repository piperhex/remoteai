import type { PivotDateFilter, PivotTable } from '../model';

type DateFilters = Pick<PivotTable, 'dateFilter' | 'moreDateFilters'>;

/** Keep the first range in the original public slot when adding or removing timelines. */
export function pivotDateFilters(pivot: DateFilters): PivotDateFilter[] {
	return [...(pivot.dateFilter ? [pivot.dateFilter] : []), ...(pivot.moreDateFilters ?? [])];
}

export function setPivotDateFilters(pivot: DateFilters, filters: readonly PivotDateFilter[]): void {
	if (filters[0]) pivot.dateFilter = filters[0];
	else delete pivot.dateFilter;
	if (filters.length > 1) pivot.moreDateFilters = filters.slice(1);
	else delete pivot.moreDateFilters;
}
