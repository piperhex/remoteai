import { executableCellFormula } from './cell-formula';
import { isConnectedGlueCell } from './edit-connector-glue';
import type { InstanceCacheWrite } from './edit-instance-recalculate';
import type { InstanceScope } from './edit-instance-scope';
import { effectiveFormula } from './edit-instance-sheet';
import { analyzeVisioFormula } from './formula';
import { fail } from './package-common';
import { attribute } from './sheet';
import { isRelationshipsOnly } from './container-relationships';
import {
	MAX_FORMULA,
	longFormulaReads,
	resolveVisioPage,
	visioRecalculationContext,
} from './edit-recalculate-context';
import { readPageQualifier } from './formula-page-qualifier';

/**
 * Formulas on other pages (their shapes, page sheets) and on the document sheet that read a cell
 * this edit changes through `Pages[name]!Sheet.N!cell`. They are not recalculated by these edits,
 * so they are refused. `changed` is keyed by shape ID, as for `assertNoPageDependents`.
 */
export function assertNoCrossPageReaders(
	roots: ReadonlyMap<string, Element>,
	pageId: string,
	changed: ReadonlyMap<string, ReadonlySet<string>>,
	check: () => void,
): void {
	const context = visioRecalculationContext(roots);
	if (!context) return;
	const sources: Element[] = [];
	for (const [id, root] of roots) if (id !== pageId) sources.push(root);
	for (const [id, sheet] of context.pageSheets) if (id !== pageId) sources.push(sheet);
	if (context.documentSheet) sources.push(context.documentSheet);
	const refuse = (): never =>
		fail(
			'EDIT_UNSUPPORTED_DEPENDENCY',
			'A formula on another page or sheet reads this shape; it cannot be recalculated here.',
		);
	for (const root of sources)
		for (const node of [root, ...Array.from(root.getElementsByTagName('*'))]) {
			check();
			const formula = node.getAttribute('F');
			if (!formula || formula.length < 7) continue;
			if (formula.length > MAX_FORMULA) {
				const reads = longFormulaReads(formula, context.longScan);
				for (const name of reads?.pages ?? [])
					if (resolveVisioPage(context, name) === pageId) refuse();
				continue;
			}
			for (const match of formula.matchAll(/pages/gi)) {
				const qualifier = readPageQualifier(formula, match.index);
				if (!qualifier || resolveVisioPage(context, qualifier.name) !== pageId) continue;
				const read = /^sheet\.(\d+)\s*!\s*([A-Za-z_][\w.]*)?/i.exec(
					formula.slice(qualifier.end, qualifier.end + 300),
				);
				if (!read || !changed.has(read[1]!)) continue;
				// A cell name that is missing or cut off by a quote is computed (INDIRECT, string
				// joins): any changed cell of the shape may be the one read.
				const cut = !read[2] || /^["']/.test(formula.slice(qualifier.end + read[0].length));
				if (cut || changed.get(read[1]!)!.has(read[2]!.toLowerCase())) refuse();
			}
		}
}

/** The page sheet of a page and the document sheet: formulas outside the page contents that read them. */
export function storedSheetsOf(roots: ReadonlyMap<string, Element>, pageId: string): Element[] {
	const context = visioRecalculationContext(roots);
	return [context?.pageSheets.get(pageId), context?.documentSheet].filter(
		(node): node is Element => node !== undefined,
	);
}

/**
 * Formulas of other shapes on the page that read the cells this edit changes are not
 * recalculated. `changed` is keyed by page shape ID: the instance and, in a group, its sub-shapes.
 */
export function assertNoPageDependents(
	root: Element,
	instance: Element,
	changed: ReadonlyMap<string, ReadonlySet<string>>,
	check: () => void,
	/** The page sheet and document sheet formulas, which sit outside the page and read it as well. */
	sheets: readonly Element[] = [],
): void {
	// The instance's own cells were recalculated with it.
	const own = new Set<Element>(Array.from(instance.getElementsByTagName('*')));
	const nodes = [
		...Array.from(root.getElementsByTagName('*')),
		...sheets.flatMap((sheet) => [sheet, ...Array.from(sheet.getElementsByTagName('*'))]),
	];
	const glueMemo = new WeakMap<Element, ReadonlySet<string>>();
	for (const node of nodes) {
		check();
		if (own.has(node)) continue;
		const source = executableCellFormula(attribute(node, 'F'));
		if (!source || !source.includes('!') || isConnectedGlueCell(node, source, glueMemo)) continue;
		// A container's member list reads none of its members' cells.
		if (attribute(node, 'N') === 'Relationships' && isRelationshipsOnly(source)) continue;
		if (![...source.matchAll(/\bSheet\.(\d+)!/gi)].some((match) => changed.has(match[1]!)))
			continue;
		let reads: boolean;
		try {
			const analysis = analyzeVisioFormula(source);
			reads =
				analysis.dynamic ||
				analysis.references.some(
					(ref) =>
						ref.shapeId !== undefined && !!changed.get(ref.shapeId)?.has(ref.cell.toLowerCase()),
				);
		} catch {
			reads = true;
		}
		if (reads)
			fail(
				'EDIT_UNSUPPORTED_DEPENDENCY',
				'Another shape computes its cells from this stencil shape; they cannot be recalculated.',
			);
	}
}

/**
 * A sub-shape that keeps a size or a place of its own, with no formula tying it to the group, is
 * scaled by Visio when the group is resized. That scaling is not reproduced here.
 */
export function assertPartsFollow(scope: InstanceScope): void {
	for (const sheet of scope.sheets.slice(1))
		for (const name of ['pinx', 'piny', 'width', 'height']) {
			const cell = sheet.byName.get(name);
			if (!cell || !effectiveFormula(cell))
				fail(
					'UNSUPPORTED_INSTANCE_EDIT',
					'A part of this stencil shape keeps its own size; it cannot be resized with the shape yet.',
				);
		}
}

/**
 * As Visio: a refreshed length whose master cell is tagged as a drawing length, or (outside the
 * data sections, where a bare number may be anything) not tagged at all, is tagged inches.
 */
export function inchTagged(write: InstanceCacheWrite): boolean {
	if (!write.length || write.cell.local) return false;
	const unit = attribute(write.cell.inherited, 'U');
	return (
		unit === 'DL' ||
		(unit === undefined &&
			!['User', 'Scratch', 'Property', 'Actions'].includes(write.cell.section?.name ?? ''))
	);
}
