import { RELATIONSHIP_TYPES } from '../../opc/index';
import { parseXml } from '../../xml/index';
import { parseRange, rangesIntersect } from '../address';
import type { PivotTable, Workbook, Worksheet } from '../model';
import type { SourceIndex } from '../read/package';
import { att, numAttr, xFirst } from '../read/xml-util';
import { intersectsPivot } from './regions';
import { admitPivotOutput, readPivotCaptions } from './captions-read';
import { pivotKey, type SlicerRefs } from '../slicer/read';
import { preservedConnections } from '../slicer/read-ownership';
import { readPivotDefinition } from './read-definition';
import { readSlicerCacheId } from './item-filters-read';

/** Admits the supported layout only when its cached cell output agrees with its cache. */
export function readPivotTables(
	workbook: Workbook,
	source: SourceIndex,
	warn: (message: string) => void,
	slicers: SlicerRefs,
): ReadonlySet<string> {
	const carried = new Set<number>();
	const reserved = new Set<number>();
	const seen = new Set<string>();
	function preserve(sheet: Worksheet, pivot: PivotTable) {
		if (pivot.cacheId !== undefined) carried.add(pivot.cacheId);
		if (pivot.slicerCacheId !== undefined) reserved.add(pivot.slicerCacheId);
		if (pivot.partName)
			(sheet.carriedPivots ??= []).push({
				part: pivot.partName,
				location: pivot.location,
				pageRows: pivot.pageFilter ? 2 : 0,
			});
		sheet.preserved.set('source:unsupportedPivotNames', [
			...(sheet.preserved.get('source:unsupportedPivotNames') ?? []),
			pivot.name,
		]);
		warn(
			`PivotTable "${pivot.name}" on "${sheet.name}" is preserved because its output or shared filter cannot be edited independently.`,
		);
	}
	for (const sheet of workbook.sheets)
		if (sheet.partName) {
			const pivots: PivotTable[] = [];
			for (const rel of source.rels(sheet.partName).values()) {
				if (rel.type !== RELATIONSHIP_TYPES.pivotTable) continue;
				const part = source.target(sheet.partName, rel);
				if (!part) continue;
				try {
					const name = att(parseXml(source.text(part) ?? '<x/>').documentElement, 'name') ?? '';
					if (slicers.blocked.has(pivotKey(sheet.sheetId, name)))
						throw new Error('Unsupported slicer connection');
					// Several reports on one cache each read it; slicers may connect any of them.
					const pivot = readPivotDefinition(workbook, source, part);
					// A localized Excel wrote its words into the cells; reproduce them on refresh.
					admitPivotOutput(
						pivot,
						sheet,
						readPivotCaptions(parseXml(pivot.sourceXml!).documentElement, pivot),
					);
					pivots.push(pivot);
				} catch {
					const definition = source.targetOfType(part, RELATIONSHIP_TYPES.pivotCacheDefinition);
					if (definition && !seen.has(definition)) {
						seen.add(definition);
						try {
							const id = readSlicerCacheId(
								parseXml(source.text(definition) ?? '<x/>').documentElement,
							);
							if (id !== undefined) reserved.add(id);
						} catch {
							// Leave unreadable definitions in the original package.
						}
					}
					const xml = source.text(part);
					if (xml) {
						const root = parseXml(xml).documentElement;
						const cacheId = numAttr(root, 'cacheId');
						if (cacheId !== undefined) carried.add(cacheId);
						const name = att(root, 'name');
						const node = xFirst(root, 'location');
						const location = parseRange(att(node, 'ref') ?? '');
						if (location) {
							const count = numAttr(node, 'rowPageCount') ?? 0;
							const pageRows =
								Number.isInteger(count) && count > 0 && count < location.start.row ? count + 1 : 0;
							location.start.row -= pageRows;
							(sheet.carriedPivots ??= []).push({ part, location, pageRows });
						}
						if (name)
							sheet.preserved.set('source:unsupportedPivotNames', [
								...(sheet.preserved.get('source:unsupportedPivotNames') ?? []),
								name,
							]);
					}
					warn(
						`PivotTable parts on "${sheet.name}" are preserved; this layout or data source cannot be refreshed or configured.`,
					);
				}
			}
			// Reports drawn over each other cannot both be refreshed; both stay preserved.
			const overlapping = pivots.filter(
				(pivot) =>
					intersectsPivot(sheet, pivot.location) ||
					pivots.some(
						(other) => other !== pivot && rangesIntersect(other.location, pivot.location),
					),
			);
			for (const pivot of overlapping) {
				pivots.splice(pivots.indexOf(pivot), 1);
				preserve(sheet, pivot);
			}
			if (pivots.length) sheet.pivotTables = pivots;
		}
	const { reports, caches } = preservedConnections(
		workbook,
		workbook.slicers,
		carried,
		slicers.unreadable,
	);
	for (const sheet of workbook.sheets) {
		if (!sheet.pivotTables) continue;
		const editable = sheet.pivotTables.filter((pivot) => {
			if (!reports.has(pivotKey(sheet.sheetId, pivot.name))) return true;
			preserve(sheet, pivot);
			return false;
		});
		if (editable.length) {
			sheet.pivotTables = editable;
			sheet.preserved.set(
				'source:pivotTables',
				editable.map((pivot) => pivot.partName!),
			);
		} else delete sheet.pivotTables;
	}
	if (workbook.source && reserved.size) workbook.source.preservedSlicerCacheIds = [...reserved];
	return caches;
}
