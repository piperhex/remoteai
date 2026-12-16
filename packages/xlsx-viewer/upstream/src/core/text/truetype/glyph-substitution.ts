/**
 * Direct OpenType GSUB single and ligature substitutions, including extension lookups,
 * for the default Latin language system. A cluster keeps its original Unicode text.
 */
import { coverage, readU16 as u16, readU32 as u32 } from './layout-table';
import type { TrueTypeFont } from './parse';

export interface GlyphCluster {
	glyph: number;
	text: string;
}

type LookupType = 1 | 4;

interface SubstitutionTable {
	type: LookupType;
	offset: number;
}

interface SubstitutionLookups {
	view: DataView;
	lookups: SubstitutionTable[][];
}

const tagAt = (v: DataView, at: number) =>
	at + 4 <= v.byteLength
		? String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + at, 4))
		: '';

const offset16 = (v: DataView, base: number, field: number) => {
	const offset = u16(v, field);
	return offset && base + offset < v.byteLength ? base + offset : 0;
};

const isNumberFeature = (tag: string) =>
	tag === 'pnum' || tag === 'tnum' || tag === 'lnum' || tag === 'onum';

/** Feature lookup indices for Latin, or the default script when Latin is absent. */
function featureLookups(view: DataView, tags: readonly string[]): [number, Set<LookupType>][] {
	const scripts = offset16(view, 0, 4);
	const features = offset16(view, 0, 6);
	if (!scripts || !features) return [];
	let latin = 0;
	let fallback = 0;
	for (let i = 0, count = u16(view, scripts); i < count; i++) {
		const record = scripts + 2 + i * 6;
		const tag = tagAt(view, record);
		if (!tag) break;
		if (tag === 'latn') latin = offset16(view, scripts, record + 4);
		if (tag === 'DFLT') fallback = offset16(view, scripts, record + 4);
	}
	const script = latin || fallback;
	const lang = script && offset16(view, script, script);
	if (!lang) return [];
	const featureCount = u16(view, features);
	const indices = new Map<number, Set<LookupType>>();
	for (let i = 0, count = u16(view, lang + 4); i < count; i++) {
		const entry = lang + 6 + i * 2;
		if (entry + 2 > view.byteLength) break;
		const index = u16(view, entry);
		if (index >= featureCount) continue;
		const record = features + 2 + index * 6;
		const tag = tagAt(view, record);
		if (!tags.includes(tag)) continue;
		const feature = offset16(view, features, record + 4);
		if (!feature) continue;
		for (let j = 0, size = u16(view, feature + 2); j < size; j++) {
			const entry = feature + 4 + j * 2;
			if (entry + 2 > view.byteLength) break;
			const lookup = u16(view, entry);
			const type = isNumberFeature(tag) ? 1 : 4;
			const types = indices.get(lookup);
			if (types) types.add(type);
			else indices.set(lookup, new Set([type]));
		}
	}
	return [...indices].sort(([a], [b]) => a - b);
}

function substitutionLookups(
	font: TrueTypeFont,
	tags: readonly string[],
): SubstitutionLookups | undefined {
	const table = font.tables.get('GSUB');
	if (!table || table.length < 10) return undefined;
	const view = new DataView(font.data.buffer, font.data.byteOffset + table.offset, table.length);
	if (u16(view, 0) !== 1) return undefined;
	const list = offset16(view, 0, 8);
	if (!list) return undefined;
	const count = u16(view, list);
	const lookups: SubstitutionTable[][] = [];
	for (const [index, types] of featureLookups(view, tags)) {
		if (index >= count) continue;
		const lookup = offset16(view, list, list + 2 + index * 2);
		const type = u16(view, lookup);
		if (!lookup || (type !== 1 && type !== 4 && type !== 7)) continue;
		const subtables: SubstitutionTable[] = [];
		for (let i = 0, n = u16(view, lookup + 4); i < n; i++) {
			const entry = lookup + 6 + i * 2;
			if (entry + 2 > view.byteLength) break;
			const sub = offset16(view, lookup, entry);
			if (!sub) continue;
			if ((type === 1 || type === 4) && types.has(type)) subtables.push({ type, offset: sub });
			else if (type === 7 && u16(view, sub) === 1) {
				const type = u16(view, sub + 2);
				const extended = sub + u32(view, sub + 4);
				if (
					(type === 1 || type === 4) &&
					types.has(type) &&
					extended > sub &&
					extended < view.byteLength
				)
					subtables.push({ type, offset: extended });
			}
		}
		if (subtables.length) lookups.push(subtables);
	}
	return lookups.length ? { view, lookups } : undefined;
}

