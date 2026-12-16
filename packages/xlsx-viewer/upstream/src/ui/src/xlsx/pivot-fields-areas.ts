import {
	PIVOT_AREAS,
	movePivotField,
	pivotAreaItems,
	removePivotItem,
	type PivotArea,
	type PivotAreaItem,
} from 'ooxml-core/xlsx';
import { openContextMenu } from './context-menu/menu';
import { DRAG } from './pivot-fields-checklist';
import type { Dragged, PaneHost, PaneState } from './pivot-fields-host';
import { pivotItemMenu } from './pivot-fields-menu';

/** The moves, removal and settings of the area entries, shared by keys, drops and the item menu. */
export function areaActions(host: PaneHost) {
	const { ctx } = host;
	const moveTo = (item: Dragged, to: PivotArea, at?: number) => {
		const current = host.state();
		if (!current) return;
		const name = item.kind === 'axis-values' ? ctx.t('Values') : item.field;
		const result = movePivotField(current.context, current.layout, item, to, at);
		if ('error' in result) return host.commit(result, '');
		const items = pivotAreaItems(result.layout, current.pivot.calculatedField)[to];
		// Entries of one field (a field twice in Values) are told apart by where they were put.
		const found =
			item.kind === 'measure' || to === 'values'
				? Math.min(at ?? items.length, Math.max(items.length - 1, 0))
				: items.findIndex((entry) =>
						item.kind === 'axis-values' ? entry.kind === 'axis-values' : entry.field === item.field,
					);
		const position = Math.max(found, 0);
		host.commit(
			result,
			ctx.t('{field} is in {area}, position {position} of {count}.', {
				field: name,
				area: host.areaName(to),
				position: position + 1,
				count: items.length,
			}),
			{ area: to, index: position },
		);
	};
	const removeItem = (item: PivotAreaItem) => {
		const current = host.state();
		if (current)
			host.commit(
				removePivotItem(current.layout, item),
				ctx.t('{field} removed.', { field: item.field || ctx.t('Values') }),
			);
	};
	const settings = (item: PivotAreaItem) => {
		const current = host.state();
		if (!current) return;
		if (item.kind === 'measure')
			void import('./dialogs/pivots').then(({ openPivotTable }) =>
				openPivotTable(ctx, {
					kind: 'settings',
					binding: { sheet: current.t.sheet, pivot: current.pivot, role: 'value' },
				}),
			);
		else void ctx.dialogs.open('pivot-field-settings', { field: item.field });
	};
	const menuAt = (item: PivotAreaItem, x: number, y: number, restore: HTMLElement | null) => {
		const current = host.state();
		if (!current) return;
		const items = pivotAreaItems(current.layout, current.pivot.calculatedField);
		openContextMenu(
			ctx,
			pivotItemMenu(
				current.pivot,
				item,
				{
					move: (entry, to, at) => moveTo(entry, to, at),
					remove: removeItem,
					settings,
					count: (area) => items[area].length,
				},
				!!host.reason(),
			),
			x,
			y,
			{ restoreFocus: () => restore?.focus() },
		);
	};
	return { moveTo, removeItem, menuAt };
}

type Actions = ReturnType<typeof areaActions>;

export function focusArea(areas: HTMLElement, area: PivotArea, index: number): void {
	const options = [...areas.querySelectorAll<HTMLElement>(`[data-area="${area}"] [role="option"]`)];
	const target = options[Math.min(index, options.length - 1)];
	if (target) target.focus();
	else areas.querySelector<HTMLElement>(`[data-area="${area}"]`)?.focus();
}

