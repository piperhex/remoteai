import { snapshotEqual } from '../../collab/merge-values';
import { mergeTextThreeWay } from '../../text/merge-three-way';
import type { RichTextRun } from '../model';
import { decodeRuns } from './codec';

interface Entry {
	text: unknown;
	runs: unknown;
}

/** A formatting boundary can move independently of the characters. Accept
 * only when each run has a counterpart, and the per-run result spells the
 * same text as the whole-string merge. Never flatten runs on a conflict. */
export function mergeSpreadsheetText(
	base: Entry,
	local: Entry,
	remote: Entry,
): { text: string; runs?: RichTextRun[] } | undefined {
	if (
		typeof base.text !== 'string' ||
		typeof local.text !== 'string' ||
		typeof remote.text !== 'string'
	)
		return;
	const options = { rejectInsertionTies: true };
	const whole = mergeTextThreeWay(base.text, local.text, remote.text, options);
	if (whole.status !== 'merged' || whole.text.length > 32_767) return;
	if (base.runs === undefined && local.runs === undefined && remote.runs === undefined)
		return { text: whole.text };
	const read = ({ text, runs }: Entry) => {
		if (typeof text !== 'string') return;
		const result = decodeRuns(runs, text);
		return result && snapshotEqual(result, runs) ? result : undefined;
	};
	const before = read(base);
	const left = read(local);
	const right = read(remote);
	if (!before || !left || !right || before.length !== left.length || before.length !== right.length)
		return;
	const runs: RichTextRun[] = [];
	for (const [i, old] of before.entries()) {
		const a = left[i]!;
		const b = right[i]!;
		const merged = mergeTextThreeWay(old.text, a.text, b.text, options);
		if (merged.status !== 'merged') return;
		const sameLeft = snapshotEqual(old.font, a.font);
		if (!sameLeft && !snapshotEqual(old.font, b.font) && !snapshotEqual(a.font, b.font)) return;
		const font = sameLeft ? b.font : a.font;
		runs.push({ text: merged.text, ...(font && { font: structuredClone(font) }) });
	}
	if (runs.map((r) => r.text).join('') !== whole.text) return;
	return { text: whole.text, runs };
}
