import { parseOle2 } from '@christophervr/ole2/ole2-parser-read';
import { ENTRY_TYPE_STREAM, type Ole2DirectoryEntry } from '@christophervr/ole2/ole2-parser-types';
import { sameBytes } from '../opc/diff-packages';

/** [MS-OFFCRYPTO] 1.3.5. A modified document cannot retain the original
 * whole-file signature, even if its storage would be byte-identical. */
const documentSignature = (path: readonly string[]) => /^_(?:xml)?signatures$/i.test(path[0] ?? '');

/** [MS-OSHARED] 2.3.2 places binary Excel project signatures in a VT_BLOB
 * property. Until ole2 exposes individual DocumentSummaryInformation properties,
 * decline any possible BLOB, including unrelated binary metadata. */
export function canReplaceLegacyExcelProject(input: Uint8Array): boolean {
	try {
		const file = parseOle2(input, { strict: true });
		for (const entry of file.entries) {
			const path = entry.path;
			if (!path?.length) continue;
			if (documentSignature(path)) return false;
			if (path.length !== 1 || !/^\u0005?DocumentSummaryInformation$/i.test(entry.name)) continue;
			const bytes = file.getStreamById(entry.id);
			if (!bytes || bytes.length !== entry.size) return false;
			for (let i = 0; i + 3 < bytes.length; i++)
				if (bytes[i] === 0x41 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 0)
					return false;
		}
		return true;
	} catch {
		return false;
	}
}

/** An in-place text edit must leave UTF-16 offsets, field characters, line
 * breaks and object anchors intact. The format codec still decides whether
 * the replacement fits the stored encoding and record allocation. */
export function fitsLegacyText(original: string, replacement: string): boolean {
	if (
		typeof replacement !== 'string' ||
		replacement.length !== original.length ||
		/[\ud800-\udfff]/u.test(replacement)
	)
		return false;
	for (let i = 0; i < original.length; i++) {
		if (
			original[i] !== replacement[i] &&
			/[\u0000-\u001f\u007f\ufffc]/u.test(original[i]! + replacement[i]!)
		)
			return false;
	}
	return true;
}

/** The host's binary editor owns only the specified root streams. Every other stream
 * and storage, including VBA, UserForms and embedded objects, must survive verbatim. */
export function preserveLegacyStorages(
	original: Uint8Array,
	edited: Uint8Array,
	writable: readonly string[],
): void {
	const unsupported = () => new Error('The binary edit would change an unrelated storage.');
	const read = (bytes: Uint8Array) => {
		const file = parseOle2(Uint8Array.from(bytes).buffer);
		const tree = new Map<string, Ole2DirectoryEntry>();
		let remaining = bytes.length;
		for (const entry of file.entries) {
			if (!entry.path?.length) continue;
			if (documentSignature(entry.path)) throw unsupported();
			if (
				entry.path.length === 1 &&
				entry.type === ENTRY_TYPE_STREAM &&
				writable.includes(entry.name.toLowerCase())
			)
				continue;
			const key = JSON.stringify(entry.path);
			if (tree.has(key)) throw unsupported();
			if (entry.type === ENTRY_TYPE_STREAM) {
				remaining -= entry.size;
				if (remaining < 0) throw unsupported();
			}
			tree.set(key, entry);
		}
		return { file, tree };
	};
	const before = read(original);
	const after = read(edited);
	if (before.tree.size !== after.tree.size) throw unsupported();
	for (const [key, source] of before.tree) {
		const target = after.tree.get(key);
		if (
			!target ||
			source.type !== target.type ||
			source.stateBits !== target.stateBits ||
			!sameBytes(source.clsid, target.clsid)
		)
			throw unsupported();
		if (source.type !== ENTRY_TYPE_STREAM) continue;
		const left = before.file.getStreamById(source.id);
		const right = after.file.getStreamById(target.id);
		if (!left || !right || left.length !== source.size || !sameBytes(left, right))
			throw unsupported();
	}
}
