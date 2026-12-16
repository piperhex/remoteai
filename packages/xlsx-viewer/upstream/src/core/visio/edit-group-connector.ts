import { attribute, children } from './sheet';
import { fail } from './package-common';
import { isNativeGlueCell } from './edit-connector-glue';
import { markPlannedMemberCell, markGroupConnector, groupConnector } from './edit-group-rotation';
import { isDynamicConnectorMaster, registerStencilShape } from './edit-stencil-connector';
import { proveConnector, connectRows } from './edit-connector';

/** A connector moving with its parent. Register only exact native glue to siblings.
 * Moving one end outside this group would need a separate routing pass for that other parent.
 */
export function prepareGroupConnector(shape: Element, master: Element): boolean {
	if (groupConnector(shape)) return true;
	if (!isDynamicConnectorMaster(master)) return false;
	const refuse = (): never =>
		fail(
			'UNSUPPORTED_GROUP_EDIT',
			'A grouped connector needs two ends glued to shapes in its own group.',
		);
	const siblings = shape.parentNode as Element;
	const root = shape.ownerDocument!.documentElement;
	const id = attribute(shape, 'ID')!;
	if (
		!root ||
		attribute(siblings.parentNode as Element, 'Type') !== 'Group' ||
		attribute(shape, 'Type') !== 'Shape' ||
		children(shape, 'Shapes').length ||
		children(master, 'Shapes').length ||
		shape.hasAttribute('MasterShape') ||
		['1', 'true'].includes(attribute(shape, 'Del') ?? '')
	)
		return refuse();
	registerStencilShape(shape, master);
	const glue = proveConnector(root, id, shape);
	for (const end of [glue.ends.begin, glue.ends.end]) {
		if (
			!end ||
			!children(siblings, 'Shape').some(
				(item) =>
					item !== shape &&
					attribute(item, 'ID') === end.target &&
					attribute(item, 'Type') === 'Shape',
			)
		)
			return refuse();
	}
	const rows: Element[] = [];
	for (const row of connectRows(root)) {
		if (attribute(row, 'ToSheet') === id) return refuse();
		if (attribute(row, 'FromSheet') === id) rows.push(row);
	}
	for (const node of children(shape, 'Cell')) {
		if (isNativeGlueCell(attribute(node, 'N') ?? '', attribute(node, 'F') ?? ''))
			markPlannedMemberCell(node);
	}
	markGroupConnector(glue, rows);
	return true;
}
