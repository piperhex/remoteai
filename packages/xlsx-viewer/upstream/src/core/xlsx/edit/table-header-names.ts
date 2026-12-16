import { textSeries } from './fill-series';

/** Unique header names: blanks become `ColumnN`, repeats get a number suffix (`Name2`). */
export function uniqueHeaders(texts: string[], fixed?: ReadonlySet<number>): string[] {
	const used = new Set<string>();
	for (const i of fixed ?? []) used.add((texts[i] ?? '').toLowerCase());
	const suffix = new Map<string, number>();
	return texts.map((text, i) => {
		if (fixed?.has(i)) return text;
		const base = text.trim() || `Column${i + 1}`;
		const key = base.toLowerCase();
		if (!used.has(key)) {
			used.add(key);
			return base;
		}
		for (let n = suffix.get(key) ?? 2; ; n++) {
			const candidate = `${base}${n}`;
			if (!used.has(candidate.toLowerCase())) {
				used.add(candidate.toLowerCase());
				suffix.set(key, n + 1);
				return candidate;
			}
		}
	});
}

/** Insert Cells continues a numbered header to the left. Existing headers
 * keep their names, including those to the right referenced by formulas. */
export function insertedHeaders(
	names: string[],
	offset: number,
	count: number,
	extend: boolean,
): string[] {
	const taken = new Set(names.map((name) => name.toLowerCase()));
	const left = names[offset - 1];
	const series = extend && left ? textSeries([left]) : undefined;
	const result: string[] = [];
	let next = 1;
	let fallback = 1;
	// Lists such as months wrap. Stop searching when a candidate repeats.
	const seen = new Set<string>();
	for (let i = 0; i < count; i++) {
		let name = '';
		while (series) {
			const step = series(next++);
			if (step.kind !== 'value' || typeof step.value !== 'string') break;
			const key = step.value.toLowerCase();
			if (seen.has(key) || step.value.length > 255) break;
			seen.add(key);
			if (taken.has(key)) continue;
			name = step.value;
			break;
		}
		if (!name) {
			while (taken.has(`column${fallback}`)) fallback++;
			name = `Column${fallback++}`;
		}
		taken.add(name.toLowerCase());
		result.push(name);
	}
	return result;
}
