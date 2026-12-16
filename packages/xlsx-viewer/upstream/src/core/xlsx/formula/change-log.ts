// The areas whose stored values a recalculation changed, by value generation, for caches that
// outlive one evaluation (conditional-format statistics) and keep what no change reached.
import type { CellRange } from '../address';

/** An area of one sheet (by index). */
export interface ChangedArea {
	sheet: number;
	range: CellRange;
}

/** Past this many areas the log starts over and reports that anything may have changed. */
const MAX_AREAS = 20_000;

export class ChangeLog {
	#areas: (ChangedArea & { at: number })[] = [];
	/** Every change after this generation is listed. */
	#from = 0;

	/** Anything may have changed at `generation` (a full recalculation, a structural edit). */
	reset(generation: number): void {
		this.#areas = [];
		this.#from = generation;
	}

	/** Whether a change at `generation` is worth noting (not when everything changed). */
	wants(generation: number): boolean {
		return generation > this.#from;
	}

	/** Values in `range` may have changed at `generation`. */
	note(generation: number, sheet: number, range: CellRange): void {
		// Everything already counts as changed at this generation.
		if (generation <= this.#from) return;
		if (this.#areas.length >= MAX_AREAS) {
			this.reset(generation);
			return;
		}
		this.#areas.push({ at: generation, sheet, range });
	}

	/** The areas changed after `generation`, or undefined when anything may have changed. */
	since(generation: number): ChangedArea[] | undefined {
		if (generation < this.#from) return undefined;
		const out: ChangedArea[] = [];
		for (const { at, sheet, range } of this.#areas) if (at > generation) out.push({ sheet, range });
		return out;
	}
}