function optionKeydown(
	host: PaneHost,
	actions: Actions,
	event: KeyboardEvent,
	item: PivotAreaItem,
	node: HTMLElement,
) {
	const options = [...(node.parentElement?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
	const at = options.indexOf(node);
	const key = event.key;
	const handled = () => {
		event.preventDefault();
		event.stopPropagation();
	};
	const step =
		key === 'ArrowUp' || key === 'ArrowLeft'
			? -1
			: key === 'ArrowDown' || key === 'ArrowRight'
				? 1
				: 0;
	if (event.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
		handled();
		if (!host.reason()) actions.moveTo(item, item.area, item.index + step);
	} else if (event.altKey && (key === 'Home' || key === 'End')) {
		handled();
		if (!host.reason()) actions.moveTo(item, item.area, key === 'Home' ? 0 : options.length);
	} else if (step) {
		handled();
		options[Math.min(Math.max(at + step, 0), options.length - 1)]?.focus();
	} else if (key === 'Home' || key === 'End') {
		handled();
		options[key === 'Home' ? 0 : options.length - 1]?.focus();
	} else if (key === 'Delete' && !host.reason()) {
		handled();
		actions.removeItem(item);
	} else if (key === 'Enter' || key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
		handled();
		const box = node.getBoundingClientRect();
		actions.menuAt(item, box.left + 8, box.bottom, node);
	}
}

function dropIndex(listbox: HTMLElement, y: number): number {
	const options = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')];
	const before = options.findIndex((node) => {
		const box = node.getBoundingClientRect();
		return y < box.top + box.height / 2;
	});
	return before < 0 ? options.length : before;
}

function optionNode(
	host: PaneHost,
	actions: Actions,
	item: PivotAreaItem,
	total: number,
	locked: boolean,
) {
	const { ctx } = host;
	const node = host.make('li', 'xve-pivot-pane-item');
	node.setAttribute('role', 'option');
	node.setAttribute('aria-selected', 'false');
	node.tabIndex = item.index === 0 ? 0 : -1;
	const name = item.kind === 'axis-values' ? ctx.t('Values') : item.caption;
	node.dataset.index = String(item.index);
	node.dataset.field = item.field;
	node.setAttribute(
		'aria-label',
		ctx.t('{field}, position {position} of {count}', {
			field: name,
			position: item.index + 1,
			count: total,
		}),
	);
	const label = host.make('span', 'xve-pivot-pane-item-name');
	label.textContent = (item.kind === 'axis-values' ? 'Σ ' : '') + name;
	const arrow = host.make('span', 'xve-pivot-pane-item-menu');
	arrow.setAttribute('aria-hidden', 'true');
	arrow.textContent = '▾';
	arrow.addEventListener('click', (event) => {
		event.stopPropagation();
		actions.menuAt(item, event.clientX, event.clientY, node);
	});
	node.append(label, arrow);
	node.title = locked ? (host.reason() ?? '') : '';
	node.draggable = !locked && item.kind !== 'calculated';
	node.addEventListener('dragstart', (event) => {
		host.dragged = item;
		event.dataTransfer?.setData(DRAG, item.field);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	});
	node.addEventListener('dragend', () => (host.dragged = undefined));
	node.addEventListener('keydown', (event) => optionKeydown(host, actions, event, item, node));
	node.addEventListener('contextmenu', (event) => {
		event.preventDefault();
		actions.menuAt(item, event.clientX, event.clientY, node);
	});
	return node;
}

/** The four areas as listboxes of draggable entries. */
export function renderAreas(
	host: PaneHost,
	actions: Actions,
	areas: HTMLElement,
	current: PaneState,
	reason: string | undefined,
): void {
	const items = pivotAreaItems(current.layout, current.pivot.calculatedField);
	areas.replaceChildren();
	for (const area of PIVOT_AREAS) {
		const section = host.make('section', 'xve-pivot-pane-area');
		const title = host.make('h3');
		title.textContent = host.areaName(area);
		const listbox = host.make('ul');
		listbox.setAttribute('role', 'listbox');
		listbox.setAttribute('aria-label', host.areaName(area));
		listbox.dataset.area = area;
		listbox.tabIndex = items[area].length ? -1 : 0;
		listbox.append(
			...items[area].map((item) => optionNode(host, actions, item, items[area].length, !!reason)),
		);
		listbox.addEventListener('dragover', (event) => {
			if (!host.dragged || reason) return;
			event.preventDefault();
			listbox.classList.add('xve-pivot-pane-over');
		});
		listbox.addEventListener('dragleave', () => listbox.classList.remove('xve-pivot-pane-over'));
		listbox.addEventListener('drop', (event) => {
			event.preventDefault();
			listbox.classList.remove('xve-pivot-pane-over');
			const item = host.dragged;
			host.dragged = undefined;
			if (item && !host.reason()) actions.moveTo(item, area, dropIndex(listbox, event.clientY));
		});
		section.append(title, listbox);
		areas.append(section);
	}
}
