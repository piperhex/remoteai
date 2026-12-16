// ODF nests row and column groups. Excel stores a level on each member instead.
export function outline(axis: 'row' | 'column') {
	const tag = `table:table-${axis}-group`;
	let depth = 0;
	return (level = 0): string => {
		const next = Math.min(7, Math.max(0, Math.trunc(level)));
		const delta = next - depth;
		depth = next;
		return delta > 0 ? `<${tag}>`.repeat(delta) : `</${tag}>`.repeat(-delta);
	};
}
