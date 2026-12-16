import {
	effectiveFormula,
	effectiveNode,
	instanceSheet,
	type InstanceCell,
} from './edit-instance-sheet';
import { cellUnit, key, parseKey, type IndexedCell } from './edit-recalculate-types';
import { stencilTemplate } from './edit-stencil-connector';
import { analyzeVisioFormula, parseVisioFormula } from './formula';
import { fail } from './package-common';
import { attribute } from './sheet';

interface Owner {
	shape: Element;
	template: Element;
	inputs?: Map<string, InstanceCell | null>;
	localKeys?: Map<Element, string>;
}

interface InheritedInputs {
	owners: Map<string, Owner>;
	limit: number;
	used: number;
}

// Each index lasts for one evaluation. Re-indexing after an edit must pick
// up new local overrides, even if the page element itself was reused.
const inherited = new WeakMap<ReadonlyMap<string, IndexedCell>, InheritedInputs>();

export function registerInheritedInputs(
	cells: ReadonlyMap<string, IndexedCell>,
	prefix: string,
	shape: Element,
	limit: number,
): void {
	const template = stencilTemplate(shape);
	if (!template || !shape.hasAttribute('Master') || shape.hasAttribute('MasterShape')) return;
	let index = inherited.get(cells);
	if (!index) {
		index = { owners: new Map(), used: 0, limit };
		inherited.set(cells, index);
	}
	index.owners.set(prefix, { shape, template });
}

/** Resolve a requested input only. Never place master XML in the mutable
 * dependency graph or use the master's cached result of an instance formula. */
export function inheritedInput(
	cells: ReadonlyMap<string, IndexedCell>,
	id: string,
	local: IndexedCell | undefined,
	check?: () => void,
): IndexedCell | string | undefined {
	const index = inherited.get(cells);
	if (!index || (local?.node && attribute(local.node, 'F') !== 'Inh')) return;
	const [pageId, shapeId, name] = parseKey(id);
	const owner = index.owners.get(`${pageId}\0${shapeId}\0`);
	if (!owner) return;
	if (!owner.inputs) {
		check?.();
		const sheet = instanceSheet(owner.shape, owner.template, { group: true });
		const inputs = new Map<string, InstanceCell | null>();
		for (const cell of sheet.cells) {
			check?.();
			if (++index.used + cells.size > index.limit)
				fail('LIMIT_FORMULA_CELLS', 'Inherited ShapeSheet inputs exceed the edit limit.');
			for (const alias of cell.names) {
				if (!alias) continue;
				inputs.set(alias, inputs.has(alias) ? null : cell);
			}
		}
		owner.inputs = inputs;
	}
	const entry = owner.inputs.get(name);
	if (!entry || (local?.node && local.node !== entry.local)) return;
	if (entry.local && attribute(entry.local, 'F') !== 'Inh') {
		// Prop.Name and Prop.Name.Value can address the same local override.
		// Follow its indexed identity so an affected cell still goes through
		// the normal guards, whatever spelling the inherited formula used.
		if (!owner.localKeys) {
			owner.localKeys = new Map();
			for (const input of owner.inputs.values()) {
				if (!input?.local) continue;
				for (const cell of input.names) {
					const alias = key({ pageId, shapeId, cell });
					if (cells.get(alias)?.node === input.local) owner.localKeys.set(input.local, alias);
				}
			}
		}
		return owner.localKeys.get(entry.local);
	}
	if (!entry.inherited) return;
	const node = effectiveNode(entry);
	if (
		!node ||
		node.hasAttribute('E') ||
		entry.inherited.hasAttribute('E') ||
		attribute(entry.inherited, 'F') === 'Inh'
	)
		return;
	const unit = attribute(node, 'U') ?? attribute(entry.inherited, 'U');
	const item: IndexedCell = {
		pageId,
		shapeId,
		cell: name,
		unsafe: true,
		dependencies: [],
		unit: cellUnit(name, entry.relative),
		node,
		...(unit !== undefined && { inheritedUnit: unit }),
	};
	const source = effectiveFormula(entry);
	if (!source) return node.hasAttribute('V') ? item : undefined;
	const formula = parseVisioFormula(source, { qualified: true });
	const analysis = analyzeVisioFormula(formula, { shapeTextReads: true });
	// A Sheet.N in a master is in the master's id space. It must never
	// accidentally read a page shape that happens to have the same id.
	if (
		analysis.dynamic ||
		analysis.opaque ||
		analysis.unsupportedFunctions.length ||
		analysis.references.some(
			(ref) =>
				ref.sheet ||
				ref.shapeId !== undefined ||
				ref.page !== undefined ||
				ref.cell.toLowerCase() === 'thetext',
		)
	)
		return;
	item.formula = formula;
	return item;
}
