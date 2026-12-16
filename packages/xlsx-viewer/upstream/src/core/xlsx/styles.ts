import type {
	Alignment,
	Border,
	BorderEdge,
	CellStyle,
	Color,
	Fill,
	Font,
	Protection,
	Workbook,
} from './model';

const str = JSON.stringify;

function colorKey(c: Color): string {
	let out = '{';
	let sep = '';
	if (c.auto !== undefined) {
		out += `${sep}"auto":${c.auto}`;
		sep = ',';
	}
	if (c.indexed !== undefined) {
		out += `${sep}"indexed":${c.indexed}`;
		sep = ',';
	}
	if (c.rgb !== undefined) {
		out += `${sep}"rgb":${str(c.rgb)}`;
		sep = ',';
	}
	if (c.theme !== undefined) {
		out += `${sep}"theme":${c.theme}`;
		sep = ',';
	}
	if (c.tint !== undefined) {
		out += `${sep}"tint":${c.tint}`;
	}
	return `${out}}`;
}

function fontKey(f: Font): string {
	let out = '{';
	let sep = '';
	if (f.bold !== undefined) {
		out += `${sep}"bold":${f.bold}`;
		sep = ',';
	}
	if (f.color !== undefined) {
		out += `${sep}"color":${colorKey(f.color)}`;
		sep = ',';
	}
	if (f.family !== undefined) {
		out += `${sep}"family":${f.family}`;
		sep = ',';
	}
	if (f.italic !== undefined) {
		out += `${sep}"italic":${f.italic}`;
		sep = ',';
	}
	if (f.name !== undefined) {
		out += `${sep}"name":${str(f.name)}`;
		sep = ',';
	}
	if (f.scheme !== undefined) {
		out += `${sep}"scheme":${str(f.scheme)}`;
		sep = ',';
	}
	if (f.size !== undefined) {
		out += `${sep}"size":${f.size}`;
		sep = ',';
	}
	if (f.strike !== undefined) {
		out += `${sep}"strike":${f.strike}`;
		sep = ',';
	}
	if (f.underline !== undefined) {
		out += `${sep}"underline":${str(f.underline)}`;
		sep = ',';
	}
	if (f.vertAlign !== undefined) {
		out += `${sep}"vertAlign":${str(f.vertAlign)}`;
	}
	return `${out}}`;
}

function fillKey(f: Fill): string {
	if (f.type === 'pattern') {
		let out = '{';
		let sep = '';
		if (f.bgColor !== undefined) {
			out += `${sep}"bgColor":${colorKey(f.bgColor)}`;
			sep = ',';
		}
		if (f.fgColor !== undefined) {
			out += `${sep}"fgColor":${colorKey(f.fgColor)}`;
			sep = ',';
		}
		out += `${sep}"pattern":${str(f.pattern)},"type":"pattern"}`;
		return out;
	}
	let out = '{';
	let sep = '';
	if (f.bottom !== undefined) {
		out += `"bottom":${f.bottom}`;
		sep = ',';
	}
	if (f.degree !== undefined) {
		out += `${sep}"degree":${f.degree}`;
		sep = ',';
	}
	out += `${sep}"gradient":${str(f.gradient)}`;
	if (f.left !== undefined) out += `,"left":${f.left}`;
	if (f.right !== undefined) out += `,"right":${f.right}`;
	out += ',"stops":[';
	for (let i = 0; i < f.stops.length; i++) {
		const stop = f.stops[i]!;
		if (i > 0) out += ',';
		out += `{"color":${colorKey(stop.color)},"position":${stop.position}}`;
	}
	out += ']';
	if (f.top !== undefined) out += `,"top":${f.top}`;
	return `${out},"type":"gradient"}`;
}

function borderEdgeKey(e: BorderEdge): string {
	return e.color !== undefined
		? `{"color":${colorKey(e.color)},"style":${str(e.style)}}`
		: `{"style":${str(e.style)}}`;
}

