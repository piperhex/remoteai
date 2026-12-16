/**
 * `Number.isFinite` as a type guard: true only for a finite number, so a caller holding
 * `number | undefined` (an indexed read under `noUncheckedIndexedAccess`) narrows to `number`.
 */
export function isFiniteNumber(value: unknown): value is number {
	return Number.isFinite(value);
}

/**
 * `value` as the text of a finite number for a markup attribute, `fallback` when it is not one.
 * The value is converted, never passed through, so a string that reached a numeric field (a JSON
 * import, a collaborator's edit) cannot add markup to the attribute it is written into.
 */
export function finiteNumberText(value: unknown, fallback = 0): string {
	const number =
		typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
	return String(Number.isFinite(number) ? number : fallback);
}
