// What one evaluation pass reads once and reuses: range blocks, exact-match searches and the
// results of aggregates over ranges. Every entry describes cells whose formulas are already
// computed, so it stays true until a stored value changes under it (see `PassCache.clear`).
import type { DefinedName, Table, Workbook } from '../model';
import { ruleKey, type TextRule } from './text-compare';
import type { Matrix, Scalar, Value } from './values';

type ExactKey = number | string | boolean | null;

/**
 * The value `exactMatcher` treats as equal to `value` under `rule`, for hashing: text by the rule's
 * key, numbers exactly (an exact lookup tells 0.1+0.2 from 0.3, as Excel's does). Errors and NaN
 * equal nothing, so they have no key.
 */
function exactKey(value: Scalar, rule: TextRule): ExactKey | undefined {
	if (typeof value === 'number') return Number.isNaN(value) ? undefined : value;
	if (typeof value === 'string') return ruleKey(value, rule);
	return typeof value === 'boolean' || value === null ? value : undefined;
}

/**
 * A linear exact search that remembers where it has been. It reads cells in the order a scan
 * would and stops at the same first match, so a cell a scan would never reach (a formula that
 * depends on the caller, say) is not read; the next search resumes where this one stopped.
 */
export class ExactSearch {
	private readonly first = new Map<ExactKey, number>();
	private visited = 0;
	/** Set while `find` reads cells: a formula it computes may search the same cells again. */
	busy = false;

	constructor(
		private readonly length: number,
		private readonly reverse: boolean,
		private readonly rule: TextRule,
	) {}

	find(lookup: Scalar, read: (index: number) => Scalar): number {
		const target = exactKey(lookup, this.rule);
		const known = target === undefined ? undefined : this.first.get(target);
		if (known !== undefined) return known;
		this.busy = true;
		try {
			return this.extend(target, read);
		} finally {
			this.busy = false;
		}
	}

	private extend(target: ExactKey | undefined, read: (index: number) => Scalar): number {
		while (this.visited < this.length) {
			const at = this.reverse ? this.length - 1 - this.visited : this.visited;
			// Counted after the read: one that unwinds to compute a formula first is repeated.
			const key = exactKey(read(at), this.rule);
			this.visited++;
			if (key === undefined) continue;
			if (!this.first.has(key)) this.first.set(key, at);
			if (key === target) return at;
		}
		return -1;
	}
}

/** What the cache needs to know about the engine that owns it. */
interface PassState {
	/** Whether an evaluation pass is running whose reads can be kept. */
	active(): boolean;
	/** How many reads so far hit a formula still being evaluated. */
	cycleReads(): number;
}

export class PassCache {
	readonly blocks = new Map<string, Matrix>();
	/** By vector; `null` until its second search, so a lone lookup stays a plain scan. */
	readonly searches = new Map<string, ExactSearch | null>();
	readonly results = new Map<string, Value>();
	/** Lazily populated pass-scoped name/table/sheet lookup indexes. */
	private definedNamesIndex:
		| Map<string, { global?: DefinedName; local?: Map<number, DefinedName> }>
		| undefined;
	private tablesIndex: Map<string, { table: Table; sheet: number }> | undefined;
	private sheetsIndex: Map<string, number> | undefined;
	/** Changes on every `clear`, so a read that spans one is not stored afterwards. */
	private generation = 0;

	constructor(private readonly state: PassState) {}

	/** Forgets everything: the pass is over or a value already read has changed. */
	clear(): void {
		this.generation++;
		this.blocks.clear();
		this.searches.clear();
		this.results.clear();
		this.definedNamesIndex = undefined;
		this.tablesIndex = undefined;
		this.sheetsIndex = undefined;
	}

