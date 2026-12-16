// Sheet settings in a shared workbook: plain JSON entries of the sheet's `props` map, last writer
// wins per setting (a filter edit and a concurrent page setup edit both survive):
//   af     AutoFilter (range, column criteria, its sort), without the `filterColumn` XML as read
//   sort   the sheet's saved sort (outside a filter or table)
//   freeze, split, grid, heads, zeros, rtl, fx
//          the sheet view a collaborator sees too, one entry each: frozen panes, split sizes,
//          gridlines, headings, zeros, right-to-left and formulas; zoom, view mode, scroll position
//          and selection stay with each user, as their own window. Frozen panes and a split set
//          at once resolve to the frozen panes on every peer
//   page   page setup (orientation, paper, scaling, margins, print area, headers and footers)
//   print  print options (gridlines, headings, centring)
//   prot   sheet protection (flags, allowed actions, password hashes)
// They are read only from a room stamped `meta.settings = 1` (see write.ts), so a room written by
// an older build leaves each peer's own settings alone. Entries are validated on read.
import type * as Y from 'yjs';
import type {
	AutoFilter,
	PageSetup,
	PrintOptions,
	SheetProtection,
	SheetView,
	Worksheet,
} from '../model';
import type { SortState } from '../model-sort';
import { isRange, isText } from './part-specs';
import { isRecord, jsonEqual, setIfChanged } from './schema';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isNum = (v: unknown, min = 0, max = 1e9): v is number =>
	typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v: unknown, max: number): v is number => isNum(v, 0, max) && Number.isInteger(v);
const optional = (v: unknown, check: (v: unknown) => boolean): boolean =>
	v === undefined || check(v);
/** Plain JSON no larger than `max` characters. */
const small = (v: unknown, max: number): boolean => JSON.stringify(v).length <= max;

/** A copy of the sheet's view with `name` set (absent when undefined); views are replaced. */
function setView<K extends keyof SheetView>(sheet: Worksheet, name: K, value: unknown): void {
	const view = { ...sheet.view };
	if (value === undefined) delete view[name];
	else view[name] = value as SheetView[K];
	sheet.view = view;
}

/** A view flag; `optional` ones (formulas) are absent when off. */
const flag = (
	key: string,
	name: 'showGridLines' | 'showHeaders' | 'showZeros' | 'rightToLeft' | 'showFormulas',
): Setting => ({
	key,
	read: (sheet) => (name === 'showFormulas' ? sheet.view[name] || undefined : sheet.view[name]),
	decode: (raw) => (isBool(raw) ? raw : undefined),
	// A sheet view written before the flag was shared keeps the local value.
	put: (sheet, value) => {
		if (name === 'showFormulas') setView(sheet, name, value === true || undefined);
		else if (value !== undefined) setView(sheet, name, value);
	},
});

const VIEW: readonly Setting[] = [
	{
		key: 'freeze',
		read: (sheet) =>
			sheet.view.freeze && { rows: sheet.view.freeze.rows, cols: sheet.view.freeze.cols },
		decode: (raw) =>
			isRecord(raw) && isInt(raw.rows, 1_048_576) && isInt(raw.cols, 16_384)
				? { rows: raw.rows, cols: raw.cols }
				: undefined,
		put: (sheet, value) => {
			setView(sheet, 'freeze', value);
			// Frozen panes and a split exclude each other; with both set at once, the panes win.
			if (value) setView(sheet, 'split', undefined);
		},
	},
	{
		// The split's scroll position and pane selections are each user's own.
		key: 'split',
		read: (sheet) => sheet.view.split && { x: sheet.view.split.x, y: sheet.view.split.y },
		decode: (raw) =>
			isRecord(raw) && isNum(raw.x) && isNum(raw.y) ? { x: raw.x, y: raw.y } : undefined,
		put: (sheet, value) =>
			setView(
				sheet,
				'split',
				value && !sheet.view.freeze ? { ...sheet.view.split, ...value } : undefined,
			),
	},
	flag('grid', 'showGridLines'),
	flag('heads', 'showHeaders'),
	flag('zeros', 'showZeros'),
	flag('rtl', 'rightToLeft'),
	flag('fx', 'showFormulas'),
];

const isSort = (raw: unknown): raw is SortState =>
	isRecord(raw) &&
	isRange(raw.range) &&
	Array.isArray(raw.conditions) &&
	raw.conditions.length <= 64 &&
	raw.conditions.every((c) => isRecord(c) && isRange(c.ref)) &&
	small(raw, 262_144);

/** A filter without the `filterColumn` XML as read, which belongs to the peer that read it. */
function encodeFilter(filter: AutoFilter): AutoFilter {
	const out = clone(filter);
	for (const column of out.columns ?? []) delete column.sourceXml;
	return out;
}

function decodeFilter(raw: unknown, local: AutoFilter | undefined): AutoFilter | undefined {
	if (!isRecord(raw) || !isRange(raw.range) || !optional(raw.sortState, isSort)) return undefined;
	const columns = raw.columns;
	if (
		columns !== undefined &&
		!(
			Array.isArray(columns) &&
			columns.length <= 16_384 &&
			columns.every((c) => isRecord(c) && isInt(c.offset, 16_383) && c.sourceXml === undefined) &&
			small(columns, 4_194_304)
		)
	)
		return undefined;
	const filter = clone(raw) as unknown as AutoFilter;
	// The writer keeps a column's XML as read only while its criteria still match it.
	for (const column of filter.columns ?? []) {
		const xml = local?.columns?.find((c) => c.offset === column.offset)?.sourceXml;
		if (xml !== undefined) column.sourceXml = xml;
	}
	return filter;
}

