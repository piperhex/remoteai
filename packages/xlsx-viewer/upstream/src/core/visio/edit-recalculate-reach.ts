import {
	DOCUMENT_PAGE,
	crossPageReads,
	resolveVisioPage,
	type CrossPageReads,
	type VisioRecalculationContext,
} from './edit-recalculate-context';
import type { VisioCellKey } from './edit-recalculate-types';

/**
 * The pages (and the document sheet) a recalculation must index. A page or sheet joins when a
 * formula of it names one already in the set, repeated until nothing joins, so a formula that
 * cannot reach an edited cell never costs a parse. The edited pages and the pages that read the set
 * are indexed in full, and treated alike. Pages that are only read join as `loose`: they supply
 * values and have no reader of the set, so markup elsewhere on them cannot refuse the edit. The scan
 * is textual and linear: no formula is parsed.
 */
export function reachableRoots(
	roots: ReadonlyMap<string, Element>,
	changed: readonly VisioCellKey[],
	context: VisioRecalculationContext | undefined,
	check?: () => void,
): { roots: ReadonlyMap<string, Element>; loose: ReadonlySet<string> } {
	const edited = new Set<string>();
	for (const { pageId } of changed) {
		if (pageId === DOCUMENT_PAGE) edited.add(pageId);
		else if (roots.has(pageId)) edited.add(pageId);
		else for (const id of roots.keys()) edited.add(id);
	}
	// Nodes: every page (content and page sheet) and the document sheet; edges: what each reads.
	const sheetOf = (id: string) =>
		id === DOCUMENT_PAGE ? context?.documentSheet : context?.pageSheets.get(id);
	const readers = new Map<string, Set<string>>();
	const reads = new Map<string, Set<string>>();
	const scan = (id: string, root: Element | undefined) => {
		if (!root) return;
		const found: CrossPageReads | undefined = crossPageReads(
			root,
			check,
			undefined,
			context?.longScan,
		);
		if (!found) return;
		const targets = reads.get(id) ?? new Set<string>();
		for (const name of found.pages) {
			const target = resolveVisioPage(context, name);
			if (target && target !== id) targets.add(target);
		}
		if (found.document && context?.documentSheet && id !== DOCUMENT_PAGE)
			targets.add(DOCUMENT_PAGE);
		if (targets.size) reads.set(id, targets);
	};
	for (const [id, root] of roots) {
		scan(id, root);
		// A page sheet's own formulas are read like the page's (they live in the pages part).
		scan(id, sheetOf(id));
	}
	scan(DOCUMENT_PAGE, sheetOf(DOCUMENT_PAGE));
	for (const [reader, targets] of reads)
		for (const target of targets) {
			const set = readers.get(target) ?? new Set<string>();
			set.add(reader);
			readers.set(target, set);
		}
	const scope = new Set(edited);
	const queue = [...scope];
	for (let i = 0; i < queue.length; i++) {
		check?.();
		for (const reader of readers.get(queue[i]!) ?? [])
			if (!scope.has(reader)) {
				scope.add(reader);
				queue.push(reader);
			}
	}
	const loose = new Set<string>();
	for (const id of [...scope])
		for (const target of reads.get(id) ?? [])
			if (!scope.has(target)) {
				scope.add(target);
				loose.add(target);
			}
	const result = new Map<string, Element>();
	for (const id of scope) {
		const root = id === DOCUMENT_PAGE ? context?.documentSheet : roots.get(id);
		if (root) result.set(id, root);
	}
	const unchanged = result.size === roots.size && !result.has(DOCUMENT_PAGE);
	return { roots: unchanged ? roots : result, loose };
}
