import { executableCellFormula } from './cell-formula';
import { connectRows } from './edit-connector';
import { isStencilConnector, planConnectorCopy } from './edit-duplicate-line';
import { assertInstanceUnlocked, instancePin, type StencilInstance } from './edit-instance-shape';
import { remapSheetIds } from './formula-source';
import type { VisioPackage } from './package';
import { fail } from './package-common';
import { attribute, children } from './sheet';

/**
 * Admit one stencil instance as the source of a copy and return where the copy's pin goes. Visio
 * duplicates the instance as it is: same master, same local cells, a new sheet ID and name. A
 * connector glued to the source stays with the source; the copy has no glue.
 */
export async function planInstanceCopy(
	pkg: VisioPackage,
	pageId: string,
	sourceRoot: Element,
	target: StencilInstance,
	offsetX: number,
	offsetY: number,
	code = 'UNSUPPORTED_DUPLICATE',
	allowConnector = code === 'UNSUPPORTED_DUPLICATE',
): Promise<{ x: number; y: number; connector: boolean }> {
	const id = attribute(target.instance, 'ID');
	const line = isStencilConnector(target);
	const connector = allowConnector && line;
	if (
		!connector &&
		(line || connectRows(sourceRoot).some((row) => attribute(row, 'FromSheet') === id))
	)
		fail(code, 'Lines and connectors that come from a stencil cannot be copied yet.');
	await assertInstanceUnlocked(pkg, pageId, target, ['LockSelect'], 'selection');
	// A connector copy keeps its end points and loses its glue, as Visio does (edit-duplicate-line.ts).
	const pin = connector ? planConnectorCopy(target, code) : instancePin(target);
	const x = pin.x + offsetX,
		y = pin.y + offsetY;
	if (Math.abs(x) > 1e6 || Math.abs(y) > 1e6)
		fail(code, 'Duplicated pins exceed coordinate limits.');
	return { x, y, connector };
}

/**
 * Give the sub-shapes of a cloned instance fresh sheet IDs and update their references.
 */
export function renumberInstanceMembers(
	clone: Element,
	taken: Set<string>,
	check: () => void,
): void {
	const mapping = new Map<string, string>();
	let next = 0;
	for (const id of taken) next = Math.max(next, Number(id) || 0);
	const pending = children(clone, 'Shapes').flatMap((container) => children(container, 'Shape'));
	for (let index = 0; index < pending.length; index++) {
		check();
		const shape = pending[index]!;
		const old = attribute(shape, 'ID');
		do next++;
		while (taken.has(String(next)));
		if (next > 0xffffffff) fail('LIMIT_DUPLICATE', 'The page has no free shape IDs.');
		const id = String(next);
		taken.add(id);
		if (old !== undefined) mapping.set(old, id);
		shape.setAttribute('ID', id);
		shape.removeAttribute('UniqueID');
		// Sub-shape names would collide with the source's; Visio names them again when it opens.
		shape.removeAttribute('Name');
		shape.removeAttribute('NameU');
		for (const container of children(shape, 'Shapes'))
			pending.push(...children(container, 'Shape'));
	}
	if (mapping.size)
		for (const node of Array.from(clone.getElementsByTagName('*'))) {
			const source = executableCellFormula(attribute(node, 'F'));
			if (source) node.setAttribute('F', remapSheetIds(source, mapping));
		}
}
