import { attribute, children, yes } from './sheet';

export const shapeCategoryRow = 'msvShapeCategories';

/** Read an explicitly local, non-formula category list; never interpret a cached formula as text. */
export function literalShapeCategories(shape: Element): readonly string[] | undefined {
	if (children(shape, 'ForeignData').length) return undefined;
	const sections = children(shape, 'Section').filter(
		(section) => attribute(section, 'N') === 'User',
	);
	const section = sections[0];
	if (sections.length !== 1 || yes(attribute(section, 'Del'))) return undefined;
	const rows = children(section, 'Row').filter(
		(row) => attribute(row, 'N')?.toLowerCase() === shapeCategoryRow.toLowerCase(),
	);
	const row = rows[0];
	if (rows.length !== 1 || yes(attribute(row, 'Del'))) return undefined;
	const values = children(row, 'Cell').filter((cell) => attribute(cell, 'N') === 'Value');
	const value = values[0];
	const list = attribute(value, 'V');
	if (
		values.length !== 1 ||
		attribute(value, 'F') !== undefined ||
		attribute(value, 'E') !== undefined ||
		attribute(value, 'U') !== 'STR' ||
		!list ||
		list.length > 1024 ||
		/[^\x20-\x7e]/u.test(list)
	)
		return undefined;
	const categories = list
		.split(';')
		.map((category) => category.trim())
		.filter(Boolean);
	return categories.length ? categories : undefined;
}
