// The AutoFilter drop-down menu: sort, clear, colour, Text / Number / Date Filters, search and
// the value checklist. The criteria it builds are core's (`filter-menu.ts`); this paints them.
import {
	checklistCriteria,
	colorFilterCriteria,
	displayText,
	getCell,
	filterMenuModel,
	iconFilterCriteria,
	type AutoFilter,
	type FilterCriteria,
	type FilterMenuModel,
	type FilterMenuValue,
} from 'ooxml-core/xlsx';
import { iconSvg } from 'ooxml-core/xlsx/ui';
import { h, showPopupAt, svgNode } from './dom';
import { hideFromTopLayer } from '../../ribbon/top-layer';
import { presetItems, presetTitle, sortLabels, type PresetItem } from './filter-presets';
import type { GridView } from './grid-view';

/**
 * Values painted in the checklist. Only what is painted is capped: (Select All), a search and OK
 * work on every value of the column, so the values past the cap are never left ticked unseen.
 */
const MAX_LISTED = 2000;
const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

export interface FilterTarget {
	filter: AutoFilter;
	tableName?: string;
}

export interface FilterMenuHandle {
	close(): void;
}

interface Item {
	label: string;
	run?: () => void;
	disabled?: boolean;
	/** The label is already translated. */
	raw?: boolean;
	children?: HTMLElement;
	separatorBefore?: boolean;
}

export function openFilterMenu(
	view: GridView,
	col: number,
	anchor: { x: number; y: number; w: number; h: number },
	onClose: () => void,
	refocus: () => void,
	target?: FilterTarget,
): FilterMenuHandle | undefined {
	const ctx = view.ctx;
	const workbook = view.workbook();
	const sheet = view.sheet();
	const session = ctx.session();
	const filter = target?.filter ?? sheet?.autoFilter;
	const tableName = target?.tableName;
	if (!workbook || !sheet || !session || !filter) return undefined;
	const sheetIndex = view.sheetIndex();
	const offset = col - filter.range.start.col;
	const model = filterMenuModel(workbook, sheet, filter, offset);
	const header = displayText(workbook, getCell(sheet, filter.range.start.row, col));
	const name = header || ctx.t('Column {name}', { name: String(col + 1) });
	const doc = view.doc;
	const popup = h(doc, 'div', 'xg-popup xg-fmenu', {
		role: 'dialog',
		'aria-label': ctx.t('Filter menu'),
	});
	let closed = false;
	const dismiss = (event: Event) => {
		if (!event.composedPath().includes(popup)) close();
	};
	const onKey = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.stopPropagation();
			close(true);
		}
	};
	const close = (focus = false) => {
		if (closed) return;
		closed = true;
		doc.removeEventListener('pointerdown', dismiss, true);
		hideFromTopLayer(popup);
		popup.remove();
		onClose();
		if (focus) refocus();
	};
	const apply = (criteria: FilterCriteria | undefined) => {
		close(true);
		session.setFilterCriteria(sheetIndex, col, criteria, tableName);
	};
	const openDialog = (dialog: string, props: object) => {
		close();
		void ctx.dialogs.open(dialog, { col, kind: model.kind, ...props });
	};

	const itemButton = (item: Item): HTMLElement => {
		const wrap = h(doc, 'div', item.separatorBefore ? 'xg-fm-row xg-fm-sep' : 'xg-fm-row');
		const button = h(doc, 'button', 'xg-fm-item', { type: 'button', role: 'menuitem' });
		button.textContent = item.raw ? item.label : ctx.t(item.label);
		if (item.disabled) button.disabled = true;
		if (item.children) {
			button.setAttribute('aria-haspopup', 'menu');
			button.setAttribute('aria-expanded', 'false');
			button.classList.add('xg-fm-parent');
			const sub = item.children;
			sub.hidden = true;
			const toggle = (show: boolean) => {
				sub.hidden = !show;
				button.setAttribute('aria-expanded', String(show));
			};
			// Hover opens the submenu before the click lands, so a click opens it too, as in Excel.
			button.addEventListener('click', () => toggle(true));
			button.addEventListener('mouseenter', () => !item.disabled && toggle(true));
			wrap.addEventListener('mouseleave', () => toggle(false));
			button.addEventListener('keydown', (event) => {
				if (event.key === 'ArrowRight') toggle(true);
				else if (event.key === 'ArrowLeft') toggle(false);
			});
			wrap.append(button, sub);
		} else {
			button.addEventListener('click', () => item.run?.());
			wrap.append(button);
		}
		return wrap;
	};
	const submenu = (items: Item[]): HTMLElement => {
		const box = h(doc, 'div', 'xg-popup xg-fm-sub', { role: 'menu' });
		for (const item of items) box.append(itemButton(item));
		return box;
	};
	const presetMenu = (items: PresetItem[]): Item[] =>
		items.map((preset) => ({
			label: preset.label,
			...(preset.separatorBefore ? { separatorBefore: true } : {}),
			...(preset.children ? { children: submenu(presetMenu(preset.children)) } : {}),
			...(preset.dynamic
				? { run: () => apply({ dynamic: { type: preset.dynamic! } }) }
				: preset.top10
					? { run: () => openDialog('top10-filter', {}) }
					: preset.custom
						? { run: () => openDialog('custom-autofilter', preset.custom!) }
						: {}),
		}));

	const [asc, desc] = sortLabels(model.kind);
	const sort = (descending: boolean) => () => {
		close(true);
		session.sortByColumn(sheetIndex, col, descending);
	};
	const hasColors =
		model.fills.length > 0 || model.fonts.some((c) => c !== '#000000') || model.icons.length > 0;
	const top: Item[] = [
		{ label: asc, run: sort(false) },
		{ label: desc, run: sort(true) },
		{
			label: ctx.t('Clear Filter From "{name}"', { name }),
			run: () => apply(undefined),
			disabled: !model.hasCriteria,
			raw: true,
			separatorBefore: true,
		},
		{
			label: 'Filter by Color',
			disabled: !hasColors,
			children: submenu([]),
		},
		{
			label: presetTitle(model.kind),
			children: submenu(presetMenu(presetItems(model.kind))),
		},
	];
	const colorHost = top[3]!.children!;
	colorHost.append(...colorSections(view, model, apply));
	for (const item of top) {
		popup.append(itemButton(item));
	}

	const checklist = checklistPanel(view, model, apply, close);
	popup.append(checklist);
	popup.addEventListener('keydown', onKey);
	popup.addEventListener('pointerdown', (event) => event.stopPropagation());
	const width = 250;
	const left = Math.max(
		view.geometry.headerW,
		Math.min(anchor.x + anchor.w - width, view.geometry.width - width - 4),
	);
	popup.style.width = `${width}px`;
	showPopupAt(view.view, popup, left, anchor.y + anchor.h + 1);
	doc.addEventListener('pointerdown', dismiss, true);
	checklist.querySelector<HTMLElement>('input[type=search]')?.focus();
	return { close: () => close() };
}

