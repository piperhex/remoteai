import { PROPERTY_PART_NAMES } from '../../opc/properties/types';
import { isOversizedPropertyPart } from '../../opc/properties/limits';

const PENDING = new Uint8Array(0);

/** Whether a source entry is read only on demand: an extended-properties part over the bound. */
export const defersEntry = (name: string, declaredBytes: number): boolean =>
	name.toLowerCase() === PROPERTY_PART_NAMES.app.toLowerCase() &&
	isOversizedPropertyPart(declaredBytes);

/**
 * The source parts of a workbook, where a part the loader never reads (an `app.xml` over the
 * shared property-part bound, see `defersEntry`) is inflated only on its first `get`. Its name is
 * listed from the start, in package order, and `size` counts it, so callers see an ordinary map;
 * the save copies such a part as its raw compressed entry without ever inflating it.
 */
export class DeferredPartMap extends Map<string, Uint8Array> {
	private readonly pending = new Map<string, { bytes: number; inflate: () => Uint8Array }>();

	/** A save can share immutable source bytes while adding its own parts.
	 * A model copy owns independent bytes, including pending entries. */
	copy(shareBytes = false): DeferredPartMap {
		const result = new DeferredPartMap();
		for (const [name, bytes] of super.entries()) {
			const entry = this.pending.get(name);
			if (entry)
				result.defer(
					name,
					entry.bytes,
					shareBytes ? entry.inflate : () => new Uint8Array(entry.inflate()),
				);
			else result.set(name, shareBytes ? bytes : new Uint8Array(bytes));
		}
		return result;
	}

	/** Lists `name`, inflated on first read; `bytes` is its declared uncompressed size. */
	defer(name: string, bytes: number, inflate: () => Uint8Array): void {
		super.set(name, PENDING);
		this.pending.set(name, { bytes, inflate });
	}

	/** The declared size of a part not inflated yet, or undefined once it has been read. */
	deferredSize(name: string): number | undefined {
		return this.pending.get(name)?.bytes;
	}

	override get(name: string): Uint8Array | undefined {
		const deferred = this.pending.get(name);
		if (deferred) {
			super.set(name, deferred.inflate());
			this.pending.delete(name);
		}
		return super.get(name);
	}

	override set(name: string, bytes: Uint8Array): this {
		// Map's constructor calls `set` before the field initialisers run.
		this.pending?.delete(name);
		return super.set(name, bytes);
	}

	override delete(name: string): boolean {
		this.pending.delete(name);
		return super.delete(name);
	}

	override clear(): void {
		this.pending.clear();
		super.clear();
	}

	private settle(): void {
		for (const name of [...this.pending.keys()]) this.get(name);
	}

	override values(): MapIterator<Uint8Array> {
		this.settle();
		return super.values();
	}

	override entries(): MapIterator<[string, Uint8Array]> {
		this.settle();
		return super.entries();
	}

	override [Symbol.iterator](): MapIterator<[string, Uint8Array]> {
		return this.entries();
	}

	override forEach(
		callback: (value: Uint8Array, key: string, map: Map<string, Uint8Array>) => void,
		thisArg?: unknown,
	): void {
		this.settle();
		super.forEach(callback, thisArg);
	}
}
