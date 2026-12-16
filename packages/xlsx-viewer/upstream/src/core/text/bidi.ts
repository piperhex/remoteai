/**
 * Lightweight Unicode Bidirectional Algorithm (UAX #9) helper for inline layout fragments.
 * Handles explicit embeddings (`w:dir`), explicit overrides (`w:bdo`), run-level RTL flags,
 * basic strong/weak/neutral character classification, UAX #9 Rule L2 visual reordering,
 * and visual character reversal with bracket mirroring for PDF glyph emission.
 */

export interface BidiControl {
	readonly kind: 'dir' | 'bdo';
	readonly direction: 'ltr' | 'rtl';
}

export type BidiDirection = 'ltr' | 'rtl';

type BidiClass = 'L' | 'R' | 'AL' | 'EN' | 'ES' | 'ET' | 'AN' | 'CS' | 'WS' | 'ON';

const MIRROR_PAIRS: Readonly<Record<string, string>> = {
	'(': ')',
	')': '(',
	'[': ']',
	']': '[',
	'{': '}',
	'}': '{',
	'<': '>',
	'>': '<',
	'\u00ab': '\u00bb',
	'\u00bb': '\u00ab',
	'\u2039': '\u203a',
	'\u203a': '\u2039',
};

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u200F\u202B\u202E]/;

/** True when `text` contains any strong RTL character or explicit RTL control. */
export function hasRtlCharacters(text: string): boolean {
	return RTL_RE.test(text);
}

function classifyCodePoint(cp: number): BidiClass {
	// Strong R (Hebrew, NKo, Samaritan, Mandaic, etc.) and AL (Arabic, Syriac, Thaana)
	if (
		(cp >= 0x0590 && cp <= 0x05ff) ||
		(cp >= 0x07c0 && cp <= 0x085f) ||
		(cp >= 0xfb1d && cp <= 0xfb4f) ||
		cp === 0x200f
	) {
		return 'R';
	}
	if (
		(cp >= 0x0600 && cp <= 0x07bf) ||
		(cp >= 0x0860 && cp <= 0x08ff) ||
		(cp >= 0xfb50 && cp <= 0xfdff) ||
		(cp >= 0xfe70 && cp <= 0xfeff)
	) {
		return 'AL';
	}
	// European and Arabic-Indic digits
	if (cp >= 0x0030 && cp <= 0x0039) return 'EN';
	if ((cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06f0 && cp <= 0x06f9)) return 'AN';
	// Whitespace
	if (cp === 0x0020 || cp === 0x0009 || cp === 0x000c || cp === 0x00a0 || cp === 0x2000)
		return 'WS';
	// Common separators / terminators
	if (cp === 0x002b || cp === 0x002d) return 'ES';
	if (cp === 0x002c || cp === 0x002e || cp === 0x003a || cp === 0x002f) return 'CS';
	if (cp === 0x0023 || cp === 0x0024 || cp === 0x0025) return 'ET';
	// Strong L (ASCII letters, Latin, Greek, Cyrillic, CJK, etc.)
	if (
		(cp >= 0x0041 && cp <= 0x005a) ||
		(cp >= 0x0061 && cp <= 0x007a) ||
		(cp >= 0x00c0 && cp <= 0x02af) ||
		(cp >= 0x0370 && cp <= 0x058f) ||
		(cp >= 0x0900 && cp <= 0x1fff) ||
		(cp >= 0x2c00 && cp <= 0x2dff) ||
		(cp >= 0x3040 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7af)
	) {
		return 'L';
	}
	return 'ON';
}

function classifyFragment(text: string): BidiClass {
	let fallback: BidiClass | undefined;
	for (let i = 0; i < text.length;) {
		const cp = text.codePointAt(i)!;
		i += cp > 0xffff ? 2 : 1;
		const cls = classifyCodePoint(cp);
		if (cls === 'L' || cls === 'R' || cls === 'AL') return cls;
		if (cls === 'EN' || cls === 'AN') fallback = fallback ?? cls;
		else if (cls === 'WS') fallback = fallback ?? 'WS';
		else if (!fallback) fallback = cls;
	}
	return fallback ?? 'ON';
}

function nextEven(level: number): number {
	return (level + 2) & ~1;
}

function nextOdd(level: number): number {
	return (level + 1) | 1;
}

export interface BidiFragmentInput {
	readonly text: string;
	readonly bidiControls?: readonly BidiControl[];
	readonly rtl?: boolean;
}

export interface ResolvedBidiFragment {
	readonly level: number;
	readonly direction: BidiDirection;
	readonly override: boolean;
}

/**
 * Resolves UAX #9 embedding levels for a sequence of fragments on a single line.
 */
