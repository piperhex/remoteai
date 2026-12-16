import { attribute, children } from './sheet';
import { fail } from './package-common';
import type { VisioPackage } from './package';
import { editableVisioPageRoots } from './edit-page-roots';
import { unquotedVisioFormula } from './formula-source';
import { mapPageQualifiers } from './formula-page-qualifier';
import { shapeDataFormulaSection } from './cell-formula';

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function localCell(node: Element): string | undefined {
	const row = node.parentNode as Element | null;
	const section = row?.parentNode as Element | null;
	if (row?.localName === 'Row' && section?.localName === 'Section') {
		const name = shapeDataFormulaSection(attribute(section, 'N') ?? ''),
			rowName = attribute(row, 'N') ?? attribute(row, 'IX');
		if (!name || !rowName) return undefined;
		return `${name}.${rowName}${attribute(node, 'N') === 'Value' && ['User', 'Prop'].includes(name) ? '' : `.${attribute(node, 'N')}`}`;
	}
	return attribute(node, 'N');
}

/** Native local/universal rename semantics, static page references and direct page-name caches. */
export async function renameVisioPage(
	pkg: VisioPackage,
	pagesPart: string,
	pages: Element,
	pagePaths: ReadonlyMap<string, string>,
	dirty: Map<string, Element>,
	pageId: string,
	name: string,
	check: () => void,
	duplicateContents?: Element,
): Promise<void> {
	const page = children(pages, 'Page').find((node) => attribute(node, 'ID') === pageId);
	if (!page) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	const oldName = attribute(page, 'Name') ?? attribute(page, 'NameU') ?? '';
	if (oldName === name) return;
	const oldUniversal = attribute(page, 'NameU') ?? oldName;
	const customUniversal =
		!duplicateContents && ['1', 'true'].includes(attribute(page, 'IsCustomNameU') ?? '');
	const universal = customUniversal ? oldUniversal : name;
	for (const other of children(pages, 'Page')) {
		if (other === page) continue;
		if (
			['Name', 'NameU'].some((key) => {
				const value = attribute(other, key)?.toLowerCase();
				return value === name.toLowerCase() || value === universal.toLowerCase();
			})
		)
			fail('EDIT_DUPLICATE_PAGE_NAME', 'Page name already exists.');
	}
	// A duplicate starts with its original's name. Only its own references should follow it.
	const roots = duplicateContents
		? new Map([
				[pagesPart, page],
				[pagePaths.get(pageId)!, duplicateContents],
			])
		: await editableVisioPageRoots(pkg, pagesPart, pages, pagePaths, dirty, check);
	const changedCells: { node: Element; cell: string }[] = [];
	const matchesPage = (value: string) =>
		value.toLowerCase() === oldUniversal.toLowerCase() ||
		value.toLowerCase() === oldName.toLowerCase();
	const targetByPath = new Map([...pagePaths].map(([id, path]) => [path, id]));
	for (const [path, root] of roots) {
		let changed = false;
		for (const node of Array.from(root.getElementsByTagName('*'))) {
			check();
			const formula = attribute(node, 'F');
			if (formula) {
				let referencesPage = false;
				const code = unquotedVisioFormula(
					mapPageQualifiers(formula, (value) => {
						if (!matchesPage(value)) return 'Pages[other]!';
						referencesPage = true;
						return 'Pages[target]!';
					}),
				);
				let target = targetByPath.get(path);
				if (path === pagesPart) {
					let ancestor: Node | null = node;
					while (ancestor && (ancestor as Element).localName !== 'Page')
						ancestor = ancestor.parentNode;
					target = ancestor ? attribute(ancestor as Element, 'ID') : undefined;
				}
				const direct =
					/^=?\s*(?:Pages\[(target|other)\]!ThePage!\s*)?PAGENAME\(\s*(0|750)?\s*\)\s*$/i.exec(
						code,
					);
				const isTarget = direct?.[1] !== undefined ? direct[1] === 'target' : target === pageId;
				if (direct && isTarget) {
					if (node.localName !== 'Cell' || node.hasAttribute('E'))
						fail(
							'EDIT_UNSUPPORTED_PAGE_NAME_FORMULA',
							'Page-name cache has an unsupported scope or error.',
						);
					const value = direct[2] === '750' ? universal : name;
					if (attribute(node, 'V') !== value) {
						node.setAttribute('V', value);
						changed = true;
						const cell = localCell(node);
						if (cell) changedCells.push({ node, cell });
					}
				} else if (!direct && /\bPAGENAME\s*\(/i.test(code)) {
					if (target === pageId || !target || referencesPage)
						fail(
							'EDIT_UNSUPPORTED_PAGE_NAME_FORMULA',
							'Complex page-name formula caches cannot be safely refreshed.',
						);
				}
				if (referencesPage) {
					const updated = mapPageQualifiers(formula, (value, raw) => {
						if (!matchesPage(value) || value === universal) return raw;
						const quote = /\[\s*(['"])/.exec(raw)?.[1] ?? (/['"\]]/.test(universal) ? "'" : '');
						const encoded = quote ? universal.replaceAll(quote, quote + quote) : universal;
						return `Pages[${quote}${encoded}${quote}]!`;
					});
					if (updated !== formula) {
						if (/[\r\n]/.test(universal))
							fail(
								'EDIT_UNSUPPORTED_PAGE_REFERENCE',
								'Page name cannot be encoded in a static page reference.',
							);
						node.setAttribute('F', updated);
						changed = true;
					}
				}
			}
			// Literal hyperlink destinations use the local page name, optionally followed by a shape.
			if (node.localName === 'Cell' && attribute(node, 'N') === 'SubAddress') {
				const row = node.parentNode as Element,
					section = row.parentNode as Element;
				const value = attribute(node, 'V') ?? '';
				if (
					attribute(section, 'N') === 'Hyperlink' &&
					(!formula || /^"(?:[^"]|"")*"$/.test(formula)) &&
					(value.toLowerCase() === oldName.toLowerCase() ||
						value.toLowerCase().startsWith(`${oldName.toLowerCase()}/`))
				) {
					const updated = name + value.slice(oldName.length);
					node.setAttribute('V', updated);
					if (formula) node.setAttribute('F', `"${updated.replaceAll('"', '""')}"`);
					changed = true;
				}
			}
		}
		if (changed) dirty.set(path, path === pagesPart ? pages : root);
	}
	// Numeric recalculation cannot safely refresh string-valued dependent formulas yet.
	for (const root of roots.values())
		for (const node of Array.from(root.getElementsByTagName('*'))) {
			check();
			const formula = attribute(node, 'F');
			if (!formula) continue;
			if (
				changedCells.length &&
				/\b(?:INDIRECT|EVALCELL|EVALTEXT|GETREF|REF|SETATREF|SETATREFEXPR|SETATREFEVAL|CALL|RUNADDON)\s*\(/i.test(
					unquotedVisioFormula(formula),
				)
			)
				fail(
					'EDIT_UNSUPPORTED_PAGE_NAME_DEPENDENCY',
					'Dynamic page-name dependencies cannot be safely refreshed.',
				);
			for (const changed of changedCells) {
				if (changed.node === node) continue;
				const reference = new RegExp(
					`(?:^|[^a-z0-9_.])${escape(changed.cell)}(?:$|[^a-z0-9_.])`,
					'i',
				);
				if (reference.test(unquotedVisioFormula(formula)))
					fail(
						'EDIT_UNSUPPORTED_PAGE_NAME_DEPENDENCY',
						'String-valued page-name dependencies cannot be safely refreshed.',
					);
			}
		}
	page.setAttribute('Name', name);
	page.setAttribute('IsCustomName', '1');
	if (!customUniversal) {
		page.setAttribute('NameU', universal);
		page.setAttribute('IsCustomNameU', '1');
	}
	dirty.set(pagesPart, pages);
}
