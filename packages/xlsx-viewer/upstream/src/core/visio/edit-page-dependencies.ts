import { attribute, children } from './sheet';
import { editableVisioPageRoots } from './edit-page-roots';
import { executableCellFormula, inertDoubleClickFormula } from './cell-formula';
import { analyzeVisioFormula, type VisioFormulaReference } from './formula';
import { unquotedVisioFormula } from './formula-source';
import { fail } from './package-common';
import type { VisioPackage } from './package';
import { visioGlueTriggerTarget } from './edit-connector-glue';
import { textSizeFormula } from './edit-text-size-formula';
import { recalculateVisioCells } from './edit-recalculate';
import { createVisioRecalculationContext, resolveVisioPage } from './edit-recalculate-context';
import { editMaxCells } from './memory-budget';
import { related } from './parts';
import { pageFormulaContexts } from './edit-page-formulas';

/** Only numeric page dependencies in the recalculation index can be refreshed.
 * Inherited and unplaced formulas still require the original page settings. */
function needsRecalculation(
	roots: ReadonlyMap<string, Element>,
	pagesPart: string,
	context: ReturnType<typeof createVisioRecalculationContext>,
	pagePaths: ReadonlyMap<string, string>,
	pageId: string,
	changed: readonly string[],
	check: () => void,
): boolean {
	let needed = false;
	const keys = new Set(changed.map((name) => name.toLowerCase()));
	const paths = new Map([...pagePaths].map(([id, path]) => [path, id]));
	const jumpDecorationOnly = changed.every((name) =>
		/^(LineJumpCode|LineJumpStyle|PageLineJumpDir[XY]|LineJumpFactor[XY])$/.test(name),
	);
	for (const [path, root] of roots)
		for (const node of [root, ...Array.from(root.getElementsByTagName('*'))]) {
			check();
			const formula = executableCellFormula(attribute(node, 'F'));
			if (!formula) continue;
			const code = unquotedVisioFormula(formula);
			const name = attribute(node, 'N') ?? '';
			if (inertDoubleClickFormula(name, formula)) continue;
			// These exact native connector trigger/routing formulas retained all caches in the
			// owned fixed-page corpus. Broader routing functions are not authorized here.
			const owner = node.parentNode as Element | null,
				container = owner?.parentNode as Element | null;
			const ownerId = attribute(owner ?? undefined, 'ID');
			const connected =
				ownerId &&
				/^[1-9]\d{0,9}$/.test(ownerId) &&
				owner?.localName === 'Shape' &&
				owner.namespaceURI === root.namespaceURI &&
				(!attribute(owner, 'Type') || attribute(owner, 'Type') === 'Shape') &&
				!owner.hasAttribute('Master') &&
				!owner.hasAttribute('MasterShape') &&
				!children(owner, 'Shapes').length &&
				['BeginX', 'BeginY', 'EndX', 'EndY'].every(
					(name) =>
						children(owner, 'Cell').filter((cell) => attribute(cell, 'N') === name).length === 1,
				) &&
				container?.localName === 'Shapes' &&
				container.parentNode === root &&
				children(root, 'Connects').some((connections) =>
					children(connections, 'Connect').some(
						(connection) => attribute(connection, 'FromSheet') === ownerId,
					),
				);
			const nativeGlue =
				paths.has(path) &&
				connected &&
				node.localName === 'Cell' &&
				node.namespaceURI === root.namespaceURI &&
				((/^(BeginX|BeginY|EndX|EndY)$/.test(name) &&
					/^\s*_WALKGLUE\((?:BegTrigger,EndTrigger|EndTrigger,BegTrigger),WalkPreference\)\s*$/i.test(
						code,
					)) ||
					(/^(BegTrigger|EndTrigger)$/.test(name) &&
						/^\s*_XFTRIGGER\(Sheet\.[1-9]\d*!EventXFMod\)\s*$/i.test(code)));
			// Unglued native master instances keep self-transform notifications. Jump
			// decorations do not alter their endpoints or transform caches.
			const nativeJumpTrigger =
				jumpDecorationOnly &&
				paths.has(path) &&
				node.localName === 'Cell' &&
				node.namespaceURI === root.namespaceURI &&
				/^(BegTrigger|EndTrigger)$/.test(name) &&
				owner?.localName === 'Shape' &&
				owner.namespaceURI === root.namespaceURI &&
				container?.localName === 'Shapes' &&
				container.parentNode === root &&
				!!ownerId &&
				visioGlueTriggerTarget(formula) === ownerId;
			// Native connector text controls read only the named local cells/text.
			// Retain them for decoration-only edits; every referenced formula elsewhere
			// in the package still passes this same dependency scan.
			const nativeJumpText =
				jumpDecorationOnly &&
				node.localName === 'Cell' &&
				node.namespaceURI === root.namespaceURI &&
				((/^(TxtPinX|TxtPinY)$/.test(name) &&
					/^\s*SETATREF\(Controls\.TextPosition(?:\.Y)?\)\s*$/i.test(formula)) ||
					!!textSizeFormula(formula) ||
					(name === 'XCon' &&
						/^\s*IF\(OR\(STRSAME\(SHAPETEXT\(TheText\),""\),HideText\),5,0\)\s*$/i.test(formula)));
			if (nativeGlue || nativeJumpTrigger || nativeJumpText) continue;
			let references: readonly VisioFormulaReference[] = [];
			let dynamic = false;
			try {
				const analysis = analyzeVisioFormula(formula, { qualified: true, onStep: check });
				dynamic = analysis.dynamic;
				references = analysis.references;
			} catch {
				check();
				dynamic = true;
			}
			if (dynamic)
				fail(
					'EDIT_UNSUPPORTED_PAGE_SIZE_DEPENDENCY',
					`Dynamic or unknown page-size dependencies cannot be safely refreshed (${path}, ${name}).`,
				);
			let local = paths.get(path);
			if (path === pagesPart) {
				let ancestor: Node | null = node;
				while (ancestor && (ancestor as Element).localName !== 'Page')
					ancestor = ancestor.parentNode;
				local = ancestor ? attribute(ancestor as Element, 'ID') : undefined;
			}
			for (const ref of references) {
				if (!keys.has(ref.cell.toLowerCase()) || ref.sheet === 'doc' || ref.shapeId) continue;
				const target = ref.page === undefined ? local : resolveVisioPage(context, ref.page);
				if (target !== undefined && target !== pageId) continue;
				if (
					!target ||
					!local ||
					!paths.has(path) ||
					node.localName !== 'Cell' ||
					node.namespaceURI !== root.namespaceURI ||
					ref.sheet !== 'page'
				)
					fail(
						'EDIT_UNSUPPORTED_PAGE_SIZE_DEPENDENCY',
						'The page setting is used outside a resolvable page formula.',
					);
				needed = true;
			}
		}
	return needed;
}

