// The workbook part (`xl/workbook.bin`, [MS-XLSB] 2.1.7.61): sheets and their visibility, the
// date system, the active tab, calculation settings, structure protection, the supporting-link
// table that 3D references index (`BrtExternSheet`) and the defined names with their formulas.
import { quoteSheetName } from '../address';
import { prefixText } from '../formula/ref-text';
import { xstring } from '../write/xml-out';
import type { SheetState } from '../model';
import { RT } from './ids';
import { readBookProtection, readBookProtectionIso, type BookProtection } from './protection';
import { Cursor, readRecords } from './records';

export interface XlsbSheetEntry {
	name: string;
	sheetId?: number;
	relId: string | undefined;
	state: SheetState;
}

export interface XlsbName {
	name: string;
	attributes?: Record<string, string>;
	procedure?: 'vba' | 'xlm';
	/** Zero-based sheet the name is scoped to; absent for workbook names. */
	sheet?: number;
	hidden: boolean;
	builtin: boolean;
	/** A function name (`_xlfn.` future functions, macro and add-in names). */
	function: boolean;
	rgce: Uint8Array;
	extra: Uint8Array;
	comment?: string;
}

type SupportingLink = 'self' | 'same' | 'external' | 'addin';

export interface XlsbBook {
	windows?: ReturnType<typeof readWindow>[];
	cacheIds?: Map<number, string>;
	codeName?: string;
	sheets: XlsbSheetEntry[];
	names: XlsbName[];
	/** `XTI` entries: supporting link and the first and last sheet they span. */
	xti: { link: number; first: number; last: number }[];
	links: SupportingLink[];
	/** Supporting links include self and add-ins. Only accepted workbook links get an XML index. */
	externalSources?: Map<number, string>;
	externalBooks?: Map<
		number,
		{
			index: number;
			names: readonly (string | undefined)[];
			/** One-based BrtSupNameStart ordinal to the qualified name in the converted workbook. */
			definedNames?: ReadonlyMap<number, string>;
		}
	>;
	date1904: boolean;
	activeTab: number;
	calcMode?: 'manual';
	refMode?: 'R1C1';
	iterate?: { count: number; delta: number };
	fullCalcOnLoad: boolean;
	protection?: BookProtection;
}

export const STATES: readonly SheetState[] = ['visible', 'hidden', 'veryHidden'];

function readWindow(cursor: Cursor) {
	const xWindow = cursor.i32();
	const yWindow = cursor.i32();
	const windowWidth = cursor.u32();
	const windowHeight = cursor.u32();
	const tabRatio = cursor.u32();
	const firstSheet = cursor.u32();
	const activeTab = cursor.u32();
	const flags = cursor.remaining ? cursor.u8() : 0x78;
	return {
		xWindow,
		yWindow,
		windowWidth,
		windowHeight,
		tabRatio,
		firstSheet,
		activeTab,
		visibility: flags & 2 ? 'veryHidden' : flags & 1 ? 'hidden' : 'visible',
		minimized: !!(flags & 4),
		showHorizontalScroll: !!(flags & 8),
		showVerticalScroll: !!(flags & 16),
		showSheetTabs: !!(flags & 32),
		autoFilterDateGrouping: !!(flags & 64),
	};
}

/** `BrtName`. */
function readName(cursor: Cursor): XlsbName {
	const flags = cursor.u32();
	const shortcut = cursor.u8();
	const itab = cursor.u32();
	const name = cursor.wide();
	const rgce = cursor.bytes(cursor.u32());
	const extra = cursor.bytes(cursor.u32());
	const out: XlsbName = {
		name,
		hidden: (flags & 0x01) !== 0,
		builtin: (flags & 0x20) !== 0,
		function: (flags & 0x02) !== 0 || (flags & 0x20000) !== 0,
		rgce,
		extra,
	};
	if (itab !== 0xffffffff) out.sheet = itab;
	if (cursor.remaining >= 4) {
		const comment = cursor.nullableWide();
		if (comment) out.comment = comment;
	}
	const attributes: Record<string, string> = {};
	if (flags & 0x8000) attributes.publishToServer = '1';
	if (flags & 0x10000) attributes.workbookParameter = '1';
	if (flags & 0x08) {
		out.procedure = flags & 0x04 ? 'vba' : 'xlm';
		if (out.function) attributes.function = '1';
		if (out.procedure === 'vba') attributes.vbProcedure = '1';
		else attributes.xlm = '1';
		const group = (flags >>> 6) & 0x1ff;
		if (group) attributes.functionGroupId = String(group);
		if (shortcut >= 32 && shortcut <= 126 && !out.function)
			attributes.shortcutKey = String.fromCharCode(shortcut);
		// BrtName includes two unused strings around the custom menu and description.
		if (cursor.remaining >= 16) {
			cursor.nullableWide();
			const menu = cursor.nullableWide();
			const description = cursor.nullableWide();
			cursor.nullableWide();
			if (menu !== undefined) attributes.customMenu = xstring(menu);
			if (description !== undefined) attributes.description = xstring(description);
		}
	}
	if (Object.keys(attributes).length) out.attributes = attributes;
	return out;
}

