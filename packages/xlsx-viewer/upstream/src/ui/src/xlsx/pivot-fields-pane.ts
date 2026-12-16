// Excel's docked PivotTable Fields pane: a searchable field checklist and the Filters, Columns,
// Rows and Values areas. Every change is a pure move on a layout (`ooxml-core/xlsx` field areas)
// that becomes one `updatePivotTable` call, so it is one undo step and the model validates it.
import {
	pivotFieldLayout,
	pivotGroupableDateFields,
	pivotLayoutPatch,
	pivotLayoutsEqual,
	type PivotArea,
	type PivotFieldLayout,
	type PivotFieldResult,
} from 'ooxml-core/xlsx';
import { unavailableReason, type EditorContext } from 'ooxml-core/xlsx/ui';
import { selectedPivot } from './commands/pivot-availability';
import { pivotEdit } from './commands/pivot-context';
import { areaActions, focusArea, renderAreas } from './pivot-fields-areas';
import { renderChecklist } from './pivot-fields-checklist';
import type { Dragged, PaneHost, PaneState } from './pivot-fields-host';

const AREA_LABEL: Record<PivotArea, string> = {
	filters: 'Filters',
	columns: 'Columns',
	rows: 'Rows',
	values: 'Values',
};

/** Whether the report under the cell can be edited: the predicate the PivotTable commands use. */
const gate = pivotEdit({ id: 'pivot.fields-pane', label: 'PivotTable Fields', run: () => {} });

