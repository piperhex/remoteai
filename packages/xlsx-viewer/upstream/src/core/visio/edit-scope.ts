import { geometryChangedCells, type VisioGeometryEdit } from './edit-commands';
import type { VisioPackage } from './package';
import { analyzeVisioFormula, visioFormulaCachedValue } from './formula';
import { fail } from './package-common';
import { forEachDescendantNS } from '../xml/index';
import { VISIO_NS, VISIO_LEGACY_NS, attribute, children } from './sheet';
import { createVisioDependencyQuery } from './edit-recalculate';
import { isRecalculatedSheetCell } from './edit-sheet-formula';
import {
	executableCellFormula,
	inertDoubleClickFormula,
	shapeDataFormulaSection,
} from './cell-formula';
import { assertVisioMasterIndependence } from './edit-master-scope';
import { emptyMasterMoveProof, type MasterMoveProof } from './edit-master-move';
import { applyShapeCreationStyles } from './edit-shape-create';

const admitted = (node: Element) =>
	node.namespaceURI === VISIO_NS || node.namespaceURI === VISIO_LEGACY_NS;
const SYNTHETIC_DEFAULTS = new Set([
	'locpinx',
	'locpiny',
	'txtwidth',
	'txtheight',
	'txtpinx',
	'txtpiny',
	'txtlocpinx',
	'txtlocpiny',
]);
function cells(sheet: Element): Map<string, Element> {
	const result = new Map<string, Element>();
	const add = (name: string, node: Element) => {
		const key = name.toLowerCase();
		if (result.has(key))
			fail('EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY', 'Ambiguous inherited style cell.');
		result.set(key, node);
	};
	for (let cur = sheet.firstChild; cur; cur = cur.nextSibling) {
		if (cur.nodeType !== 1) continue;
		const el = cur as Element;
		if (!admitted(el)) continue;
		if (el.localName === 'Cell') {
			add(attribute(el, 'N') ?? '', el);
		} else if (el.localName === 'Section') {
			const name = shapeDataFormulaSection(attribute(el, 'N') ?? '');
			const prefix =
				name === 'Geometry' ? `Geometry${Number(attribute(el, 'IX') ?? '0') + 1}` : name;
			const isGeometry = name === 'Geometry';
			const isNamedValue = name === 'User' || name === 'Prop';
			for (let sCur = el.firstChild; sCur; sCur = sCur.nextSibling) {
				if (sCur.nodeType !== 1) continue;
				const sEl = sCur as Element;
				if (!admitted(sEl)) continue;
				if (sEl.localName === 'Cell') {
					add(`${prefix}.${attribute(sEl, 'N') ?? ''}`, sEl);
				} else if (sEl.localName === 'Row') {
					const ix = attribute(sEl, 'IX') ?? '0';
					const rowName = attribute(sEl, 'N') ?? ix;
					for (let rCur = sEl.firstChild; rCur; rCur = rCur.nextSibling) {
						if (rCur.nodeType !== 1) continue;
						const rEl = rCur as Element;
						if (!admitted(rEl) || rEl.localName !== 'Cell') continue;
						const n = attribute(rEl, 'N') ?? '';
						add(
							isGeometry
								? `${prefix}.${n}${ix}`
								: n === 'Value' && isNamedValue
									? `${prefix}.${rowName}`
									: `${prefix}.${rowName}.${n}`,
							rEl,
						);
					}
				}
			}
		}
	}
	return result;
}
/**
 * The descendants of `root` that are `Shape` elements of its namespace, in document order:
 * what `getElementsByTagNameNS` returns, without building a live list per page.
 */
