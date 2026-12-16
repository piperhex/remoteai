import { buildXml } from './xml';

/** An insertion or deletion aligns only if every retained item has exactly one position.
 * Earliest and latest subsequence matches coincide iff the alignment is unique. */
function positions(short: readonly string[], long: readonly string[]): number[] | undefined {
	const found: number[] = [];
	let cursor = 0;
	for (const value of short) {
		while (cursor < long.length && long[cursor] !== value) cursor++;
		if (cursor === long.length) return;
		found.push(cursor++);
	}
	cursor = long.length - 1;
	for (let i = short.length - 1; i >= 0; i--) {
		while (cursor >= 0 && long[cursor] !== short[i]) cursor--;
		if (cursor !== found[i]) return;
		cursor--;
	}
	return found;
}

/** Assign stable positions to a repeated unkeyed sequence, such as Word runs. Never infer
 * identity across an edit mixed with a structural change in the same branch. */
export function alignSequence(
	rows: readonly Element[][],
	keys: Map<Element, string>,
	allowResize: boolean,
): 'reordered' | 'structural' | undefined {
	const values = rows.map((row) => row.map((child) => buildXml(child)));
	const before = values[0]!;
	const known = new Set(before);
	for (const [branch, row] of rows.entries()) {
		const current = values[branch]!;
		if (current.length === before.length) {
			if (current.some((value, i) => value !== before[i] && known.has(value))) return 'reordered';
			row.forEach((child, i) => keys.set(child, String(i)));
		} else if (!allowResize) return 'structural';
		else if (current.length < before.length) {
			const indices = positions(current, before);
			if (!indices) return 'structural';
			row.forEach((child, i) => keys.set(child, String(indices[i])));
		} else {
			const indices = positions(before, current);
			if (!indices) return 'structural';
			const equalInsertions =
				current.length === values[1]!.length && current.every((v, i) => v === values[1]![i]);
			const owner = equalInsertions ? 1 : branch;
			row.forEach((child, i) => keys.set(child, `new-${owner}-${i}`));
			indices.forEach((index, i) => keys.set(row[index]!, String(i)));
		}
	}
	return undefined;
}
