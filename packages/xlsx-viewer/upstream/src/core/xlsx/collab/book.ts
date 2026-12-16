// Workbook settings in a shared workbook: the top-level `xlsx:book` map, last writer wins per key:
//   props  document properties (core, extended and custom); a custom property of a variant type
//          the model keeps as XML (`raw`) stays with the peer that read it
//   lock   workbook structure protection `{ on, h?, m? }` (legacy and modern password hashes)
//   refMode  formula and grid reference style
// Read only from a room stamped `meta.settings = 1`, like the sheet settings (settings.ts).
import type * as Y from 'yjs';
import type { CustomProperty, ModernPasswordHash, Workbook, WorkbookProperties } from '../model';
import { isText } from './part-specs';
import { isRecord, jsonEqual, setIfChanged } from './schema';
import { isModernHash } from './settings';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isCount = (v: unknown): boolean =>
	typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 2 ** 53;

const NUMBERS = new Set([
	'docSecurity',
	'totalTime',
	'pages',
	'words',
	'characters',
	'charactersWithSpaces',
	'lines',
	'paragraphs',
	'slides',
	'notes',
	'hiddenSlides',
	'mmClips',
]);
const FLAGS = new Set(['scaleCrop', 'linksUpToDate', 'sharedDoc', 'hyperlinksChanged']);
const TEXTS = new Set([
	'title',
	'subject',
	'creator',
	'keywords',
	'description',
	'lastModifiedBy',
	'created',
	'modified',
	'category',
	'contentStatus',
	'revision',
	'language',
	'identifier',
	'lastPrinted',
	'version',
	'application',
	'appVersion',
	'company',
	'manager',
	'hyperlinkBase',
	'template',
	'presentationFormat',
]);

const isCustom = (raw: unknown): raw is CustomProperty => {
	if (!isRecord(raw) || !isText(raw.name, 255)) return false;
	if (raw.pid !== undefined && !(Number.isInteger(raw.pid) && isCount(raw.pid))) return false;
	if (raw.linkTarget !== undefined && !isText(raw.linkTarget, 255)) return false;
	const { type, value } = raw;
	if (type === 'lpwstr' || type === 'filetime') return isText(value);
	if (type === 'i4' || type === 'r8') return isCount(value);
	return type === 'bool' && typeof value === 'boolean';
};

function encodeProperties(properties: WorkbookProperties): Record<string, unknown> {
	const out = clone(properties) as Record<string, unknown>;
	if (properties.custom) out.custom = clone(properties.custom.filter((p) => p.type !== 'raw'));
	return out;
}

function decodeProperties(
	raw: unknown,
	local: WorkbookProperties,
	refuse?: (field: string) => void,
): WorkbookProperties | undefined {
	if (!isRecord(raw)) return undefined;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		const ok = TEXTS.has(key)
			? isText(value)
			: NUMBERS.has(key)
				? isCount(value)
				: FLAGS.has(key)
					? typeof value === 'boolean'
					: key === 'titlesOfParts'
						? Array.isArray(value) && value.length <= 65_536 && value.every((v) => isText(v, 255))
						: key === 'headingPairs'
							? Array.isArray(value) &&
								value.length <= 64 &&
								value.every((p) => isRecord(p) && isText(p.name, 255) && isCount(p.count))
							: key === 'custom'
								? Array.isArray(value) && value.length <= 4096 && value.every(isCustom)
								: false;
		if (ok) out[key] = clone(value);
		else refuse?.(`properties.${key}`);
	}
	if (out.custom) {
		const kept = (local.custom ?? []).filter((p) => p.type === 'raw');
		out.custom = [...(out.custom as CustomProperty[]), ...kept];
	}
	return out as WorkbookProperties;
}

function encodeLock(workbook: Workbook): Record<string, unknown> | undefined {
	const { structureLocked, workbookPasswordHash, workbookModernHash } = workbook;
	if (!structureLocked && !workbookPasswordHash && !workbookModernHash) return undefined;
	return {
		on: structureLocked === true,
		...(workbookPasswordHash !== undefined && { h: workbookPasswordHash }),
		...(workbookModernHash !== undefined && { m: clone(workbookModernHash) }),
	};
}

function applyLock(workbook: Workbook, raw: unknown): boolean {
	if (raw === undefined) {
		delete workbook.structureLocked;
		delete workbook.workbookPasswordHash;
		delete workbook.workbookModernHash;
		return true;
	}
	if (
		!isRecord(raw) ||
		typeof raw.on !== 'boolean' ||
		(raw.h !== undefined && !isText(raw.h, 16)) ||
		(raw.m !== undefined && !isModernHash(raw.m))
	)
		return false;
	if (raw.on) workbook.structureLocked = true;
	else delete workbook.structureLocked;
	if (raw.h !== undefined) workbook.workbookPasswordHash = raw.h as string;
	else delete workbook.workbookPasswordHash;
	if (raw.m !== undefined) workbook.workbookModernHash = clone(raw.m) as ModernPasswordHash;
	else delete workbook.workbookModernHash;
	return true;
}

/** Writes the workbook settings where they differ. */
export function writeBook(book: Y.Map<unknown>, workbook: Workbook): void {
	setIfChanged(book, 'props', encodeProperties(workbook.properties));
	setIfChanged(book, 'lock', encodeLock(workbook));
	setIfChanged(book, 'refMode', workbook.refMode ?? 'A1');
}

/** Reads the shared workbook settings; returns whether any changed. */
export function applyBook(
	book: Y.Map<unknown>,
	workbook: Workbook,
	refuse?: (field: string) => void,
): boolean {
	// Writers always write the properties: an empty map was never written (snapshot merges).
	if (book.size === 0) return false;
	let changed = false;
	const refMode = book.get('refMode');
	if (refMode === undefined || refMode === 'A1' || refMode === 'R1C1') {
		if ((refMode ?? 'A1') !== (workbook.refMode ?? 'A1')) {
			if (refMode === undefined) delete workbook.refMode;
			else workbook.refMode = refMode;
			changed = true;
		}
	} else refuse?.('refMode');
	const props = book.get('props');
	if (props !== undefined && !jsonEqual(props, encodeProperties(workbook.properties))) {
		const next = decodeProperties(props, workbook.properties, refuse);
		if (next) {
			workbook.properties = next;
			changed = true;
		} else refuse?.('properties');
	}
	const lock = book.get('lock');
	if (!jsonEqual(lock, encodeLock(workbook))) {
		if (applyLock(workbook, lock)) changed = true;
		else refuse?.('lock');
	}
	return changed;
}
