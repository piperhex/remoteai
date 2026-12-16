import {
	mergeSnapshotValue,
	snapshotEqual,
	type SnapshotResolver,
} from '../../collab/merge-values';
import { mergeSpreadsheetText } from './merge-text';
import { mergeNote } from './merge-notes';
import { isRecord, SHEETS } from './schema';

function content({ s: _style, ...entry }: Record<string, unknown>) {
	return entry;
}

function textEntry(entry: Record<string, unknown>) {
	if (entry.t !== 's' || typeof entry.v !== 'string') return;
	if (Object.keys(entry).some((key) => key !== 'v' && key !== 't' && key !== 'r')) return;
	return { text: entry.v, runs: entry.r };
}

/** A formula, its type and value must come from the same edit. Styles can move independently. */
export const mergeCell: SnapshotResolver = (base, local, remote, path, issues) => {
	if (path.startsWith('xlsx:comments/') && /\/[A-Z]+\d+\/d$/u.test(path))
		return mergeNote(base, local, remote, path, issues);
	if (!path.startsWith(SHEETS + '/') || !/\/cells\/[A-Z]+\d+$/u.test(path)) return;
	if (!isRecord(local) || !isRecord(remote)) return;
	const old = isRecord(base) ? base : {};
	const style = mergeSnapshotValue(old.s, local.s, remote.s, path + '/style', issues);
	const b = content(old);
	const l = content(local);
	const r = content(remote);
	let next: Record<string, unknown> | undefined;
	if (snapshotEqual(l, r) || snapshotEqual(b, r)) next = l;
	else if (snapshotEqual(b, l)) next = r;
	else {
		const before = textEntry(b);
		const left = textEntry(l);
		const right = textEntry(r);
		if (before && left && right) {
			const merged = mergeSpreadsheetText(before, left, right);
			if (merged) next = { t: 's', v: merged.text, ...(merged.runs && { r: merged.runs }) };
		}
	}
	if (!next) {
		issues.push(`Concurrent cell edits overlap at ${path}.`);
		return { value: undefined };
	}
	return { value: { ...next, ...(style !== undefined && { s: style }) } };
};
