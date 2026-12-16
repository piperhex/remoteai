/** A guide (`a:gd`) of a preset shape: its name, its formula and the formula's arguments. */
export function gd(
	name: string,
	formula: string,
): { name: string; formula: string; args: string[] } {
	const parts = formula.trim().split(/\s+/);
	return { name, formula, args: parts.slice(1) };
}

/** The text rectangle that is the whole shape. */
export const FULL_RECT = { l: 'l', t: 't', r: 'r', b: 'b' } as const;
