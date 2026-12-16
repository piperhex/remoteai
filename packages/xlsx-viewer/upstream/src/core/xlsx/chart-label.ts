import type { CellValue } from './model';

/** Chart text keeps numeric categories and spells out blanks, logicals and cell errors. */
export function categoryValue(value: CellValue): string | number {
	if (value === null) return '';
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	if (typeof value === 'object') return value.error;
	if (typeof value === 'number' && !Number.isFinite(value)) return '';
	return value;
}