export function resolveBidiFragments(
	fragments: readonly BidiFragmentInput[],
	baseDirection: BidiDirection = 'ltr',
): ResolvedBidiFragment[] {
	const baseLevel = baseDirection === 'rtl' ? 1 : 0;
	const n = fragments.length;
	if (n === 0) return [];

	const embedLevels: number[] = new Array(n);
	const overrides: (BidiDirection | undefined)[] = new Array(n);
	const types: BidiClass[] = new Array(n);

	for (let i = 0; i < n; i++) {
		const frag = fragments[i]!;
		let level = baseLevel;
		let override: BidiDirection | undefined;
		if (frag.bidiControls?.length) {
			for (const ctrl of frag.bidiControls) {
				level = ctrl.direction === 'rtl' ? nextOdd(level) : nextEven(level);
				override = ctrl.kind === 'bdo' ? ctrl.direction : undefined;
			}
		} else if (frag.rtl && (level & 1) === 0) {
			level = nextOdd(level);
		}
		embedLevels[i] = level;
		overrides[i] = override;
		if (override === 'ltr') types[i] = 'L';
		else if (override === 'rtl') types[i] = 'R';
		else types[i] = classifyFragment(frag.text);
	}

	// Weak resolution (simplified W2/W3/W7): AL -> R, EN after L -> L, EN after AL -> AN
	let lastStrong: 'L' | 'R' | 'AL' = baseLevel === 1 ? 'R' : 'L';
	for (let i = 0; i < n; i++) {
		const t = types[i]!;
		if (t === 'AL') {
			lastStrong = 'AL';
			types[i] = 'R';
		} else if (t === 'L' || t === 'R') {
			lastStrong = t;
		} else if (t === 'EN') {
			if (lastStrong === 'AL') types[i] = 'AN';
			else if (lastStrong === 'L') types[i] = 'L';
		}
	}

	// Neutral resolution (N1/N2): resolve WS/ON/CS/ES/ET runs against surrounding strong types or embedding level
	let i = 0;
	while (i < n) {
		const t = types[i]!;
		if (t === 'L' || t === 'R' || t === 'EN' || t === 'AN') {
			i++;
			continue;
		}
		const runLevel = embedLevels[i]!;
		const runStart = i;
		while (
			i < n &&
			embedLevels[i] === runLevel &&
			types[i] !== 'L' &&
			types[i] !== 'R' &&
			types[i] !== 'EN' &&
			types[i] !== 'AN'
		) {
			i++;
		}
		const runEnd = i;
		const eDir: 'L' | 'R' = (runLevel & 1) === 1 ? 'R' : 'L';
		const prevStrong =
			runStart > 0 && embedLevels[runStart - 1] === runLevel
				? types[runStart - 1] === 'L'
					? 'L'
					: 'R'
				: eDir;
		const nextStrong =
			runEnd < n && embedLevels[runEnd] === runLevel ? (types[runEnd] === 'L' ? 'L' : 'R') : eDir;
		const resolved: 'L' | 'R' = prevStrong === nextStrong ? prevStrong : eDir;
		for (let k = runStart; k < runEnd; k++) types[k] = resolved;
	}

	// Implicit levels (I1/I2)
	const levels: number[] = new Array(n);
	for (let k = 0; k < n; k++) {
		const level = embedLevels[k]!;
		const t = types[k]!;
		if ((level & 1) === 0) {
			if (t === 'R') levels[k] = level + 1;
			else if (t === 'AN' || t === 'EN') levels[k] = level + 2;
			else levels[k] = level;
		} else {
			if (t === 'L' || t === 'EN' || t === 'AN') levels[k] = level + 1;
			else levels[k] = level;
		}
	}

	// Rule L1: trailing whitespace at line end resets to paragraph base level
	for (let k = n - 1; k >= 0; k--) {
		const frag = fragments[k]!;
		if (overrides[k] !== undefined) break;
		if (frag.text.length > 0 && /^\s+$/.test(frag.text)) {
			levels[k] = baseLevel;
		} else {
			break;
		}
	}

	return levels.map((level, idx) => ({
		level,
		direction: (level & 1) === 1 ? 'rtl' : 'ltr',
		override: overrides[idx] !== undefined,
	}));
}

/**
 * Returns the visual left-to-right index permutation for `levels` according to UAX #9 Rule L2.
 */
export function bidiVisualOrder(levels: readonly number[]): number[] {
	const n = levels.length;
	const order = Array.from({ length: n }, (_, i) => i);
	let maxLevel = 0;
	let minOdd = Number.POSITIVE_INFINITY;
	for (const level of levels) {
		if (level > maxLevel) maxLevel = level;
		if ((level & 1) === 1 && level < minOdd) minOdd = level;
	}
	if (!Number.isFinite(minOdd)) return order;

	for (let target = maxLevel; target >= minOdd; target--) {
		let start = 0;
		while (start < n) {
			if (levels[order[start]!]! < target) {
				start++;
				continue;
			}
			let end = start + 1;
			while (end < n && levels[order[end]!]! >= target) end++;
			for (let l = start, r = end - 1; l < r; l++, r--) {
				const tmp = order[l]!;
				order[l] = order[r]!;
				order[r] = tmp;
			}
			start = end;
		}
	}
	return order;
}

/**
 * Converts a fragment's logical text to visual left-to-right glyph order when drawn on a
 * left-to-right canvas (such as PDF) at an odd bidi level (RTL or `bdo rtl`).
 */
export function visualBidiText(text: string, direction: BidiDirection, override = false): string {
	if (direction !== 'rtl' || text.length === 0) return text;
	if (!override && !hasRtlCharacters(text)) return text;
	const chars = Array.from(text);
	chars.reverse();
	for (let i = 0; i < chars.length; i++) {
		const mirrored = MIRROR_PAIRS[chars[i]!];
		if (mirrored) chars[i] = mirrored;
	}
	return chars.join('');
}
