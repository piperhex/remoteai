import { rangesIntersect, rangeSize, type CellAddress, type CellRange } from '../../xlsx/address';
import { joinAdjacent, subtractRange } from '../../xlsx/edit/range-math';
import { ExcelArea, type RangeReferences } from './excel-range';
import { MAX_RANGE_ITEMS } from './excel-values';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export const MAX_AREAS = 256;

/** Remove overlap before any edit. Never expand a nonrectangular selection
 * into its bounding box, which would include cells the user did not select. */
export function unionAreas(areas: readonly CellRange[]): CellRange[] {
	if (areas.length > MAX_AREAS) throw new VbaHostError(1004);
	let result: CellRange[] = [];
	let budget = 100_000;
	for (const requested of areas) {
		const { area } = new ExcelArea(requested);
		let add = [area];
		for (const existing of result) {
			budget -= add.length;
			if (budget < 0) throw new VbaHostError(1004);
			add = add.flatMap((part) => subtractRange(part, existing));
			if (!add.length) break;
		}
		for (let part of add) {
			for (;;) {
				const next = joinAdjacent(result, part);
				if (next.length > result.length) {
					result = next;
					break;
				}
				part = next.pop()!;
				result = next;
			}
			if (result.length > MAX_AREAS) throw new VbaHostError(1004);
		}
	}
	return result;
}

export function sheetAreas(
	refs: RangeReferences,
	sheet: VbaWorksheetPort,
	first: VbaWireValue | undefined,
	second: VbaWireValue | undefined,
	origin?: CellAddress,
): CellRange[] {
	if (first?.t !== 'string' || !first.v.includes(',') || (second && second.t !== 'missing'))
		return [refs.resolve(sheet, first, second, origin)];
	if (first.v.length > 255) throw new VbaHostError(1004);
	return unionAreas(
		first.v
			.split(',')
			.map((v) => refs.resolve(sheet, { t: 'string', v: v.trim() }, undefined, origin)),
	);
}

export function intersectArea(a: CellRange, b: CellRange): CellRange | undefined {
	if (!rangesIntersect(a, b)) return undefined;
	return {
		start: { row: Math.max(a.start.row, b.start.row), col: Math.max(a.start.col, b.start.col) },
		end: { row: Math.min(a.end.row, b.end.row), col: Math.min(a.end.col, b.end.col) },
	};
}

export function combineRanges(
	refs: RangeReferences,
	args: readonly VbaWireValue[],
	intersect: boolean,
	wrap: (sheet: VbaWorksheetPort, areas: readonly CellRange[]) => VbaWireObject,
): VbaWireObject {
	if (args.length < 2 || args[1]?.t === 'missing') throw new VbaHostError(449);
	const { sheet, areas } = refs.reference(args[0]);
	let result = [...areas];
	let probes = 100_000;
	for (const arg of args.slice(1)) {
		if (arg.t === 'missing') continue;
		const other = refs.reference(arg);
		if ((other.sheet.identity ?? other.sheet) !== (sheet.identity ?? sheet))
			throw new VbaHostError(1004);
		if (!intersect) {
			result.push(...other.areas);
			if (result.length > MAX_AREAS) throw new VbaHostError(1004);
			continue;
		}
		const next: CellRange[] = [];
		for (const a of result)
			for (const b of other.areas) {
				if (--probes < 0) throw new VbaHostError(1004);
				const overlap = intersectArea(a, b);
				if (overlap) next.push(overlap);
				if (next.length > MAX_AREAS) throw new VbaHostError(1004);
			}
		result = next;
	}
	return result.length ? wrap(sheet, unionAreas(result)) : { t: 'object', id: null };
}

export function areaCollection(
	objects: VbaHostObjects,
	application: VbaWireObject,
	parent: VbaWireObject,
	areas: readonly CellRange[],
	wrap: (area: CellRange) => VbaWireObject,
	index?: VbaWireValue,
): VbaWireObject {
	const item = (position?: VbaWireValue) => {
		const area = areas[officeIndex(position) - 1];
		if (!area) throw new VbaHostError(1004);
		return areas.length === 1 ? parent : wrap(area);
	};
	if (index && index.t !== 'missing') return item(index);
	return objects.add('Areas', {
		get: officeGetters({
			Parent: () => parent,
			Application: () => application,
			Item: ([position]) => item(position),
			Count: () => officeLong(areas.length),
		}),
		enumerate: () => (areas.length === 1 ? [parent] : areas.map(wrap)),
	});
}

export function boundedAreas(areas: readonly CellRange[]): void {
	if (areas.reduce((n, area) => n + rangeSize(area), 0) > MAX_RANGE_ITEMS)
		throw new VbaHostError(1004);
}

export function editAreas(
	sheet: VbaWorksheetPort,
	areas: readonly CellRange[],
	edit: (area: CellRange) => void,
): void {
	boundedAreas(areas);
	if (areas.length === 1) return edit(areas[0]!);
	if (!sheet.batch) throw new VbaHostError(438);
	sheet.batch(() => areas.forEach(edit));
}
