import { quoteSheetName } from '../address';
import { effectiveStyleId } from '../layout/cell-view';
import type { Workbook } from '../model';
import { pivotSourceRange } from '../pivot/source';
import { att, xFirst } from '../read/xml-util';
import { styleAt } from '../styles';
import type { XmlElement } from '../../xml/index';

export function pivotSourceReference(cache: XmlElement | undefined): string | undefined {
	const worksheet = xFirst(xFirst(cache, 'cacheSource'), 'worksheetSource');
	const ref = att(worksheet, 'ref');
	const sheet = att(worksheet, 'sheet');
	return att(worksheet, 'name') ?? (ref && sheet ? `${quoteSheetName(sheet)}!${ref}` : undefined);
}

/** Formats Calc can inherit from the source column when the pivot omits a field format. */
export function pivotSourceFormats(
	workbook: Workbook,
	sheetIndex: number,
	cache: XmlElement | undefined,
): (field: number) => string | undefined {
	const reference = pivotSourceReference(cache);
	if (!reference) return () => undefined;
	try {
		const { sheet, range } = pivotSourceRange(workbook, sheetIndex, reference);
		const source = workbook.sheets[sheet];
		if (!source || range.start.row >= range.end.row) return () => undefined;
		return (field) => {
			const col = range.start.col + field;
			if (!Number.isInteger(field) || field < 0 || col > range.end.col) return undefined;
			const format = styleAt(workbook, effectiveStyleId(source, range.start.row + 1, col)).numFmt;
			return format.toLowerCase() === 'general' ? undefined : format;
		};
	} catch {
		return () => undefined;
	}
}
