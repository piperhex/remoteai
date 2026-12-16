import {
	drawingMacro,
	groupDrawingMacros,
	type DrawingObject,
	type ShapeNode,
} from 'ooxml-core/xlsx';
import { h } from './dom';
import type { GridView } from './grid-view';

/** A real button gives mouse, touch and keyboard the same activation path.
 * Never dispatch from a pointerdown, a selection change or a synthetic click. */
export function macroButton(
	view: GridView,
	node: HTMLElement,
	drawing: DrawingObject,
	name: string | null,
	label: string,
	member?: ShapeNode,
) {
	const workbook = view.workbook();
	const sheet = view.sheet();
	const button = h(view.doc, 'button', 'xg-macro-button', { type: 'button', 'aria-label': label });
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		if (
			!event.isTrusted ||
			event.ctrlKey ||
			event.shiftKey ||
			event.metaKey ||
			event.altKey ||
			!button.isConnected ||
			node.classList.contains('xg-obj-sel') ||
			!workbook ||
			workbook !== view.workbook() ||
			!sheet ||
			sheet !== view.sheet() ||
			view.ctx.readOnly() ||
			view.ctx.collaborationActive?.() ||
			view.ctx.host.hasAttribute('disable-macros') ||
			sheet.drawings[Number(node.dataset.index)] !== drawing ||
			(name !== null &&
				name !== (member ? groupDrawingMacros(drawing).get(member) : drawingMacro(drawing)))
		)
			return;
		if (!name || !view.ctx.runAssignedMacro?.(name))
			view.ctx.toast(
				view.ctx.t(
					drawing.kind === 'formControl'
						? 'The macro assigned to this button is unavailable.'
						: 'The macro assigned to this drawing is unavailable.',
				),
				'warning',
			);
	});
	return button;
}

export function paintDrawingMacro(
	view: GridView,
	node: HTMLElement,
	drawing: DrawingObject,
	name: string,
	target?: { member: ShapeNode; slot: SVGForeignObjectElement },
) {
	const label = view.ctx.t('Run macro {name}', { name });
	const button = macroButton(view, node, drawing, name, label, target?.member);
	button.title = label;
	button.classList.add('xg-drawing-action');
	button.addEventListener('dblclick', (event) => event.stopPropagation());
	// An image role hides its children from assistive technology.
	node.setAttribute('role', 'group');
	if (target) target.slot.append(button);
	// A PivotChart's field buttons must stay above the chart-wide action.
	else node.insertBefore(button, node.querySelector(':scope > .xg-pivot-chart-buttons'));
	return button;
}
