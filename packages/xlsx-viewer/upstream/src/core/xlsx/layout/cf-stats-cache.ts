// Conditional-format statistics (min, max, average, ranks, duplicate counts) kept from one
// evaluator to the next, per format, so an edit recomputes only the formats whose ranges it
// reached instead of every colour scale, top-10 and duplicate rule of the sheet.
import { rangesIntersect, type CellRange } from '../address';
import type { ConditionalFormat, Worksheet } from '../model';
import type { RangeStats } from './cf-values';

interface Kept {
	/** The format's ranges when the statistics were taken (a format edited in place differs). */
	ranges: string;
	stats: RangeStats;
}

/** What changed since the statistics were taken: areas of sheets by index, or everything. */
export type ChangedAreas = readonly { sheet: number; range: CellRange }[] | undefined;

export class ConditionalStatsCache {
	#sheet: Worksheet | undefined;
	#sheetIndex = -1;
	#kept = new Map<ConditionalFormat, Kept>();

	/**
	 * Drops what `changed` may have made stale before statistics of `sheet` (at `sheetIndex`) are
	 * asked for: every format when `changed` is undefined or the sheet is another one, else the
	 * formats whose ranges meet a changed area of the sheet.
	 */
	forget(sheet: Worksheet, sheetIndex: number, changed: ChangedAreas): void {
		if (!changed || sheet !== this.#sheet || sheetIndex !== this.#sheetIndex) {
			this.#kept.clear();
			this.#sheet = sheet;
			this.#sheetIndex = sheetIndex;
			return;
		}
		for (const format of [...this.#kept.keys()])
			if (!sheet.conditionalFormats.includes(format)) this.#kept.delete(format);
		if (!changed.length || !this.#kept.size) return;
		const areas = changed.filter((area) => area.sheet === sheetIndex);
		if (!areas.length) return;
		for (const format of [...this.#kept.keys()])
			if (format.ranges.some((range) => areas.some((area) => rangesIntersect(range, area.range))))
				this.#kept.delete(format);
	}

	/** The statistics of `format`, computed by `compute` unless kept. */
	stats(sheet: Worksheet, format: ConditionalFormat, compute: () => RangeStats): RangeStats {
		if (sheet !== this.#sheet) return compute();
		const ranges = JSON.stringify(format.ranges);
		const kept = this.#kept.get(format);
		if (kept && kept.ranges === ranges) return kept.stats;
		const stats = compute();
		this.#kept.set(format, { ranges, stats });
		return stats;
	}
}
