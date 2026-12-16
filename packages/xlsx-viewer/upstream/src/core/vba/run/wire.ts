/**
 * VBA values as they cross between the page and the macro Worker: plain, structured-cloneable
 * objects tagged by type, with host objects named by id (the page keeps the objects; the Worker
 * holds proxies). Every value received is checked against a budget before it is used, so a
 * message can carry neither unbounded nesting nor unbounded data.
 */

/** A number-valued VBA type: Byte, Integer, Long, Single, Double or Date (an OLE date serial). */
export type VbaWireNumberType = 'byte' | 'integer' | 'long' | 'single' | 'double' | 'date';

/** A host object: its id in the page's table and its class (`Range`); `id` null is `Nothing`. */
export interface VbaWireObject {
	readonly t: 'object';
	readonly id: string | null;
	readonly class?: string;
}

export interface VbaWireArray {
	readonly t: 'array';
	/** Each dimension's inclusive lower and upper bound (`Dim a(1 To 3, 0 To 1)`). */
	readonly bounds: readonly (readonly [number, number])[];
	/** The elements in storage order: the first index varies fastest. */
	readonly items: readonly VbaWireValue[];
}

export type VbaWireValue =
	| { readonly t: 'empty' }
	| { readonly t: 'null' }
	/** An omitted optional argument (`IsMissing`). */
	| { readonly t: 'missing' }
	| { readonly t: 'boolean'; readonly v: boolean }
	| { readonly t: VbaWireNumberType; readonly v: number }
	/** Currency counts ten-thousandths; LongLong is a 64-bit integer. */
	| { readonly t: 'currency' | 'longlong'; readonly v: bigint }
	/** A Decimal is `v / 10^s`. */
	| { readonly t: 'decimal'; readonly v: bigint; readonly s: number }
	/** Complete UTF-16 units and, for an odd-length VBA byte string, its last byte. */
	| { readonly t: 'string'; readonly v: string; readonly tailByte?: number }
	/** An Error value (`CVErr(2042)`). */
	| { readonly t: 'error'; readonly v: number }
	| VbaWireObject
	| VbaWireArray;

/** What one message may carry. */
export interface VbaWireBudget {
	/** Deepest nesting of arrays in arrays. */
	readonly maxDepth: number;
	/** Most values in all, array elements included. */
	readonly maxItems: number;
	/** Most string characters in all. */
	readonly maxChars: number;
}

export const DEFAULT_WIRE_BUDGET: VbaWireBudget = Object.freeze({
	maxDepth: 8,
	maxItems: 1_000_000,
	maxChars: 16 * 1024 * 1024,
});

/** A message (or a value in it) that breaks the protocol. */
export class VbaProtocolError extends Error {
	override readonly name = 'VbaProtocolError';
}

