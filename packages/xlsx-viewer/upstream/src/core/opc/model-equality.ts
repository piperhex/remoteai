/**
 * Allocation-free structural equality for Office models and layout boxes.
 * Short-circuits in O(1) on reference equality (`a === b`) and ignores
 * `undefined` object properties, matching `JSON.stringify(a) === JSON.stringify(b)`
 * without allocating multi-megabyte JSON strings.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
		return false;
	}
	if (Array.isArray(a)) {
		if (!Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!deepEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (Array.isArray(b)) return false;
	if (a instanceof Date || b instanceof Date) {
		if (!(a instanceof Date) || !(b instanceof Date)) return false;
		return a.getTime() === b.getTime();
	}
	if (a instanceof Uint8Array || b instanceof Uint8Array) {
		if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length)
			return false;
		for (let i = 0; i < a.length; i++) {
			if (a[i] !== b[i]) return false;
		}
		return true;
	}
	if (a instanceof Map || b instanceof Map) {
		if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
		for (const [k, v] of a) {
			if (!b.has(k) || !deepEqual(v, b.get(k))) return false;
		}
		return true;
	}
	if (a instanceof Set || b instanceof Set) {
		if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
		for (const v of a) {
			if (!b.has(v)) return false;
		}
		return true;
	}
	const recA = a as Record<string, unknown>;
	const recB = b as Record<string, unknown>;
	let countA = 0;
	for (const key in recA) {
		if (!Object.prototype.hasOwnProperty.call(recA, key)) continue;
		const valA = recA[key];
		if (valA === undefined) continue;
		countA++;
		if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
		const valB = recB[key];
		if (valB === undefined || !deepEqual(valA, valB)) return false;
	}
	let countB = 0;
	for (const key in recB) {
		if (!Object.prototype.hasOwnProperty.call(recB, key)) continue;
		if (recB[key] !== undefined) countB++;
	}
	return countA === countB;
}
