// Formula text helpers for external references (`[1]Sheet1!A1`): which links a formula reads,
// the ranges it asks of each, and rewriting the link index when a link is removed.
import { formatRefSpec, safeTokens } from '../formula/ref-text';
import type { SheetPrefix } from '../formula/ast';
import type { externalNameTarget } from './external-names';
import type { Workbook } from '../model';
import { SourceIndex } from '../read/source-index';

const BOOK_PREFIX = /^('?)\[(\d+)\]/;

/** The link index (one based) an external reference token names, or undefined. */
function bookOf(text: string): number | undefined {
	const match = BOOK_PREFIX.exec(text);
	return match ? Number(match[2]) : undefined;
}

/** Link indexes (one based) a formula reads directly. */
export function linksReadBy(formula: string): number[] {
	if (!formula.includes('[')) return [];
	const found = new Set<number>();
	for (const token of safeTokens(formula) ?? []) {
		if (token.kind !== 'ref' && token.kind !== 'name' && token.kind !== 'func') continue;
		const book = bookOf(token.text);
		if (book !== undefined) found.add(book);
	}
	return [...found];
}

/** One cell range a formula asks of a linked workbook. */
export interface ExternalRequest {
	book: number;
	sheet: string;
	/** The reference text without the sheet prefix, e.g. `$A$1:$A$2`. */
	ref: string;
}

/** The external references of a formula, split into link, sheet and reference text. */
export function requestsOf(
	formula: string,
	resolve?: (prefix: SheetPrefix, name: string) => ReturnType<typeof externalNameTarget>,
): ExternalRequest[] {
	if (!formula.includes('[')) return [];
	const out: ExternalRequest[] = [];
	for (const token of safeTokens(formula) ?? []) {
		if (!token.prefix || token.prefix.book === undefined) continue;
		const book = Number(token.prefix.book);
		if (!Number.isInteger(book)) continue;
		if (token.kind === 'name' && typeof token.value === 'string') {
			const target = resolve?.(token.prefix, token.value);
			if (target) out.push({ book, sheet: target.prefix.sheet, ref: formatRefSpec(target.ref) });
			continue;
		}
		if (token.kind !== 'ref' || !token.ref) continue;
		const bang = token.text.lastIndexOf('!');
		out.push({ book, sheet: token.prefix.sheet, ref: bang >= 0 ? token.text.slice(bang + 1) : '' });
	}
	return out;
}

/**
 * Rewrites link indexes in a formula: `map` returns the new index of a link, or undefined to
 * leave it. Returns the same string when nothing changed.
 */
export function renumberLinks(formula: string, map: (book: number) => number | undefined): string {
	if (!formula.includes('[')) return formula;
	const tokens = safeTokens(formula);
	if (!tokens) return formula;
	let changed = false;
	const out = tokens.map((token) => {
		if (token.kind !== 'ref' && token.kind !== 'name' && token.kind !== 'func') return token.text;
		const match = BOOK_PREFIX.exec(token.text);
		if (!match) return token.text;
		const next = map(Number(match[2]));
		if (next === undefined || next === Number(match[2])) return token.text;
		changed = true;
		return `${match[1]}[${next}]${token.text.slice(match[0].length)}`;
	});
	return changed ? out.join('') : formula;
}

/** The new index of each link after `removed` (one based) is taken out; undefined for it. */
export const afterRemoval =
	(removed: number) =>
	(book: number): number | undefined =>
		book > removed ? book - 1 : undefined;
const CARRIED_PART = /^xl\/(?:charts|tables|pivotCache)\/[^/]+\.xml$/i;
const EXTERNAL_REF = /(?:^|[^A-Za-z0-9_.\])])\[(\d+)\]/g;

/**
 * Parts carried verbatim (charts, tables, PivotTable caches) whose formulas read link `fromBook`
 * (one based) or a later one. Their indexes are not rewritten, so breaking the link would leave
 * them pointing at another link.
 */
export function carriedPartsReading(
	workbook: Workbook,
	fromBook: number,
	handled?: (part: string, xml: string) => boolean,
): string[] {
	const parts = workbook.source?.parts;
	if (!parts) return [];
	const source = new SourceIndex(parts, workbook.source?.archive);
	const out: string[] = [];
	for (const part of source.parts.keys()) {
		if (!CARRIED_PART.test(part)) continue;
		const xml = source.text(part) ?? '';
		if (!xml.includes('[')) continue;
		for (const match of xml.matchAll(EXTERNAL_REF))
			if (Number(match[1]) >= fromBook) {
				if (!handled?.(part, xml)) out.push(part);
				break;
			}
	}
	return out;
}