/** Inspect before the edit. The returned step reads the new values from the
 * transaction's pages part and only commits pages with changed formula caches. */
export async function preparePageCellChange(
	pkg: VisioPackage,
	pagesPart: string,
	pages: Element,
	pagePaths: ReadonlyMap<string, string>,
	dirty: Map<string, Element>,
	pageId: string,
	changed: readonly string[],
	check: () => void,
): Promise<() => void> {
	if (!changed.length) return () => {};
	const roots = await editableVisioPageRoots(pkg, pagesPart, pages, pagePaths, dirty, check);
	// Include unknown Visio XML metadata, not just canonical sheets and inherited definitions.
	for (const path of pkg.paths())
		if (/^visio\/.*\.xml$/i.test(path) && !roots.has(path)) {
			check();
			roots.set(path, dirty.get(path) ?? (await pkg.readXml(path)));
		}
	const documentPath = (await related(pkg, '', 'document'))!;
	const context = createVisioRecalculationContext(pages, roots.get(documentPath), {
		pagesPath: pagesPart,
		documentPath,
		maxCells: editMaxCells(pkg.maxXmlHeapBytes),
	});
	const needed = needsRecalculation(roots, pagesPart, context, pagePaths, pageId, changed, check);
	return () => {
		if (!needed) return;
		const contents = new Map([...pagePaths].map(([id, path]) => [id, roots.get(path)!]));
		const cells = changed.map((cell) => ({ pageId, shapeId: '', cell }));
		const affected = recalculateVisioCells(contents, cells, {
			context,
			check,
			follow: false,
			pageContext: pageFormulaContexts(pages),
		});
		for (const id of affected) dirty.set(pagePaths.get(id)!, contents.get(id)!);
		if (context.dirtySheets.has('document')) dirty.set(documentPath, roots.get(documentPath)!);
	};
}