const RANGES: Record<VbaWireNumberType, readonly [number, number, boolean]> = {
	byte: [0, 255, true],
	integer: [-32768, 32767, true],
	long: [-2147483648, 2147483647, true],
	single: [-3.4028234663852886e38, 3.4028234663852886e38, false],
	double: [-Number.MAX_VALUE, Number.MAX_VALUE, false],
	// The OLE date range VBA accepts: 1 January 100 to 31 December 9999.
	date: [-657434, 2958465.99999999, false],
};
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const DECIMAL_MAX = 2n ** 96n - 1n;
/** An id the page made: short, printable, no control characters. */
const OBJECT_ID = /^[\w.:-]{1,64}$/;
/** A class or member name: a VBA identifier (or empty for a default member). */
export const VBA_NAME = /^\p{L}[\p{L}\p{Nd}_]{0,254}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Counts what values use against a budget; one per message. */
export class WireMeter {
	#items = 0;
	#chars = 0;
	constructor(readonly budget: VbaWireBudget = DEFAULT_WIRE_BUDGET) {}
	item(): void {
		if (++this.#items > this.budget.maxItems)
			throw new VbaProtocolError(`A message carries more than ${this.budget.maxItems} values.`);
	}
	chars(count: number): void {
		this.#chars += count;
		if (this.#chars > this.budget.maxChars)
			throw new VbaProtocolError(`A message carries more than ${this.budget.maxChars} characters.`);
	}
	/** Checks a string field and counts it. */
	text(value: unknown, what: string, max = this.budget.maxChars): string {
		if (typeof value !== 'string' || value.length > max)
			throw new VbaProtocolError(`${what} must be text of at most ${max} characters.`);
		this.chars(value.length);
		return value;
	}
}

/** Checks an object reference. */
export function checkWireObject(value: unknown, meter: WireMeter): VbaWireObject {
	if (!isRecord(value) || value.t !== 'object')
		throw new VbaProtocolError('Expected an object reference.');
	if (value.id === null) return { t: 'object', id: null };
	if (typeof value.id !== 'string' || !OBJECT_ID.test(value.id))
		throw new VbaProtocolError('An object id must be 1 to 64 letters, digits or ._:- characters.');
	meter.chars(value.id.length);
	if (value.class === undefined) return { t: 'object', id: value.id };
	if (typeof value.class !== 'string' || !VBA_NAME.test(value.class))
		throw new VbaProtocolError('An object class must be a VBA name.');
	return { t: 'object', id: value.id, class: value.class };
}

/** Checks one wire value (and every value inside it) against the meter's budget. */
export function checkWireValue(value: unknown, meter: WireMeter, depth = 0): VbaWireValue {
	meter.item();
	if (!isRecord(value) || typeof value.t !== 'string')
		throw new VbaProtocolError('Expected a VBA value.');
	const v = value.v;
	switch (value.t) {
		case 'empty':
		case 'null':
		case 'missing':
			return { t: value.t };
		case 'boolean':
			if (typeof v !== 'boolean') break;
			return { t: 'boolean', v };
		case 'byte':
		case 'integer':
		case 'long':
		case 'single':
		case 'double':
		case 'date': {
			const [min, max, whole] = RANGES[value.t];
			if (typeof v !== 'number' || !(v >= min && v <= max) || (whole && !Number.isInteger(v)))
				break;
			return { t: value.t, v };
		}
		case 'currency':
		case 'longlong':
			if (typeof v !== 'bigint' || v < INT64_MIN || v > INT64_MAX) break;
			return { t: value.t, v };
		case 'decimal': {
			const s = value.s;
			if (typeof v !== 'bigint' || v > DECIMAL_MAX || -v > DECIMAL_MAX) break;
			if (typeof s !== 'number' || !Number.isInteger(s) || s < 0 || s > 28) break;
			return { t: 'decimal', v, s };
		}
		case 'string': {
			const text = meter.text(v, 'A string value');
			const byte = value.tailByte;
			if (byte === undefined) return { t: 'string', v: text };
			if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) break;
			meter.chars(1);
			return { t: 'string', v: text, tailByte: byte };
		}
		case 'error':
			if (typeof v !== 'number' || !Number.isInteger(v) || Math.abs(v) > 0xffffffff) break;
			return { t: 'error', v };
		case 'object':
			return checkWireObject(value, meter);
		case 'array':
			return checkWireArray(value, meter, depth);
	}
	throw new VbaProtocolError(`A ${String(value.t)} value is malformed or out of range.`);
}

function checkWireArray(
	value: Record<string, unknown>,
	meter: WireMeter,
	depth: number,
): VbaWireArray {
	if (depth >= meter.budget.maxDepth)
		throw new VbaProtocolError(`Arrays nest at most ${meter.budget.maxDepth} deep in a message.`);
	const { bounds, items } = value;
	if (!Array.isArray(bounds) || bounds.length > 60 || !Array.isArray(items))
		throw new VbaProtocolError('An array needs its bounds (at most 60 dimensions) and items.');
	let count = bounds.length ? 1 : 0;
	const checked: (readonly [number, number])[] = [];
	for (const bound of bounds) {
		if (!Array.isArray(bound) || bound.length !== 2)
			throw new VbaProtocolError('An array bound is a pair.');
		const [lo, hi] = bound as unknown[];
		if (
			!Number.isSafeInteger(lo) ||
			!Number.isSafeInteger(hi) ||
			(hi as number) < (lo as number) - 1
		)
			throw new VbaProtocolError('Array bounds must be whole numbers with upper >= lower - 1.');
		count *= (hi as number) - (lo as number) + 1;
		if (count > meter.budget.maxItems)
			throw new VbaProtocolError('An array is larger than a message may carry.');
		checked.push([lo as number, hi as number]);
	}
	if (items.length !== count)
		throw new VbaProtocolError('An array holds a different number of items than its bounds.');
	return {
		t: 'array',
		bounds: checked,
		items: items.map((item: unknown) => checkWireValue(item, meter, depth + 1)),
	};
}

/** Checks a list of values (arguments) of at most `max` entries. */
export function checkWireValues(value: unknown, meter: WireMeter, max = 64): VbaWireValue[] {
	if (!Array.isArray(value) || value.length > max)
		throw new VbaProtocolError(`Expected at most ${max} values.`);
	return value.map((item: unknown) => checkWireValue(item, meter));
}
