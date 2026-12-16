import type { VisioPackage } from './package';
import { fail } from './package-common';
import { indexedPart, related, visioXml } from './parts';
import { attribute, children } from './sheet';
import { unquotedVisioFormula } from './formula-source';
import { mapPageQualifiers } from './formula-page-qualifier';
import { executableCellFormula } from './cell-formula';

/** Sheet numbers are local to a page. A reference on another page can bind to this one
 * only through its page qualifier. Include PageSheet formulas as well as shape formulas. */
export async function referencedShapeIds(
	pkg: VisioPackage,
	pageId: string,
	check: () => void,
	roots?: ReadonlyMap<string, Element>,
): Promise<Set<string>> {
	const document = (await related(pkg, '', 'document'))!;
	const path = (await related(pkg, document, 'pages'))!;
	const pages = children(await visioXml(pkg, path, 'Pages'), 'Page');
	const target = pages.find((page) => attribute(page, 'ID') === pageId);
	if (!target) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	const names = new Set([
		attribute(target, 'Name')?.toLowerCase(),
		attribute(target, 'NameU')?.toLowerCase(),
	]);
	const ids = new Set<string>();
	function collect(root: Element, local: boolean) {
		for (const node of Array.from(root.getElementsByTagName('*'))) {
			check();
			const formula = executableCellFormula(attribute(node, 'F'));
			if (!formula?.includes('!')) continue;
			const syntax = unquotedVisioFormula(
				mapPageQualifiers(formula, (name) =>
					names.has(name.toLowerCase()) ? 'Pages[1]!' : 'Pages[0]!',
				),
			);
			for (const match of syntax.matchAll(/\b(?:Pages\[([01])\]!)?Sheet\.(\d+)\s*!/gi)) {
				if (match[1] ? match[1] === '1' : local) ids.add(String(Number(match[2])));
			}
		}
	}
	for (const page of pages) {
		check();
		const id = attribute(page, 'ID')!;
		collect(page, id === pageId);
		const root =
			roots?.get(id) ??
			(await visioXml(pkg, await indexedPart(pkg, path, page, 'page'), 'PageContents'));
		collect(root, id === pageId);
	}
	collect(await visioXml(pkg, document, 'VisioDocument'), false);
	return ids;
}

export async function assertShapeIdUnreferenced(
	pkg: VisioPackage,
	pageId: string,
	shapeId: string,
	check: () => void,
): Promise<void> {
	if ((await referencedShapeIds(pkg, pageId, check)).has(shapeId))
		fail('INVALID_SHAPE_ID', 'An existing formula already refers to the new shape ID.');
}
