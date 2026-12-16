import {
	mergeSnapshotValue,
	snapshotEqual,
	type SnapshotResolver,
} from '../../collab/merge-values';
import { formatAddress } from '../address';
import type { Comment } from '../model';
import { mergeSpreadsheetText } from './merge-text';
import { isRecord } from './schema';

function note(entry: unknown) {
	if (
		!isRecord(entry) ||
		entry.threaded ||
		entry.replies ||
		entry.threadedXml ||
		entry.mentions ||
		entry.phonetic
	)
		return;
	const { text, richText, ...properties } = entry;
	return { text, runs: richText, properties };
}

/** Shared by the collaboration entries and the original model's note list.
 * Merging arbitrary text offsets would disconnect mentions or phonetic guides. */
export const mergeNote: SnapshotResolver = (base, local, remote, path, issues) => {
	const before = note(base);
	const left = note(local);
	const right = note(remote);
	if (before && left && right) {
		const result = mergeSpreadsheetText(before, left, right);
		if (result) {
			const props = mergeSnapshotValue(
				before.properties,
				left.properties,
				right.properties,
				path,
				issues,
			);
			if (isRecord(props))
				return {
					value: { ...props, text: result.text, ...(result.runs && { richText: result.runs }) },
				};
		}
	}
	issues.push(`Concurrent changes to the same note or discussion overlap at ${path}.`);
	return { value: undefined };
};

/** The package model keeps the ordered array as well as the shared entries.
 * Keep source-only properties and avoid matching unrelated notes by ordinal. */
export const mergeNotes: SnapshotResolver = (base, local, remote, path, issues) => {
	if (
		!path.startsWith('workbook/sheets/') ||
		!path.endsWith('/properties/comments') ||
		!Array.isArray(base) ||
		!Array.isArray(local) ||
		!Array.isArray(remote)
	)
		return;
	const index = (list: Comment[]) => {
		const map = new Map(list.map((item) => [formatAddress(item.address), item]));
		return list.length === map.size ? map : undefined;
	};
	const before = index(base);
	const left = index(local);
	const right = index(remote);
	if (!before || !left || !right) return;
	const comments: Comment[] = [];
	for (const key of new Set([...before.keys(), ...left.keys(), ...right.keys()])) {
		const original = before.get(key);
		const a = left.get(key);
		const b = right.get(key);
		let value: unknown;
		if (snapshotEqual(a, b) || snapshotEqual(original, b)) value = a;
		else if (snapshotEqual(original, a)) value = b;
		else value = mergeNote(original, a, b, `${path}/${key}`, issues)?.value;
		if (value) comments.push(structuredClone(value) as Comment);
	}
	return { value: comments };
};