function colorSections(
	view: GridView,
	model: FilterMenuModel,
	apply: (c: FilterCriteria) => void,
): HTMLElement[] {
	const { doc, ctx } = view;
	const section = (title: string, colors: string[], noFill: boolean, cell: boolean) => {
		const box = h(doc, 'div', 'xg-fm-colors', { role: 'group', 'aria-label': ctx.t(title) });
		const head = h(doc, 'div', 'xg-fm-head');
		head.textContent = ctx.t(title);
		box.append(head);
		const swatches = h(doc, 'div', 'xg-fm-swatches');
		for (const color of colors) {
			const b = h(doc, 'button', 'xg-fm-swatch', {
				type: 'button',
				'aria-label': color,
				title: color,
			});
			b.style.background = color;
			b.addEventListener('click', () => apply(colorFilterCriteria(color, cell)));
			swatches.append(b);
		}
		box.append(swatches);
		if (noFill) {
			const b = h(doc, 'button', 'xg-fm-item', { type: 'button', role: 'menuitem' });
			b.textContent = ctx.t(cell ? 'No Fill' : 'Automatic');
			b.addEventListener('click', () => apply(colorFilterCriteria(undefined, cell)));
			box.append(b);
		}
		return box;
	};
	const out: HTMLElement[] = [];
	if (model.fills.length || model.noFill)
		out.push(
			section('Filter by Cell Color', model.fills, model.noFill && model.fills.length > 0, true),
		);
	const fonts = model.fonts.filter((c) => c !== '#000000');
	if (fonts.length) out.push(section('Filter by Font Color', fonts, true, false));
	if (model.icons.length) {
		const box = h(doc, 'div', 'xg-fm-colors', {
			role: 'group',
			'aria-label': ctx.t('Filter by Cell Icon'),
		});
		const head = h(doc, 'div', 'xg-fm-head');
		head.textContent = ctx.t('Filter by Cell Icon');
		box.append(head);
		const icons = h(doc, 'div', 'xg-fm-swatches');
		for (const icon of model.icons) {
			const b = h(doc, 'button', 'xg-fm-swatch xg-fm-icon', {
				type: 'button',
				'aria-label': `${icon.iconSet} #${icon.iconId + 1}`,
				title: `${icon.iconSet} #${icon.iconId + 1}`,
			});
			b.append(svgNode(doc, iconSvg(icon.iconSet, icon.iconId, 16)));
			b.addEventListener('click', () => apply(iconFilterCriteria(icon.iconSet, icon.iconId)));
			icons.append(b);
		}
		box.append(icons);
		out.push(box);
	}
	return out;
}