	/** O(1) pass-scoped lookup of a defined name (sheet-local wins over global). */
	lookupDefinedName(
		workbook: Workbook,
		name: string,
		sheet: number,
		explicitSheet: boolean,
	): DefinedName | undefined {
		if (!this.definedNamesIndex) {
			const idx = new Map<string, { global?: DefinedName; local?: Map<number, DefinedName> }>();
			for (const defined of workbook.definedNames) {
				const upper = defined.name.toUpperCase();
				let bucket = idx.get(upper);
				if (!bucket) idx.set(upper, (bucket = {}));
				if (defined.localSheet !== undefined) {
					if (!bucket.local) bucket.local = new Map();
					if (!bucket.local.has(defined.localSheet)) bucket.local.set(defined.localSheet, defined);
				} else {
					bucket.global = defined;
				}
			}
			this.definedNamesIndex = idx;
		}
		const bucket = this.definedNamesIndex.get(name.toUpperCase());
		if (!bucket) return undefined;
		const local = bucket.local?.get(sheet);
		if (local) return local;
		return explicitSheet && !bucket.global ? undefined : bucket.global;
	}

	/** O(1) pass-scoped lookup of a table by name/displayName (case-insensitive). */
	lookupTable(workbook: Workbook, name: string): { table: Table; sheet: number } | undefined {
		if (!this.tablesIndex) {
			const idx = new Map<string, { table: Table; sheet: number }>();
			for (let s = 0; s < workbook.sheets.length; s++) {
				const ws = workbook.sheets[s];
				if (!ws) continue;
				for (const table of ws.tables) {
					const dn = table.displayName.toLowerCase();
					if (!idx.has(dn)) idx.set(dn, { table, sheet: s });
					const n = table.name.toLowerCase();
					if (!idx.has(n)) idx.set(n, { table, sheet: s });
				}
			}
			this.tablesIndex = idx;
		}
		return this.tablesIndex.get(name.toLowerCase());
	}

	/** O(1) pass-scoped lookup of a sheet index by name (case-insensitive). */
	lookupSheetIndex(workbook: Workbook, name: string): number {
		if (!this.sheetsIndex) {
			const idx = new Map<string, number>();
			for (let i = 0; i < workbook.sheets.length; i++) {
				const ws = workbook.sheets[i];
				if (!ws) continue;
				const lower = ws.name.toLowerCase();
				if (!idx.has(lower)) idx.set(lower, i);
			}
			this.sheetsIndex = idx;
		}
		return this.sheetsIndex.get(name.toLowerCase()) ?? -1;
	}

	/** How many entries are kept (to bound a long-lived read scope). */
	size(): number {
		return this.blocks.size + this.searches.size + this.results.size;
	}

	/** `read()`, kept in `entries` unless it saw a formula in progress or a `clear`. */
	remember<T>(entries: Map<string, T>, key: string, read: () => T): T {
		if (!this.state.active()) return read();
		const known = entries.get(key);
		if (known !== undefined) return known;
		const { generation } = this;
		const cycleReads = this.state.cycleReads();
		const value = read();
		if (this.generation === generation && this.state.cycleReads() === cycleReads)
			entries.set(key, value);
		return value;
	}

	/** An exact search through the index of `vector`; undefined when the caller should scan. */
	findExact(
		vector: string,
		length: number,
		read: (index: number) => Scalar,
		lookup: Scalar,
		reverse: boolean,
		rule: TextRule,
	): number | undefined {
		if (!this.state.active()) return undefined;
		const key = `${reverse ? 'r' : 'f'}${rule}${vector}`;
		let search = this.searches.get(key);
		if (search === undefined) {
			this.searches.set(key, null);
			return undefined;
		}
		if (!search) this.searches.set(key, (search = new ExactSearch(length, reverse, rule)));
		// A lookup computed while this index reads its cells scans on its own, as it would alone.
		else if (search.busy) return undefined;
		const cycleReads = this.state.cycleReads();
		try {
			return search.find(lookup, read);
		} finally {
			if (this.state.cycleReads() !== cycleReads) this.searches.delete(key);
		}
	}
}
