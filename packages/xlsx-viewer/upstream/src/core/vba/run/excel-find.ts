import { rangeContains, type CellAddress, type CellRange } from '../../xlsx/address';
import type { RangeSearch } from '../../xlsx/edit/range-search';
import { excelFlag } from './excel-groups';
import type { RangeReferences } from './excel-range';
import { excelInput } from './excel-values';
import { VbaHostError } from './host-objects';
import { officeIndex } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export const findConstants = {
	xlComments: -4144,
	xlCommentsThreaded: -4184,
	xlFormulas: -4123,
	xlValues: -4163,
	xlPart: 2,
	xlWhole: 1,
	xlByColumns: 2,
	xlByRows: 1,
	xlNext: 1,
	xlPrevious: 2,
};

function choice<T>(arg: VbaWireValue | undefined, values: Record<number, T>, fallback: T): T {
	if (!arg || arg.t === 'missing') return fallback;
	const value = values[officeIndex(arg)];
	if (value === undefined) throw new VbaHostError(1004);
	return value;
}

function searchText(what?: VbaWireValue): string {
	if (!what || what.t === 'missing') throw new VbaHostError(449);
	const value = excelInput(what);
	if (value === null) return '';
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	if (typeof value === 'object') return value.error;
	return String(value);
}

function options(args: readonly VbaWireValue[], last?: RangeSearch): RangeSearch {
	const [what, , lookIn, lookAt, order, , matchCase, matchByte, searchFormat] = args;
	if (excelFlag(matchByte) || excelFlag(searchFormat)) throw new VbaHostError(1004);
	const xl = findConstants;
	return {
		text: searchText(what),
		lookIn: choice<RangeSearch['lookIn']>(
			lookIn,
			{
				[xl.xlFormulas]: 'formulas',
				[xl.xlValues]: 'values',
				[xl.xlComments]: 'comments',
				[xl.xlCommentsThreaded]: 'threaded',
			},
			last?.lookIn ?? 'formulas',
		),
		wholeCell: choice(lookAt, { [xl.xlPart]: false, [xl.xlWhole]: true }, last?.wholeCell ?? false),
		order: choice<RangeSearch['order']>(
			order,
			{
				[xl.xlByRows]: 'rows',
				[xl.xlByColumns]: 'columns',
			},
			last?.order ?? 'rows',
		),
		matchCase: excelFlag(matchCase),
	};
}

/** Search preferences live on the application, never on a Range proxy.
 * Do not retain result handles or cell values between calls. */
export function excelFind(
	refs: RangeReferences,
	wrap: (sheet: VbaWorksheetPort, area: CellRange) => VbaWireObject,
) {
	let last: RangeSearch | undefined;
	const nothing: VbaWireObject = { t: 'object', id: null };
	return (
		sheet: VbaWorksheetPort,
		area: CellRange,
		method: 'Find' | 'FindNext' | 'FindPrevious',
		args: readonly VbaWireValue[],
	) => {
		if (!sheet.find) throw new VbaHostError(438);
		const arg = args[method === 'Find' ? 1 : 0];
		let after: CellAddress = area.start;
		if (arg && arg.t !== 'missing') {
			if (arg.t !== 'object') throw new VbaHostError(13);
			const { start, end } = refs.resolve(sheet, arg, undefined);
			if (start.row !== end.row || start.col !== end.col || !rangeContains(area, start))
				throw new VbaHostError(1004);
			after = start;
		}
		let previous = method === 'FindPrevious';
		if (method === 'Find') {
			previous = choice(
				args[5],
				{ [findConstants.xlNext]: false, [findConstants.xlPrevious]: true },
				false,
			);
			last = options(args, last);
		}
		if (!last) return nothing;
		const found = sheet.find(area, last, after, previous);
		if (!found) return nothing;
		if (!rangeContains(area, found)) throw new VbaHostError(1004);
		return wrap(sheet, { start: found, end: found });
	};
}