function checklistPanel(
	view: GridView,
	model: FilterMenuModel,
	apply: (c: FilterCriteria | undefined) => void,
	close: (refocus?: boolean) => void,
): HTMLElement {
	const { doc, ctx } = view;
	const panel = h(doc, 'div', 'xg-fm-values');
	const search = h(doc, 'input', 'xg-fm-search', {
		type: 'search',
		placeholder: ctx.t('Search'),
		'aria-label': ctx.t('Search'),
	});
	const list = h(doc, 'ul', 'xg-fm-list', { role: 'group', 'aria-label': ctx.t('Values') });
	const checked = new Set(model.values.filter((v) => v.checked).map((v) => v.text));
	let blanks = model.blanks?.checked ?? false;
	let query = '';
	const selectAll = h(doc, 'input', '', { type: 'checkbox', 'aria-label': ctx.t('(Select All)') });
	// Every value the query matches (all of them without one), found once per query.
	let matches = model.values;
	let lowered: string[] | undefined;
	const visible = () => matches.slice(0, MAX_LISTED);
	const showBlanks = () => !!model.blanks && (!query || '(blanks)'.includes(query));
	const entry = (label: string, on: boolean, toggle: (on: boolean) => void) => {
		const li = h(doc, 'li');
		const row = h(doc, 'label', 'xg-fm-check');
		const box = h(doc, 'input', '', { type: 'checkbox' });
		box.checked = on;
		box.addEventListener('change', () => {
			toggle(box.checked);
			sync();
		});
		const text = h(doc, 'span');
		text.textContent = label;
		row.append(box, text);
		li.append(row);
		return li;
	};
	// How many matches are ticked: counted again on each render, and kept by a single value's tick,
	// so ticking one value of a column of a million values does not walk them all.
	let tickedMatches = 0;
	const recount = () => {
		tickedMatches = 0;
		for (const v of matches) if (checked.has(v.text)) tickedMatches++;
	};
	const tick = (v: FilterMenuValue) => (on: boolean) => {
		if (on === checked.has(v.text)) return;
		if (on) checked.add(v.text);
		else checked.delete(v.text);
		tickedMatches += on ? 1 : -1;
	};
	const sync = () => {
		const total = matches.length + (showBlanks() ? 1 : 0);
		const on = tickedMatches + (showBlanks() && blanks ? 1 : 0);
		selectAll.checked = total > 0 && on === total;
		selectAll.indeterminate = on > 0 && on < total;
	};
	const renderDateTree = (dated: readonly FilterMenuValue[]) => {
		const byYear = new Map<number, Map<number, FilterMenuValue[]>>();
		for (const v of dated) {
			if (!v.date) continue;
			let months = byYear.get(v.date.year);
			if (!months) byYear.set(v.date.year, (months = new Map()));
			let days = months.get(v.date.month);
			if (!days) months.set(v.date.month, (days = []));
			days.push(v);
		}
		for (const [year, months] of [...byYear].sort((a, b) => a[0] - b[0])) {
			const yearVals = [...months.values()].flat();
			const yearLi = h(doc, 'li', 'xg-fm-tree-year');
			const yearDetails = h(doc, 'details');
			const yearSummary = h(doc, 'summary', 'xg-fm-check');
			const yearBox = h(doc, 'input', '', { type: 'checkbox' });
			const yearOn = yearVals.filter((v) => checked.has(v.text)).length;
			yearBox.checked = yearOn === yearVals.length;
			yearBox.indeterminate = yearOn > 0 && yearOn < yearVals.length;
			yearBox.addEventListener('change', () => {
				for (const v of yearVals) {
					if (yearBox.checked) checked.add(v.text);
					else checked.delete(v.text);
				}
				render();
			});
			const yearLabel = h(doc, 'span');
			yearLabel.textContent = String(year);
			yearSummary.append(yearBox, yearLabel);
			const monthUl = h(doc, 'ul', 'xg-fm-tree-months');
			for (const [month, days] of [...months].sort((a, b) => a[0] - b[0])) {
				const monthLi = h(doc, 'li', 'xg-fm-tree-month');
				const monthDetails = h(doc, 'details');
				const monthSummary = h(doc, 'summary', 'xg-fm-check');
				const monthBox = h(doc, 'input', '', { type: 'checkbox' });
				const monthOn = days.filter((v) => checked.has(v.text)).length;
				monthBox.checked = monthOn === days.length;
				monthBox.indeterminate = monthOn > 0 && monthOn < days.length;
				monthBox.addEventListener('change', () => {
					for (const v of days) {
						if (monthBox.checked) checked.add(v.text);
						else checked.delete(v.text);
					}
					render();
				});
				const monthLabel = h(doc, 'span');
				monthLabel.textContent = MONTHS[month - 1] ?? String(month);
				monthSummary.append(monthBox, monthLabel);
				const dayUl = h(doc, 'ul', 'xg-fm-tree-days');
				for (const v of days) {
					dayUl.append(
						entry(String(v.date?.day ?? v.text), checked.has(v.text), (on) => {
							if (on) checked.add(v.text);
							else checked.delete(v.text);
							render();
						}),
					);
				}
				monthDetails.append(monthSummary, dayUl);
				monthLi.append(monthDetails);
				monthUl.append(monthLi);
			}
			yearDetails.append(yearSummary, monthUl);
			yearLi.append(yearDetails);
			list.append(yearLi);
		}
	};

	const render = () => {
		recount();
		list.replaceChildren();
		const shown = visible();
		if (!query && model.kind === 'date' && shown.some((v) => v.date)) {
			const dated = shown.filter((v) => v.date);
			const plain = shown.filter((v) => !v.date);
			renderDateTree(dated);
			for (const v of plain) list.append(entry(v.text, checked.has(v.text), tick(v)));
		} else {
			for (const v of shown) list.append(entry(v.text, checked.has(v.text), tick(v)));
		}
		if (showBlanks()) list.append(entry(ctx.t('(Blanks)'), blanks, (on) => (blanks = on)));
		if (matches.length > MAX_LISTED) {
			const more = h(doc, 'li', 'xg-fm-empty');
			more.textContent = ctx.t(
				'Showing the first {shown} of {total} values. Search to narrow the list.',
				{ shown: String(MAX_LISTED), total: String(matches.length) },
			);
			// First, not last: at the end of 2,000 rows nobody would see it.
			list.prepend(more);
		}
		if (!list.childElementCount) {
			const empty = h(doc, 'li', 'xg-fm-empty');
			empty.textContent = ctx.t('(No values)');
			list.append(empty);
		}
		sync();
	};
	selectAll.addEventListener('change', () => {
		for (const v of matches) {
			if (selectAll.checked) checked.add(v.text);
			else checked.delete(v.text);
		}
		if (showBlanks()) blanks = selectAll.checked;
		render();
	});
	search.addEventListener('input', () => {
		query = search.value.trim().toLowerCase();
		if (query) {
			const texts = (lowered ??= model.values.map((v) => v.text.toLowerCase()));
			matches = model.values.filter((_, i) => texts[i]!.includes(query));
		} else matches = model.values;
		// Like Excel: a search starts from "only the matches ticked".
		checked.clear();
		for (const v of matches) checked.add(v.text);
		blanks = showBlanks();
		render();
	});
	const all = h(doc, 'label', 'xg-fm-check xg-fm-all');
	const allText = h(doc, 'span');
	allText.textContent = ctx.t('(Select All)');
	all.append(selectAll, allText);
	const buttons = h(doc, 'div', 'xg-fm-buttons');
	const ok = h(doc, 'button', 'xg-fm-ok', { type: 'button' });
	ok.textContent = ctx.t('OK');
	const cancel = h(doc, 'button', '', { type: 'button' });
	cancel.textContent = ctx.t('Cancel');
	ok.addEventListener('click', () => {
		// While searching only the ticked matches stay; otherwise every unticked value goes.
		apply(
			query
				? { values: [...checked], ...(blanks && showBlanks() ? { blank: true as const } : {}) }
				: checklistCriteria(model, checked, blanks),
		);
	});
	cancel.addEventListener('click', () => close(true));
	search.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') ok.click();
	});
	buttons.append(ok, cancel);
	panel.append(search, all, list, buttons);
	render();
	return panel;
}
