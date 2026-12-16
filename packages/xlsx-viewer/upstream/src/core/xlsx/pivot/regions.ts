import { rangesIntersect, type CellRange } from '../address';
import type { PivotTable, Worksheet } from '../model';

/** All report outputs, including reports with definitions kept in their source format. */
export function pivotRegions(sheet: Worksheet): readonly { location: CellRange }[] {
	if (!sheet.odsReports?.length && !sheet.carriedPivots?.length) return sheet.pivotTables ?? [];
	return [
		...(sheet.pivotTables ?? []),
		...(sheet.carriedPivots ?? []),
		...(sheet.odsReports?.filter((report) => !report.editable) ?? []),
	];
}

export function intersectsPivot(sheet: Worksheet, range: CellRange, except?: PivotTable): boolean {
	return pivotRegions(sheet).some((p) => p !== except && rangesIntersect(p.location, range));
}
