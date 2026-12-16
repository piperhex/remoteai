import type { Table } from '../model';

/**
 * Reserve the unique IDs of the model columns first: a table slicer references that ID, even
 * if its column has no matching node in the original XML. Reuse remaining source IDs only
 * for legacy source nodes matched without a model ID.
 */
export function tableColumnIds(
	table: Table,
	count: number,
	sourceIds?: readonly (number | undefined)[],
): number[] {
	const used = new Set<number>();
	const reserve = (id: number | undefined) => {
		if (id === undefined || !Number.isInteger(id) || id < 0 || used.has(id)) return undefined;
		used.add(id);
		return id;
	};
	const own = Array.from({ length: count }, (_value, index) =>
		reserve(table.columns[index]?.sourceId),
	);
	const kept = own.map((id, index) => id ?? reserve(sourceIds?.[index]));
	let next = 1;
	return kept.map((id) => {
		if (id !== undefined) return id;
		while (used.has(next)) next++;
		used.add(next);
		return next;
	});
}
