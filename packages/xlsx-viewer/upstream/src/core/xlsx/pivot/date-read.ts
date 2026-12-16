import { NS, children, elements, first, type XmlElement } from '../../xml/index';
import type { PivotDateFilter, PivotDateFormat } from '../model';
import type { SourceIndex } from '../read/package';
import { att } from '../read/xml-util';
import { DEFAULT_DATE_FORMAT, isoToSerial } from './dates';
import { pivotNumberFormat } from './number-format-read';

/** Cache fields that hold only dates (`containsDate`), shown with the date format 14. */
export function readDateFields(fields: XmlElement[], names: string[]): string[] {
	const dates: string[] = [];
	fields.forEach((field, index) => {
		const items = first(field, 'sharedItems', NS.x);
		if (att(items, 'containsDate') !== '1') {
			if (att(field, 'numFmtId') !== '0') throw new Error('Unsupported pivot field number format');
			return;
		}
		if (
			att(items, 'containsNonDate') !== '0' ||
			att(items, 'containsString') !== '0' ||
			att(items, 'containsBlank') === '1' ||
			!/^\d+$/.test(att(field, 'numFmtId') ?? '')
		)
			throw new Error('Unsupported pivot date field');
		dates.push(names[index] ?? '');
	});
	return dates;
}

/** The number formats of the date fields that do not use the short date format. */
export function readDateFormats(
	fields: XmlElement[],
	names: string[],
	dateFields: readonly string[],
	source: SourceIndex,
): PivotDateFormat[] {
	const formats: PivotDateFormat[] = [];
	fields.forEach((field, index) => {
		const name = names[index] ?? '';
		if (!dateFields.includes(name)) return;
		const code = pivotNumberFormat(source, att(field, 'numFmtId'));
		if (code && code !== DEFAULT_DATE_FORMAT) formats.push({ field: name, numberFormat: code });
	});
	return formats;
}

/**
 * One inclusive range per timeline field. Other filter combinations stay in the source part.
 */
export function readDateFilters(
	root: XmlElement,
	names: string[],
	dateFields: string[],
	date1904: boolean,
): PivotDateFilter[] {
	const list = first(root, 'filters', NS.x);
	if (!list) return [];
	const all = children(list, 'filter', NS.x);
	const entries = all.filter((filter) => filter.hasAttribute('name'));
	if (
		!all.length ||
		elements(list).length !== all.length ||
		entries.length > dateFields.length ||
		Number(att(list, 'count') ?? all.length) !== all.length
	)
		throw new Error('Unsupported timeline filters');
	const filters = entries.map((filter) => readRange(filter, names, dateFields, date1904));
	if (new Set(filters.map((range) => range.field)).size !== filters.length)
		throw new Error('Duplicate timeline field');
	return filters;
}

function readRange(
	filter: XmlElement,
	names: string[],
	dateFields: string[],
	date1904: boolean,
): PivotDateFilter {
	const field = names[Number(att(filter, 'fld'))];
	const columns = children(first(filter, 'autoFilter', NS.x) ?? filter, 'filterColumn', NS.x);
	const custom = first(columns[0], 'customFilters', NS.x);
	const bounds = custom ? children(custom, 'customFilter', NS.x) : [];
	if (
		att(filter, 'type') !== 'dateBetween' ||
		!/^\d+$/.test(att(filter, 'fld') ?? '') ||
		!field ||
		!dateFields.includes(field) ||
		columns.length !== 1 ||
		att(custom, 'and') !== '1' ||
		bounds.length !== 2 ||
		att(bounds[0], 'operator') !== 'greaterThanOrEqual' ||
		att(bounds[1], 'operator') !== 'lessThanOrEqual' ||
		elements(filter).some((node) => !['autoFilter', 'extLst'].includes(node.localName ?? ''))
	)
		throw new Error('Unsupported pivot filter');
	const [start, end] = bounds.map((node) => {
		const raw = att(node, 'val') ?? '';
		const value = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : isoToSerial(raw, date1904);
		if (value === undefined) throw new Error('Unsupported pivot filter date');
		return value;
	});
	if (
		start === undefined ||
		end === undefined ||
		start > end ||
		!Number.isInteger(start) ||
		(!Number.isInteger(end) && Math.round((end % 1) * 86_400) !== 86_399)
	)
		throw new Error('Unsupported pivot filter range');
	return { field, start: Math.floor(start), end: Math.floor(end) };
}