/** Caches the direct lookups, including fonts that supply none of the requested features. */
const cached = new WeakMap<TrueTypeFont, Map<string, SubstitutionLookups | undefined>>();

function matchSingle(view: DataView, subtable: number, glyph: number, glyphCount: number) {
	if (subtable + 6 > view.byteLength) return undefined;
	const format = u16(view, subtable);
	const covered = offset16(view, subtable, subtable + 2);
	if (!covered) return undefined;
	const index = coverage(view, covered, glyph);
	if (index < 0) return undefined;
	const replacement =
		format === 1
			? (glyph + u16(view, subtable + 4)) & 0xffff
			: format === 2 && index < u16(view, subtable + 4)
				? u16(view, subtable + 6 + index * 2)
				: 0;
	return replacement > 0 && replacement < glyphCount
		? { glyph: replacement, length: 1 }
		: undefined;
}

function matchLigature(
	view: DataView,
	subtable: number,
	clusters: readonly GlyphCluster[],
	start: number,
	glyphCount: number,
): { glyph: number; length: number } | undefined {
	if (u16(view, subtable) !== 1) return undefined;
	const covered = offset16(view, subtable, subtable + 2);
	const index = covered ? coverage(view, covered, clusters[start]!.glyph) : -1;
	if (index < 0 || index >= u16(view, subtable + 4)) return undefined;
	const set = offset16(view, subtable, subtable + 6 + index * 2);
	if (!set) return undefined;
	for (let i = 0, count = u16(view, set); i < count; i++) {
		const entry = set + 2 + i * 2;
		if (entry + 2 > view.byteLength) break;
		const at = offset16(view, set, entry);
		if (!at) continue;
		const glyph = u16(view, at);
		const length = u16(view, at + 2);
		if (glyph === 0 || glyph >= glyphCount || length < 2 || start + length > clusters.length)
			continue;
		if (at + 4 + (length - 1) * 2 > view.byteLength) continue;
		let j = 1;
		while (j < length && clusters[start + j]!.glyph === u16(view, at + 4 + (j - 1) * 2)) j++;
		if (j === length) return { glyph, length };
	}
	return undefined;
}

/** Shape a Latin run with the selected GSUB features. Returns undefined when nothing changes. */
export function substituteGlyphs(
	font: TrueTypeFont,
	text: string,
	tags: readonly string[],
): GlyphCluster[] | undefined {
	if (!tags.length || !text) return undefined;
	const canLigate = text.length >= 2 && /\p{Script=Latin}/u.test(text);
	const canSubstitute = tags.some(isNumberFeature);
	if (!canLigate && !canSubstitute) return undefined;
	let entries = cached.get(font);
	if (!entries) {
		entries = new Map();
		cached.set(font, entries);
	}
	const key = tags.join(',');
	if (!entries.has(key)) entries.set(key, substitutionLookups(font, tags));
	const found = entries.get(key);
	if (!found) return undefined;
	let clusters = Array.from(text, (char) => ({
		glyph: font.glyphFor(char === '\u00a0' ? 32 : char.codePointAt(0)!),
		text: char,
	}));
	if (clusters.some((cluster) => !cluster.glyph)) return undefined;
	let changed = false;
	for (const lookup of found.lookups) {
		const next: GlyphCluster[] = [];
		for (let start = 0; start < clusters.length; start++) {
			let match: ReturnType<typeof matchLigature>;
			const cluster = clusters[start]!;
			for (const { type, offset } of lookup) {
				if (type === 1) match = matchSingle(found.view, offset, cluster.glyph, font.glyphCount);
				if (type === 4 && canLigate)
					match = matchLigature(found.view, offset, clusters, start, font.glyphCount);
				if (match) break;
			}
			if (!match) next.push(cluster);
			else {
				changed ||= match.length > 1 || match.glyph !== cluster.glyph;
				const end = start + match.length;
				next.push({
					glyph: match.glyph,
					text:
						match.length === 1
							? cluster.text
							: clusters
									.slice(start, end)
									.map((c) => c.text)
									.join(''),
				});
				start = end - 1;
			}
		}
		clusters = next;
	}
	return changed ? clusters : undefined;
}

export type FontGlyphCluster = GlyphCluster;

/** Standard ligatures used by the PDF writer. */
export function standardLatinLigatureClusters(
	font: TrueTypeFont,
	text: string,
): GlyphCluster[] | undefined {
	return substituteGlyphs(font, text, ['liga']);
}