function borderKey(b: Border): string {
	let out = '{';
	let sep = '';
	if (b.bottom !== undefined) {
		out += `${sep}"bottom":${borderEdgeKey(b.bottom)}`;
		sep = ',';
	}
	if (b.diagonal !== undefined) {
		out += `${sep}"diagonal":${borderEdgeKey(b.diagonal)}`;
		sep = ',';
	}
	if (b.diagonalDown !== undefined) {
		out += `${sep}"diagonalDown":${b.diagonalDown}`;
		sep = ',';
	}
	if (b.diagonalUp !== undefined) {
		out += `${sep}"diagonalUp":${b.diagonalUp}`;
		sep = ',';
	}
	if (b.left !== undefined) {
		out += `${sep}"left":${borderEdgeKey(b.left)}`;
		sep = ',';
	}
	if (b.right !== undefined) {
		out += `${sep}"right":${borderEdgeKey(b.right)}`;
		sep = ',';
	}
	if (b.top !== undefined) {
		out += `${sep}"top":${borderEdgeKey(b.top)}`;
	}
	return `${out}}`;
}

function alignmentKey(a: Alignment): string {
	let out = '{';
	let sep = '';
	if (a.horizontal !== undefined) {
		out += `${sep}"horizontal":${str(a.horizontal)}`;
		sep = ',';
	}
	if (a.indent !== undefined) {
		out += `${sep}"indent":${a.indent}`;
		sep = ',';
	}
	if (a.readingOrder !== undefined) {
		out += `${sep}"readingOrder":${a.readingOrder}`;
		sep = ',';
	}
	if (a.shrinkToFit !== undefined) {
		out += `${sep}"shrinkToFit":${a.shrinkToFit}`;
		sep = ',';
	}
	if (a.textRotation !== undefined) {
		out += `${sep}"textRotation":${a.textRotation}`;
		sep = ',';
	}
	if (a.vertical !== undefined) {
		out += `${sep}"vertical":${str(a.vertical)}`;
		sep = ',';
	}
	if (a.wrapText !== undefined) {
		out += `${sep}"wrapText":${a.wrapText}`;
	}
	return `${out}}`;
}

function protectionKey(p: Protection): string {
	let out = '{';
	let sep = '';
	if (p.hidden !== undefined) {
		out += `${sep}"hidden":${p.hidden}`;
		sep = ',';
	}
	if (p.locked !== undefined) {
		out += `${sep}"locked":${p.locked}`;
	}
	return `${out}}`;
}

/** A stable canonical JSON key for a style, so equal formats share one `cellXfs` entry. */
export function styleKey(style: CellStyle): string {
	let out = '{';
	let sep = '';
	if (style.alignment !== undefined) {
		out += `${sep}"alignment":${alignmentKey(style.alignment)}`;
		sep = ',';
	}
	if (style.border !== undefined) {
		out += `${sep}"border":${borderKey(style.border)}`;
		sep = ',';
	}
	if (style.cellStyleName !== undefined) {
		out += `${sep}"cellStyleName":${str(style.cellStyleName)}`;
		sep = ',';
	}
	if (style.declaredNumFmt !== undefined) {
		out += `${sep}"declaredNumFmt":${str(style.declaredNumFmt)}`;
		sep = ',';
	}
	if (style.fill !== undefined) {
		out += `${sep}"fill":${fillKey(style.fill)}`;
		sep = ',';
	}
	if (style.font !== undefined) {
		out += `${sep}"font":${fontKey(style.font)}`;
		sep = ',';
	}
	if (style.numFmt !== undefined) {
		out += `${sep}"numFmt":${str(style.numFmt)}`;
		sep = ',';
	}
	if (style.pivotButton !== undefined) {
		out += `${sep}"pivotButton":${style.pivotButton}`;
		sep = ',';
	}
	if (style.protection !== undefined) {
		out += `${sep}"protection":${protectionKey(style.protection)}`;
		sep = ',';
	}
	if (style.quotePrefix !== undefined) {
		out += `${sep}"quotePrefix":${style.quotePrefix}`;
	}
	return `${out}}`;
}

/** The style at `styleId`, falling back to the default when the id is out of range. */
export function styleAt(workbook: Workbook, styleId: number | undefined): CellStyle {
	const style = workbook.styles[styleId ?? 0] ?? workbook.styles[0];
	if (!style) throw new Error('Workbook has no default cell style');
	return style;
}

