// Sheet and workbook protection records of [MS-XLSB]: `BrtSheetProtection` (legacy 16-bit hash),
// `BrtSheetProtectionIso` (agile hash with spin count), `BrtBookProtection` and
// `BrtBookProtectionIso`, mapped onto the model the SpreadsheetML reader fills.
import { encodeBase64 } from '../../digest/base64';
import type { ModernPasswordHash, SheetProtection } from '../model';
import type { Cursor } from './records';

/**
 * The flags after `fLocked`, in record order. Each is 1 when the action is still allowed; the
 * actions SpreadsheetML protects by default are listed in `allow` when allowed, as its reader does.
 */
const ACTIONS = [
	'objects',
	'scenarios',
	'formatCells',
	'formatColumns',
	'formatRows',
	'insertColumns',
	'insertRows',
	'insertHyperlinks',
	'deleteColumns',
	'deleteRows',
	'selectLockedCells',
	'sort',
	'autoFilter',
	'pivotTables',
	'selectUnlockedCells',
] as const;

export const legacyHash = (value: number): string | undefined =>
	value ? value.toString(16).toUpperCase().padStart(4, '0') : undefined;

/** The flags of a sheet protection record; `undefined` when the sheet is not protected. */
function readFlags(cursor: Cursor): SheetProtection | undefined {
	if (cursor.u32() !== 1) return undefined;
	const allow: string[] = [];
	for (const action of ACTIONS) if (cursor.u32() === 1) allow.push(action);
	return { sheet: true, allow: allow.sort() };
}

/** `BrtSheetProtection`. */
export function readSheetProtection(cursor: Cursor): SheetProtection | undefined {
	const hash = legacyHash(cursor.u16());
	const protection = readFlags(cursor);
	if (protection && hash) protection.passwordHash = hash;
	return protection;
}

/** The hash, salt and algorithm of an agile password (`cbHash`/`cbSalt` blobs and a name). */
export function readAgile(cursor: Cursor, spinCount: number): ModernPasswordHash | undefined {
	const hash = cursor.bytes(cursor.u32());
	const salt = cursor.bytes(cursor.u32());
	const algorithmName = cursor.nullableWide();
	if (!algorithmName || !hash.length || !salt.length) return undefined;
	return {
		algorithmName,
		hashValue: encodeBase64(hash),
		saltValue: encodeBase64(salt),
		spinCount,
	};
}

/** `BrtSheetProtectionIso`. */
export function readSheetProtectionIso(cursor: Cursor): SheetProtection | undefined {
	const spinCount = cursor.u32();
	const protection = readFlags(cursor);
	if (!protection) return undefined;
	const hash = readAgile(cursor, spinCount);
	if (hash) protection.modernHash = hash;
	return protection;
}

export interface BookProtection {
	structureLocked: boolean;
	passwordHash?: string;
	modernHash?: ModernPasswordHash;
}

/** `BrtBookProtection`: the book and revision hashes, then the lock flags. */
export function readBookProtection(cursor: Cursor): BookProtection {
	const hash = legacyHash(cursor.u16());
	cursor.skip(2);
	const out: BookProtection = { structureLocked: (cursor.u16() & 0x01) !== 0 };
	if (hash) out.passwordHash = hash;
	return out;
}

/** `BrtBookProtectionIso`: spin counts, the lock flags, then the book's agile hash. */
export function readBookProtectionIso(cursor: Cursor): BookProtection {
	const spinCount = cursor.u32();
	cursor.skip(4);
	const out: BookProtection = { structureLocked: (cursor.u16() & 0x01) !== 0 };
	const hash = readAgile(cursor, spinCount);
	if (hash) out.modernHash = hash;
	return out;
}
