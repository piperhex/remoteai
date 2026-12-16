import { decodeXmlEntities, parseLiteDocument } from './lite-doc';
import { escapeAttr, escapeText, type LiteAttr, type LiteElement } from './lite-node';
import { sourceOffsets } from './source-offsets';
import { xmlTagAttributes } from './tags';

export type ReplaceXmlValue = (target: LiteAttr | LiteElement, next: string) => void;

interface Edit {
	from: number;
	to: number;
	value: string;
}

/** Offset in raw XML of a UTF-16 position in a decoded value. Literal
 * CR LF counts as one character in both attributes and element text. */
function rawOffset(raw: string, position: number): number {
	let at = 0;
	while (position > 0 && at < raw.length) {
		if (raw[at] === '&') {
			const end = raw.indexOf(';', at + 1);
			const entity = end === -1 ? undefined : decodeXmlEntities(raw.slice(at, end + 1));
			if (!entity) break;
			position -= entity.length;
			at = end + 1;
		} else {
			if (raw[at] === '\r' && raw[at + 1] === '\n') at++;
			at++;
			position--;
		}
	}
	if (position !== 0) throw new Error('Cannot locate the original XML value.');
	return at;
}

/** Preserve unchanged portions of the value, including character references. */
function editValue(raw: string, start: number, before: string, next: string, quote?: string): Edit {
	let left = 0;
	const limit = Math.min(before.length, next.length);
	while (left < limit && before[left] === next[left]) left++;
	if (left && /[\uD800-\uDBFF]/u.test(before[left - 1]!)) left--;
	let tail = 0;
	while (tail < limit - left && before.at(-1 - tail) === next.at(-1 - tail)) tail++;
	if (tail && /[\uDC00-\uDFFF]/u.test(before.at(-tail)!)) tail--;
	const changed = next.slice(left, next.length - tail);
	const encoded = quote ? escapeAttr(changed) : escapeText(changed);
	return {
		from: start + rawOffset(raw, left),
		to: start + rawOffset(raw, before.length - tail),
		value: quote === "'" ? encoded.replace(/'/g, '&apos;') : encoded,
	};
}

/** Patch existing attributes and plain text leaves without reserializing a
 * part. A visitor may revisit earlier text once a split instruction ends.
 * Returning false skips the current element's descendants. */
export function rewriteXmlValues(
	xml: string,
	label: string,
	visit: (node: LiteElement, replace: ReplaceXmlValue) => void | false,
): string | undefined {
	const doc = parseLiteDocument(xml, { label, recordSpans: true });
	const offsets = sourceOffsets(xml, doc.source);
	if (!offsets) throw new Error(`Cannot locate original ${label} markup.`);
	const pending = [doc.documentElement];
	const edits: Edit[] = [];
	const changes = new Map<string, { before: string; value: string }>();
	const replace: ReplaceXmlValue = (target, value) => {
		if (!('nodeType' in target)) {
			if (target.value !== value) changes.set(target.name, { before: target.value, value });
			return;
		}
		const before = target.textContent;
		if (before === value) return;
		const from = offsets.start(target.innerStart!);
		const raw = xml.slice(from, offsets.end(target.innerEnd!));
		if (!raw || raw.includes('<')) throw new Error(`Cannot change mixed ${label} content.`);
		edits.push(editValue(raw, from, before, value));
	};
	while (pending.length) {
		const node = pending.pop()!;
		const descend = visit(node, replace) !== false;
		if (changes.size) {
			const from = offsets.start(node.sourceStart!) + 1 + node.tagName.length;
			const end = offsets.end(node.innerStart!) - 1;
			const raw = xml.slice(from, xml[end - 1] === '/' ? end - 1 : end);
			const parsed = xmlTagAttributes(raw, (name, start, after) => {
				const change = changes.get(name);
				if (!change) return;
				const quote = raw[after - 1]!;
				const open = raw.indexOf(quote, start + name.length);
				if (open < 0 || open >= after - 1)
					throw new Error(`Cannot locate ${label} attribute ${name}.`);
				edits.push(
					editValue(
						raw.slice(open + 1, after - 1),
						from + open + 1,
						change.before,
						change.value,
						quote,
					),
				);
				changes.delete(name);
			});
			if (!parsed || changes.size) throw new Error(`Cannot safely rewrite ${label} attributes.`);
		}
		if (descend) {
			for (let i = node.childNodes.length - 1; i >= 0; i--) {
				const child = node.childNodes[i]!;
				if (typeof child !== 'string') pending.push(child);
			}
		}
	}
	if (!edits.length) return undefined;
	const out: string[] = [];
	let cursor = 0;
	for (const edit of edits.sort((a, b) => a.from - b.from)) {
		if (edit.from < cursor || edit.to < edit.from) throw new Error(`Conflicting ${label} edits.`);
		out.push(xml.slice(cursor, edit.from), edit.value);
		cursor = edit.to;
	}
	out.push(xml.slice(cursor));
	return out.join('');
}