interface StyleIndex {
	byKey: Map<string, number>;
	refs: CellStyle[];
	indexedCount: number;
}

const caches = new WeakMap<Workbook, StyleIndex>();

function syncStyleIndex(workbook: Workbook): StyleIndex {
	let cache = caches.get(workbook);
	const styles = workbook.styles;
	if (!cache) {
		cache = { byKey: new Map(), refs: [], indexedCount: 0 };
		caches.set(workbook, cache);
	} else if (styles.length < cache.indexedCount) {
		cache.byKey.clear();
		cache.refs.length = 0;
		cache.indexedCount = 0;
	}
	while (cache.indexedCount < styles.length) {
		const i = cache.indexedCount++;
		const s = styles[i];
		if (!s) continue;
		cache.refs[i] = s;
		const k = styleKey(s);
		if (!cache.byKey.has(k)) cache.byKey.set(k, i);
	}
	return cache;
}

/** The id of a style equal to `style`, adding it to the workbook when it is new. */
export function internStyle(workbook: Workbook, style: CellStyle): number {
	const key = styleKey(style);
	const cache = syncStyleIndex(workbook);
	const known = cache.byKey.get(key);
	if (known !== undefined) {
		const existing = workbook.styles[known];
		if (existing && (existing === cache.refs[known] || styleKey(existing) === key)) return known;
		// Entry was replaced out-of-band; rebuild index once and re-check.
		cache.byKey.clear();
		cache.refs.length = 0;
		cache.indexedCount = 0;
		syncStyleIndex(workbook);
		const retry = cache.byKey.get(key);
		if (retry !== undefined) return retry;
	}
	const id = workbook.styles.length;
	workbook.styles.push(style);
	cache.refs[id] = style;
	cache.byKey.set(key, id);
	cache.indexedCount = id + 1;
	return id;
}

/** A partial change to a cell format, as the ribbon and format dialog produce. */
export interface StylePatch {
	font?: Partial<Font>;
	fill?: Fill;
	border?: Partial<Border>;
	numFmt?: string;
	alignment?: Partial<Alignment>;
	protection?: Partial<Protection>;
	/**
	 * The named cell style (`Good`, `Heading 1`) the format derives from; `undefined` (when the
	 * key is present) detaches it. Formatting is not changed by this key alone: use
	 * `applyCellStyle` to apply a named style's formatting.
	 */
	cellStyleName?: string | undefined;
}

/** Removes keys set to `undefined` so patched styles keep a canonical shape. */
function compact<T extends object>(value: T): T {
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = entry;
	return out as T;
}

/** A new style: `base` with `patch` applied. A key patched to `undefined` is cleared. */
export function patchStyle(base: CellStyle, patch: StylePatch): CellStyle {
	const next: CellStyle = {
		font: patch.font ? compact({ ...base.font, ...patch.font }) : base.font,
		fill: patch.fill ?? base.fill,
		border: patch.border ? compact({ ...base.border, ...patch.border }) : base.border,
		numFmt: patch.numFmt ?? base.numFmt,
	};
	const alignment = patch.alignment
		? compact({ ...base.alignment, ...patch.alignment })
		: base.alignment;
	if (alignment && Object.keys(alignment).length) next.alignment = alignment;
	const protection = patch.protection
		? compact({ ...base.protection, ...patch.protection })
		: base.protection;
	if (protection && Object.keys(protection).length) next.protection = protection;
	const styleName = 'cellStyleName' in patch ? patch.cellStyleName : base.cellStyleName;
	if (styleName) next.cellStyleName = styleName;
	if (base.declaredNumFmt !== undefined && base.declaredNumFmt === next.numFmt)
		next.declaredNumFmt = base.declaredNumFmt;
	return next;
}

/** Applies a patch to the style at `styleId` and returns the id of the result. */
export function applyStylePatch(
	workbook: Workbook,
	styleId: number | undefined,
	patch: StylePatch,
): number {
	return internStyle(workbook, patchStyle(styleAt(workbook, styleId), patch));
}