const PAGE_ENUMS: Record<string, readonly string[]> = {
	orientation: ['portrait', 'landscape'],
	pageOrder: ['downThenOver', 'overThenDown'],
};

const PAGE_TEXT = new Set([
	'header',
	'footer',
	'evenHeader',
	'evenFooter',
	'firstHeader',
	'firstFooter',
]);
const PAGE_FLAGS = new Set([
	'differentFirst',
	'differentOddEven',
	'scaleWithDoc',
	'alignWithMargins',
]);
const PAGE_NUMBERS = new Set([
	'firstPageNumber',
	'paperSize',
	'scale',
	'fitToWidth',
	'fitToHeight',
]);
const MARGINS = ['left', 'right', 'top', 'bottom', 'header', 'footer'];

function isPage(raw: unknown): raw is PageSetup {
	if (!isRecord(raw)) return false;
	for (const [key, value] of Object.entries(raw)) {
		const allowed = PAGE_ENUMS[key];
		const ok = allowed
			? allowed.includes(value as string)
			: key === 'margins'
				? isRecord(value) &&
					Object.keys(value).length === MARGINS.length &&
					MARGINS.every((side) => isNum(value[side], 0, 100))
				: key === 'printArea'
					? isRange(value)
					: PAGE_TEXT.has(key)
						? isText(value, 8192)
						: PAGE_FLAGS.has(key)
							? isBool(value)
							: PAGE_NUMBERS.has(key) && isNum(value, -32_768, 32_767);
		if (!ok) return false;
	}
	return true;
}

const isPrint = (raw: unknown): raw is PrintOptions =>
	isRecord(raw) &&
	Object.entries(raw).every(
		([key, value]) =>
			['gridLines', 'headings', 'horizontalCentered', 'verticalCentered'].includes(key) &&
			isBool(value),
	);

/** A password hash a peer wrote (verification work is bounded where it is checked). */
export const isModernHash = (raw: unknown): boolean =>
	isRecord(raw) &&
	isText(raw.algorithmName, 64) &&
	isText(raw.hashValue, 1024) &&
	isText(raw.saltValue, 1024) &&
	optional(raw.spinCount, (v) => isInt(v, 10_000_000));

const isProtection = (raw: unknown): raw is SheetProtection =>
	isRecord(raw) &&
	isBool(raw.sheet) &&
	optional(raw.passwordHash, (v) => isText(v, 16)) &&
	optional(raw.modernHash, isModernHash) &&
	optional(
		raw.allow,
		(v) =>
			Array.isArray(v) && v.length <= 32 && v.every((a) => isText(a, 64) && /^[A-Za-z]+$/.test(a)),
	);

interface Setting {
	key: string;
	read: (sheet: Worksheet) => unknown;
	/** The local value of a shared entry; undefined refuses it. */
	decode: (raw: unknown, sheet: Worksheet) => unknown;
	put: (sheet: Worksheet, value: unknown) => void;
}

/** An optional sheet field shared as a plain copy. */
const field = <K extends 'sortState' | 'pageSetup' | 'printOptions' | 'protection'>(
	key: string,
	name: K,
	check: (raw: unknown) => boolean,
): Setting => ({
	key,
	read: (sheet) => (sheet[name] === undefined ? undefined : clone(sheet[name])),
	decode: (raw) => (check(raw) ? clone(raw) : undefined),
	put: (sheet, value) => {
		if (value === undefined) delete sheet[name];
		else sheet[name] = value as Worksheet[K];
	},
});

const SETTINGS: readonly Setting[] = [
	{
		key: 'af',
		read: (sheet) => (sheet.autoFilter ? encodeFilter(sheet.autoFilter) : undefined),
		decode: (raw, sheet) => decodeFilter(raw, sheet.autoFilter),
		put: (sheet, value) => {
			if (value === undefined) delete sheet.autoFilter;
			else sheet.autoFilter = value as AutoFilter;
		},
	},
	field('sort', 'sortState', isSort),
	...VIEW,
	field('page', 'pageSetup', (raw) => isPage(raw) && small(raw, 65_536)),
	field('print', 'printOptions', isPrint),
	field('prot', 'protection', isProtection),
];

/** The `props` keys that hold settings (a change to them is not a change to the sheet list). */
export const SETTING_KEYS: ReadonlySet<string> = new Set(SETTINGS.map((s) => s.key));

/** Writes the sheet's settings into its `props` map where they differ. */
export function writeSettings(props: Y.Map<unknown>, sheet: Worksheet): void {
	for (const setting of SETTINGS) setIfChanged(props, setting.key, setting.read(sheet));
}

/**
 * Reads the shared settings into `sheet`; returns whether any changed. A malformed entry is left
 * out (the local value stays) and named to `refuse`.
 */
export function applySettings(
	props: Y.Map<unknown>,
	sheet: Worksheet,
	refuse?: (field: string) => void,
): boolean {
	let changed = false;
	for (const setting of SETTINGS) {
		const raw = props.get(setting.key);
		const before = setting.read(sheet);
		if (jsonEqual(raw, before)) continue;
		const value = raw === undefined ? undefined : setting.decode(raw, sheet);
		if (raw !== undefined && value === undefined) {
			refuse?.(setting.key);
			continue;
		}
		setting.put(sheet, value);
		if (!jsonEqual(before, setting.read(sheet))) changed = true;
	}
	return changed;
}