/** Reads `xl/workbook.bin`. */
export function readBook(bytes: Uint8Array, part: string, maxRecords: number): XlsbBook {
	const book: XlsbBook = {
		sheets: [],
		names: [],
		xti: [],
		links: [],
		date1904: false,
		activeTab: 0,
		fullCalcOnLoad: false,
	};
	for (const record of readRecords(bytes, part, maxRecords)) {
		const cursor = new Cursor(record.data, part);
		switch (record.type) {
			case RT.beginPivotCacheId: {
				// A damaged optional binding should leave its report as cells without
				// making all the unrelated worksheets inaccessible.
				if (cursor.remaining < 4) break;
				const id = cursor.u32();
				const ids = (book.cacheIds ??= new Map<number, string>());
				try {
					const rel = cursor.nullableWide();
					ids.set(id, ids.has(id) || cursor.remaining ? '' : (rel ?? ''));
				} catch {
					ids.set(id, '');
				}
				break;
			}
			case RT.wbProp:
				book.date1904 = (cursor.u32() & 0x01) !== 0;
				if (cursor.remaining >= 8) {
					cursor.skip(4); // dwThemeVersion
					const name = cursor.nullableWide();
					if (name) book.codeName = name;
				}
				break;
			case RT.bookView: {
				const view = readWindow(cursor);
				if (!book.windows) book.activeTab = view.activeTab;
				(book.windows ??= []).push(view);
				break;
			}
			case RT.bundleSh: {
				const state = STATES[cursor.u32()] ?? 'visible';
				const sheetId = cursor.u32();
				const relId = cursor.nullableWide();
				book.sheets.push({ name: cursor.wide(), sheetId, relId, state });
				break;
			}
			case RT.supSelf:
				book.links.push('self');
				break;
			case RT.supSame:
				book.links.push('same');
				break;
			case RT.supBookSrc: {
				const id = cursor.remaining >= 4 ? cursor.nullableWide() : undefined;
				if (id) (book.externalSources ??= new Map()).set(book.links.length, id);
				book.links.push('external');
				break;
			}
			case RT.supAddin:
				book.links.push('addin');
				break;
			case RT.externSheet: {
				const count = cursor.u32();
				if (count * 12 > cursor.remaining) cursor.skip(cursor.remaining + 1);
				for (let i = 0; i < count; i++)
					book.xti.push({ link: cursor.u32(), first: cursor.i32(), last: cursor.i32() });
				break;
			}
			case RT.name:
				book.names.push(readName(cursor));
				break;
			case RT.calcProp: {
				cursor.skip(4);
				const auto = cursor.u32();
				const count = cursor.u32();
				const delta = cursor.f64();
				cursor.skip(4);
				const flags = cursor.u16();
				if (auto === 0) book.calcMode = 'manual';
				if ((flags & 0x02) === 0) book.refMode = 'R1C1'; // fRefA1
				if (flags & 0x04) book.iterate = { count, delta };
				book.fullCalcOnLoad = (flags & 0x01) !== 0;
				break;
			}
			case RT.bookProtection:
				book.protection = { ...readBookProtection(cursor), ...pick(book.protection) };
				break;
			case RT.bookProtectionIso: {
				const iso = readBookProtectionIso(cursor);
				book.protection = { ...book.protection, ...iso };
				break;
			}
		}
	}
	return book;
}

/** An earlier ISO record's agile hash survives a later legacy record. */
const pick = (protection: BookProtection | undefined) =>
	protection?.modernHash ? { modernHash: protection.modernHash } : {};

/** The sheet prefix an `XTI` names (`Sheet1`, `'My Sheet'`, `Sheet1:Sheet3`), or undefined. */
export function xtiPrefix(book: XlsbBook, ixti: number): string | undefined {
	const xti = book.xti[ixti];
	if (!xti) return undefined;
	if (book.links[xti.link] === 'external') {
		const linked = book.externalBooks?.get(xti.link);
		const sheet = linked?.names[xti.first];
		if (!linked || !sheet || xti.first !== xti.last) return undefined;
		return prefixText({ text: '', sheet, book: String(linked.index) }).slice(0, -1);
	}
	if (book.links[xti.link] !== 'self') return undefined;
	const first = book.sheets[xti.first]?.name;
	const last = book.sheets[xti.last]?.name;
	if (first === undefined || last === undefined) return undefined;
	if (first === last) return quoteSheetName(first);
	const joined = `${first}:${last}`;
	const plain = quoteSheetName(first) === first && quoteSheetName(last) === last;
	return plain ? joined : `'${joined.replace(/'/g, "''")}'`;
}

/** Whether an `XTI` points at this workbook (the link names are its own `BrtName` records). */
export const isLocalXti = (book: XlsbBook, ixti: number): boolean => {
	const xti = book.xti[ixti];
	return !!xti && (book.links[xti.link] === 'self' || book.links[xti.link] === 'same');
};