function descendantShapes(root: Element): Element[] {
	const found: Element[] = [];
	forEachDescendantNS(
		root,
		(el) => el.localName === 'Shape' && el.namespaceURI === root.namespaceURI,
		(el) => found.push(el),
	);
	return found;
}
function hasMasterShape(root: Element): boolean {
	const stack: Element[] = [root];
	while (stack.length) {
		const el = stack.pop()!;
		for (let cur = el.firstChild; cur; cur = cur.nextSibling) {
			if (cur.nodeType !== 1) continue;
			const child = cur as Element;
			const local = child.localName;
			if (local === 'Cell' || local === 'Row' || local === 'Text') continue;
			if (local === 'Shape' && admitted(child) && child.hasAttribute('Master')) return true;
			stack.push(child);
		}
	}
	return false;
}
/** Separate master and page ShapeSheet ID namespaces; refuse unsupported affected metadata and inheritance. */
export async function assertGeometryPackageScope(
	pkg: VisioPackage,
	pagePaths: ReadonlySet<string>,
	commands: readonly VisioGeometryEdit[],
	check: () => void,
	roots: ReadonlyMap<string, Element>,
): Promise<MasterMoveProof> {
	const changed = commands.flatMap((command) =>
		geometryChangedCells(command).map((cell) => ({
			pageId: command.pageId,
			shapeId: command.shapeId,
			cell,
		})),
	);
	// A group resize also changes its members, even on the first resize before parent-scaling
	// formulas exist. Package/style dependencies must see those implicit writes too. This set
	// only enables read-only dependency discovery here; the writer proves its own local tree.
	const groupResizeShapes = new Set<Element>();
	const groupResizePages = new Set<string>();
	for (const command of commands) {
		if (command.type !== 'resize-shape' || !command.anchor) continue;
		const group = children(children(roots.get(command.pageId), 'Shapes')[0], 'Shape').find(
			(shape) =>
				attribute(shape, 'ID') === command.shapeId &&
				attribute(shape, 'Type') === 'Group' &&
				!shape.hasAttribute('Master'),
		);
		if (!group) continue;
		groupResizePages.add(command.pageId);
		groupResizeShapes.add(group);
		for (const member of descendantShapes(group)) {
			check();
			groupResizeShapes.add(member);
			for (const cell of ['PinX', 'PinY', 'Width', 'Height', 'LocPinX', 'LocPinY'])
				changed.push({ pageId: command.pageId, shapeId: attribute(member, 'ID')!, cell });
		}
	}
	const deleting = commands.filter((command) => command.type === 'delete-shape');
	const changedSet = new Set(
		changed.map((target) => `${target.pageId}\0${target.shapeId}\0${target.cell.toLowerCase()}`),
	);
	const deletingSet = new Set(deleting.map((target) => `${target.pageId}\0${target.shapeId}`));
	const rootPageIds = [...roots.keys()];
	let query: ReturnType<typeof createVisioDependencyQuery> | undefined;
	const hasMasterInstances = [...roots.values()].some(hasMasterShape);
	const dependencyCache = new Map<string, boolean>();
	const depends = (pageId: string, shapeId: string, cell: string) => {
		const key = `${pageId}\0${shapeId}\0${cell.toLowerCase()}`;
		let result = dependencyCache.get(key);
		if (result === undefined) {
			query ??= createVisioDependencyQuery(roots, { check, groupResizeShapes });
			result = query({ pageId, shapeId, cell }, changed);
			dependencyCache.set(key, result);
		}
		return result;
	};
	const affected = (shapeId: string, cell: string, pageId?: string) => {
		const cellLower = cell.toLowerCase();
		if (pageId !== undefined) {
			return (
				changedSet.has(`${pageId}\0${shapeId}\0${cellLower}`) ||
				deletingSet.has(`${pageId}\0${shapeId}`) ||
				depends(pageId, shapeId, cell)
			);
		}
		for (const page of rootPageIds) {
			if (
				changedSet.has(`${page}\0${shapeId}\0${cellLower}`) ||
				deletingSet.has(`${page}\0${shapeId}`) ||
				depends(page, shapeId, cell)
			)
				return true;
		}
		return false;
	};
	const inspectFormula = (node: Element, path: string, pageId?: string, localShapeId?: string) => {
		const source = executableCellFormula(attribute(node, 'F'));
		if (!source) return;
		// These literal event handlers execute on double click, not geometry recalculation.
		if (inertDoubleClickFormula(attribute(node, 'N') ?? '', source)) return;
		let analysis: ReturnType<typeof analyzeVisioFormula>;
		try {
			analysis = analyzeVisioFormula(source);
		} catch (error) {
			fail(
				'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY',
				`Cannot analyze formula in ${path}: ${error instanceof Error ? error.message : 'unsupported formula'}`,
			);
		}
		if (
			analysis.dynamic ||
			analysis.references.some((ref) => {
				const shapeId = ref.shapeId ?? localShapeId;
				return shapeId !== undefined && affected(shapeId, ref.cell, pageId);
			})
		)
			fail(
				'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY',
				`Formula in ${path}, cell ${attribute(node, 'N') ?? node.localName} has affected or unknown dependencies outside editable page cells.`,
			);
	};
	let documentRoot: Element | undefined;
	for (const path of pkg.paths()) {
		if (!/^visio\/.*\.xml$/i.test(path) || pagePaths.has(path)) continue;
		// Active masters are checked below with their effective instance and template scopes.
		// Unused definitions remain untouched and cannot influence page geometry caches.
		if (/^visio\/masters\//i.test(path)) continue;
		const root = await pkg.readXml(path);
		const masterScope =
			/^visio\/masters\//i.test(path) ||
			(admitted(root) && ['MasterContents', 'Masters'].includes(root.localName));
		if (masterScope) continue;
		if (admitted(root) && root.localName === 'VisioDocument') {
			if (documentRoot)
				fail('EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY', 'Multiple document scopes are ambiguous.');
			documentRoot = root;
		}
		const pending: { node: Element; pageId?: string; style: boolean }[] = [
			{ node: root, style: false },
		];
		while (pending.length) {
			check();
			const item = pending.pop()!,
				node = item.node;
			const pageId =
				admitted(node) && node.localName === 'Page' && root.localName === 'Pages'
					? attribute(node, 'ID')
					: item.pageId;
			const style = item.style || (admitted(node) && node.localName === 'StyleSheets');
			if (
				pageId &&
				groupResizePages.has(pageId) &&
				node.localName === 'Cell' &&
				attribute(node, 'N')?.toLowerCase() === 'resizemode' &&
				node.parentNode?.nodeName.endsWith('PageSheet') &&
				(node.hasAttribute('E') ||
					visioFormulaCachedValue('0', attribute(node, 'U')).unit !== 'scalar' ||
					executableCellFormula(attribute(node, 'F')) ||
					attribute(node, 'F') === 'Inh' ||
					!['0', '2'].includes(attribute(node, 'V') ?? ''))
			)
				fail(
					'UNSUPPORTED_GEOMETRY_EDIT',
					'Nondefault page-level ResizeMode is not supported for group resizing.',
				);
			// Styles need instance context and local override analysis below.
			if (admitted(node) && !style) {
				// A named value of a page or document sheet is recalculated by the edit itself, unless
				// a shape is deleted (nothing then keeps the formula valid).
				if (deleting.length || !isRecalculatedSheetCell(node, root))
					inspectFormula(node, path, pageId);
				if (
					deleting.some(
						(target) =>
							(pageId === undefined || target.pageId === pageId) &&
							['FromSheet', 'ToSheet', 'ShapeID', 'SheetID'].some(
								(name) => attribute(node, name) === target.shapeId,
							),
					)
				)
					fail('EDIT_REFERENCED_DELETE', 'Scoped metadata references the deleted shape.');
			}
			for (const child of Array.from(node.childNodes))
				if (child.nodeType === 1)
					pending.push({
						node: child as Element,
						style,
						...(pageId === undefined ? {} : { pageId }),
					});
		}
	}
	let movePins = emptyMasterMoveProof();
	if (hasMasterInstances) {
		for (const command of commands) {
			const root = roots.get(command.pageId);
			if (!root) continue;
			const target = descendantShapes(root).find(
				(shape) => attribute(shape, 'ID') === command.shapeId,
			);
			if (target?.hasAttribute('MasterShape') && !target.hasAttribute('Master'))
				fail('UNSUPPORTED_GEOMETRY_EDIT', 'Editing master-linked shapes is unsupported.');
			if (
				target?.hasAttribute('Master') &&
				(command.type !== 'move-shape' ||
					!['PinX', 'PinY'].every((name) =>
						children(target, 'Cell').some((node) => attribute(node, 'N') === name),
					))
			)
				fail('UNSUPPORTED_GEOMETRY_EDIT', 'Master moves require explicit local rotation pins.');
		}
		movePins = await assertVisioMasterIndependence(pkg, roots, commands, check);
	}
	if (!documentRoot) return movePins;
	const styles = new Map<string, Element>();
	for (const container of children(documentRoot, 'StyleSheets'))
		for (const style of children(container, 'StyleSheet')) {
			const id = attribute(style, 'ID');
			if (!id || styles.has(id))
				fail('EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY', 'Style IDs must be unique.');
			styles.set(id, style);
		}
	const styleCache = new Map<string, Map<string, Element>>();
	const documentSheet = children(documentRoot, 'DocumentSheet')[0];
	const inherited = (
		id: string,
		category: string,
		seen = new Set<string>(),
	): Map<string, Element> => {
		check();
		const cacheKey = `${category}:${id}`;
		const cached = styleCache.get(cacheKey);
		if (cached) return cached;
		if (seen.has(id) || seen.size >= 64)
			fail('EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY', 'Style ancestry is cyclic or too deep.');
		const style = styles.get(id);
		if (!style)
			fail('EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY', 'Selected style ancestry cannot be resolved.');
		seen.add(id);
		const parent = attribute(style, category);
		const result =
			parent !== undefined && parent !== id
				? new Map(inherited(parent, category, seen))
				: new Map<string, Element>();
		for (const [name, node] of cells(style))
			if (attribute(node, 'F') !== 'Inh') result.set(name, node);
		styleCache.set(cacheKey, result);
		return result;
	};
	interface StyleEntry {
		name: string;
		node: Element;
		synthetic: boolean;
		analysis: ReturnType<typeof analyzeVisioFormula> | null;
		error?: string;
	}
	const styleEntriesCache = new Map<string, StyleEntry[]>();
	interface StyleNodeAnalysis {
		analysis: ReturnType<typeof analyzeVisioFormula> | null;
		error?: string;
	}
	const styleNodeCache = new Map<Element, StyleNodeAnalysis>();
	const inspectStyleNode = (node: Element): StyleNodeAnalysis => {
		const cached = styleNodeCache.get(node);
		if (cached) return cached;
		const source = executableCellFormula(attribute(node, 'F'));
		if (!source || inertDoubleClickFormula(attribute(node, 'N') ?? '', source)) {
			const entry: StyleNodeAnalysis = { analysis: null };
			styleNodeCache.set(node, entry);
			return entry;
		}
		try {
			const entry: StyleNodeAnalysis = { analysis: analyzeVisioFormula(source) };
			styleNodeCache.set(node, entry);
			return entry;
		} catch (error) {
			const entry: StyleNodeAnalysis = {
				analysis: null,
				error: error instanceof Error ? error.message : 'unsupported formula',
			};
			styleNodeCache.set(node, entry);
			return entry;
		}
	};
	const relevantInherited = (id: string, category: string): StyleEntry[] => {
		const cacheKey = `${category}:${id}`;
		const cached = styleEntriesCache.get(cacheKey);
		if (cached) return cached;
		const entries: StyleEntry[] = [];
		for (const [name, node] of inherited(id, category)) {
			const synthetic = SYNTHETIC_DEFAULTS.has(name);
			const inspected = inspectStyleNode(node);
			if (
				synthetic ||
				inspected.error !== undefined ||
				(inspected.analysis !== null &&
					(inspected.analysis.dynamic || inspected.analysis.references.length > 0))
			) {
				entries.push({
					name,
					node,
					synthetic,
					analysis: inspected.analysis,
					...(inspected.error !== undefined ? { error: inspected.error } : {}),
				});
			}
		}
		styleEntriesCache.set(cacheKey, entries);
		return entries;
	};
	const defaultStyleByCategory = new Map<string, string | undefined>();
	for (const category of ['FillStyle', 'LineStyle', 'TextStyle']) {
		defaultStyleByCategory.set(
			category,
			attribute(documentSheet, category) ?? (styles.has('0') ? '0' : undefined),
		);
	}
	for (const [pageId, root] of roots) {
		const shapes = descendantShapes(root);
		const shapeIds = new Set(shapes.map((shape) => attribute(shape, 'ID')));
		for (const command of commands)
			if (
				(command.type === 'create-rectangle' ||
					command.type === 'create-ellipse' ||
					command.type === 'create-text-box' ||
					command.type === 'create-line' ||
					command.type === 'create-path') &&
				command.pageId === pageId &&
				!shapeIds.has(command.shapeId)
			) {
				// Detached admission context only: planned shapes share their native drawing defaults.
				const shape = root.ownerDocument!.createElementNS(root.namespaceURI, 'Shape');
				shape.setAttribute('ID', command.shapeId);
				applyShapeCreationStyles(shape, documentRoot);
				if (command.type === 'create-text-box')
					for (const name of ['LinePattern', 'FillPattern']) {
						const node = root.ownerDocument!.createElementNS(root.namespaceURI, 'Cell');
						node.setAttribute('N', name);
						node.setAttribute('V', '0');
						shape.appendChild(node);
					}
				for (const name of ['PinX', 'PinY', 'Width', 'Height', 'LocPinX', 'LocPinY', 'Angle']) {
					const node = root.ownerDocument!.createElementNS(root.namespaceURI, 'Cell');
					node.setAttribute('N', name);
					shape.appendChild(node);
				}
				shapes.push(shape);
				shapeIds.add(command.shapeId);
			}
		for (const shape of shapes) {
			check();
			const shapeId = attribute(shape, 'ID');
			if (!shapeId) continue;
			// Effective formulas owned solely by a removed instance disappear with that instance.
			// Other instances and package metadata still undergo reference checks.
			if (deletingSet.has(`${pageId}\0${shapeId}`)) continue;
			const local = cells(shape);
			for (const category of ['FillStyle', 'LineStyle', 'TextStyle']) {
				const styleId = attribute(shape, category) ?? defaultStyleByCategory.get(category);
				if (styleId === undefined) continue;
				const entries = relevantInherited(styleId, category);
				if (!entries.length) continue;
				for (const entry of entries) {
					const override = local.get(entry.name);
					if (override && attribute(override, 'F') !== 'Inh') continue;
					// The page graph supplies defaults only for truly absent effective cells.
					// An inherited cache must not be replaced by a synthetic dimension formula.
					if (entry.synthetic && depends(pageId, shapeId, entry.name))
						fail(
							'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY',
							'Affected inherited style cells cannot use synthetic page defaults.',
						);
					if (entry.error !== undefined)
						fail(
							'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY',
							`Cannot analyze formula in inherited ${category} ${styleId}: ${entry.error}`,
						);
					if (entry.analysis) {
						if (
							entry.analysis.dynamic ||
							entry.analysis.references.some((ref) => {
								const refShapeId = ref.shapeId ?? shapeId;
								return refShapeId !== undefined && affected(refShapeId, ref.cell, pageId);
							})
						)
							fail(
								'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY',
								`Formula in inherited ${category} ${styleId}, cell ${attribute(entry.node, 'N') ?? entry.node.localName} has affected or unknown dependencies outside editable page cells.`,
							);
					}
				}
			}
		}
	}
	return movePins;
}
