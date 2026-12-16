import {
	PIVOT_AREAS,
	checkPivotField,
	pivotAreaItems,
	pivotChecklistFields,
	pivotFieldChecked,
	removePivotField,
} from 'ooxml-core/xlsx';
import type { PaneHost, PaneState } from './pivot-fields-host';

export const DRAG = 'application/x-xve-pivot-field';

/** The field checklist: a checkbox per source field, filtered by the search text, draggable. */
export function renderChecklist(
	host: PaneHost,
	list: HTMLElement,
	current: PaneState,
	search: string,
	reason: string | undefined,
	onChecked: (name: string | undefined) => void,
): void {
	const { ctx } = host;
	const needle = search.trim().toLowerCase();
	const names = pivotChecklistFields(current.pivot).filter((name) =>
		name.toLowerCase().includes(needle),
	);
	list.replaceChildren();
	for (const name of names) {
		const row = host.make('li', 'xve-pivot-pane-field');
		row.dataset.field = name;
		const box = host.make('input');
		box.type = 'checkbox';
		box.checked = pivotFieldChecked(current.layout, name);
		box.disabled = !!reason;
		const text = host.make('span');
		text.textContent = name;
		const wrap = host.make('label');
		wrap.append(box, text);
		row.append(wrap);
		row.draggable = !reason;
		row.addEventListener('dragstart', (event) => {
			host.dragged = { area: 'rows', index: -1, kind: 'field', field: name };
			event.dataTransfer?.setData(DRAG, name);
			if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
		});
		row.addEventListener('dragend', () => (host.dragged = undefined));
		box.addEventListener('change', () => {
			// The report and its layout are read now, not when the list was drawn.
			const live = host.state();
			if (!live) return;
			onChecked(name);
			const result = box.checked
				? checkPivotField(live.context, live.layout, name)
				: removePivotField(live.layout, name);
			const after = box.checked
				? pivotAreaItems(
						'layout' in result ? result.layout : live.layout,
						live.pivot.calculatedField,
					)
				: undefined;
			const area = after && PIVOT_AREAS.find((a) => after[a].some((i) => i.field === name));
			host.commit(
				result,
				box.checked
					? ctx.t('{field} added to {area}.', { field: name, area: host.areaName(area ?? 'rows') })
					: ctx.t('{field} removed.', { field: name }),
			);
			onChecked(undefined);
			if (!('layout' in result)) box.checked = !box.checked;
		});
		list.append(row);
	}
	if (!names.length) {
		const empty = host.make('li', 'xve-pivot-pane-empty');
		empty.textContent = ctx.t('No fields match.');
		list.append(empty);
	}
}