export function createPivotFieldsPane(ctx: EditorContext, element: HTMLElement) {
	const doc = element.ownerDocument;
	const make: PaneHost['make'] = (tag, className) => {
		const node = doc.createElement(tag);
		if (className) node.className = className;
		return node;
	};
	const heading = make('h2');
	const close = make('button', 'xve-icon-button');
	close.type = 'button';
	close.textContent = '×';
	const header = make('header');
	header.append(heading, close);
	const note = make('p', 'xve-pivot-pane-note');
	note.hidden = true;
	const search = make('input');
	search.type = 'search';
	// The group names the checklist; the list inside keeps its own list semantics.
	const group = make('div', 'xve-pivot-pane-group');
	group.setAttribute('role', 'group');
	const list = make('ul', 'xve-pivot-pane-fields');
	group.append(list);
	const areas = make('div', 'xve-pivot-pane-areas');
	const defer = make('input');
	defer.type = 'checkbox';
	const deferLabel = make('label', 'xve-pivot-pane-defer');
	const deferText = make('span');
	deferLabel.append(defer, deferText);
	const update = make('button', 'xve-pivot-pane-update');
	update.type = 'button';
	const footer = make('div', 'xve-pivot-pane-footer');
	footer.append(deferLabel, update);
	const live = make('div', 'xve-pivot-pane-live');
	live.setAttribute('role', 'status');
	live.setAttribute('aria-live', 'polite');
	element.append(header, note, search, group, areas, footer, live);

	/** A deferred layout is held per report with the layout it was made from. */
	const held = new Map<string, { base: PivotFieldLayout; layout: PivotFieldLayout }>();
	const deferred = new Set<string>();
	let focusAt: { area: PivotArea; index: number } | undefined;
	let focusCheck: string | undefined;
	let signature = '';
	let lastSaid = '';
	let opener: Element | null = null;
	let onDismiss: () => void = () => {};

	const say = (message: string) => {
		// The same text again must be announced again: a trailing no-break space changes it.
		const text = message === lastSaid ? `${message} ` : message;
		lastSaid = text;
		live.textContent = '';
		live.textContent = text;
	};
	const disabledReason = (): string | undefined => {
		if (!ctx.readOnly() && (gate.enabled?.(ctx) ?? true)) return undefined;
		return ctx.readOnly()
			? ctx.t('Read-only')
			: (unavailableReason(ctx, gate) ?? ctx.t('Select an editable PivotTable.'));
	};

	const state = (): PaneState | undefined => {
		const selected = selectedPivot(ctx);
		if (!selected) return undefined;
		const key = `${selected.t.sheet}:${selected.pivot.name}`;
		const base = pivotFieldLayout(selected.pivot);
		let layout = base;
		const pending = held.get(key);
		if (pending) {
			// Another edit (a dialog, a collaborator) changed the report under the deferred layout.
			if (pivotLayoutsEqual(pending.base, base)) layout = pending.layout;
			else {
				held.delete(key);
				say(ctx.t('The report changed, so the deferred layout was discarded.'));
			}
		}
		// Date detection reads the source cells, so only a check or move that needs it asks.
		let dates: Set<string> | undefined;
		const context = {
			pivot: selected.pivot,
			get dates() {
				dates ??= new Set([
					...(selected.pivot.dateFields ?? []),
					...pivotGroupableDateFields(selected.t.workbook, selected.t.sheet, selected.pivot),
				]);
				return dates;
			},
		};
		return { ...selected, key, layout, context };
	};

	/** The report may shrink or move; the active cell stays inside it so the pane stays open. */
	const keepActiveCell = (name: string, sheet: number) => {
		const pivot = ctx.workbook()?.sheets[sheet]?.pivotTables?.find((entry) => entry.name === name);
		if (!pivot || selectedPivot(ctx)?.pivot.name === name) return;
		const at = pivot.location.start;
		ctx.selection.set({ active: at, anchor: at, ranges: [{ start: at, end: at }] });
	};

	const write = (current: PaneState, layout: PivotFieldLayout, message: string) => {
		try {
			current.t.session.updatePivotTable(
				current.t.sheet,
				current.pivot.name,
				pivotLayoutPatch(current.pivot, layout),
			);
		} catch (error) {
			focusAt = undefined;
			say(ctx.t(error instanceof Error ? error.message : String(error)));
			return render(true);
		}
		keepActiveCell(current.pivot.name, current.t.sheet);
		say(message);
		render(true);
	};

	const commit: PaneHost['commit'] = (result: PivotFieldResult, message, focus) => {
		const current = state();
		if (!current || disabledReason()) return;
		if ('error' in result) return say(ctx.t(result.error));
		// A move that changes nothing is no edit: no undo step, no rewritten report.
		if (pivotLayoutsEqual(result.layout, current.layout)) return;
		if (focus) focusAt = focus;
		if (deferred.has(current.key)) {
			const base = pivotFieldLayout(current.pivot);
			if (pivotLayoutsEqual(result.layout, base)) held.delete(current.key);
			else held.set(current.key, { base, layout: result.layout });
			say(message);
			return render(true);
		}
		write(current, result.layout, message);
	};

	const host: PaneHost = {
		ctx,
		make,
		state,
		reason: disabledReason,
		areaName: (area) => ctx.t(AREA_LABEL[area]),
		commit,
		say,
		dragged: undefined as Dragged | undefined,
	};
	const actions = areaActions(host);

	const render = (force = false) => {
		const current = state();
		const reason = disabledReason();
		const next = JSON.stringify([
			current?.layout,
			current?.pivot.calculatedField,
			current?.pivot.fields,
			search.value,
			reason,
			ctx.locale(),
			current && held.has(current.key),
			current && deferred.has(current.key),
		]);
		if (!force && next === signature) return;
		signature = next;
		heading.textContent = ctx.t('PivotTable Fields');
		element.setAttribute('aria-label', heading.textContent);
		close.setAttribute('aria-label', ctx.t('Close'));
		close.title = ctx.t('Close');
		search.setAttribute('aria-label', ctx.t('Search fields'));
		search.placeholder = ctx.t('Search');
		group.setAttribute('aria-label', ctx.t('Choose fields to add to report'));
		deferText.textContent = ctx.t('Defer Layout Update');
		update.textContent = ctx.t('Update');
		note.hidden = !reason;
		note.textContent = reason ?? '';
		defer.disabled = !!reason;
		defer.checked = !!current && deferred.has(current.key);
		update.disabled = !!reason || !current || !held.has(current.key);
		list.replaceChildren();
		areas.replaceChildren();
		if (!current) return;
		renderChecklist(host, list, current, search.value, reason, (name) => (focusCheck = name));
		renderAreas(host, actions, areas, current, reason);
		if (focusCheck) {
			const row = [...list.children].find(
				(node) => (node as HTMLElement).dataset.field === focusCheck,
			);
			row?.querySelector('input')?.focus();
			focusCheck = undefined;
		}
		if (focusAt) {
			focusArea(areas, focusAt.area, focusAt.index);
			focusAt = undefined;
		}
	};

	const applyPending = () => {
		const current = state();
		const pending = current && held.get(current.key);
		if (!current || !pending || disabledReason()) return;
		held.delete(current.key);
		write(current, pending.layout, ctx.t('Layout updated.'));
	};
	search.addEventListener('input', () => render());
	defer.addEventListener('change', () => {
		const key = state()?.key;
		if (!key) return;
		if (defer.checked) deferred.add(key);
		else {
			deferred.delete(key);
			applyPending();
		}
		render(true);
	});
	update.addEventListener('click', () => {
		applyPending();
		render(true);
	});
	close.addEventListener('click', () => onDismiss());
	element.addEventListener('keydown', (event) => {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		onDismiss();
	});
	return {
		refresh: () => render(),
		onDismiss(handler: () => void) {
			onDismiss = handler;
		},
		focus(trigger: Element | null) {
			opener = trigger;
			render(true);
			search.focus();
		},
		restoreFocus() {
			if (opener instanceof HTMLElement && opener.isConnected)
				opener.focus({ preventScroll: true });
			else ctx.grid()?.focus();
			opener = null;
		},
	};
}
