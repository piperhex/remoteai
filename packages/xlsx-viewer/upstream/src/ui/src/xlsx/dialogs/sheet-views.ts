import { target, type EditorContext } from 'ooxml-core/xlsx/ui';
import { el, field, listBox, textInput } from './fields';
import { button, showDialog } from './frame';

export function openSheetViews(ctx: EditorContext): Promise<undefined> {
	const t = target(ctx);
	if (!t || ctx.readOnly() || ctx.collaborationActive?.() || t.ws.protection)
		return Promise.resolve(undefined);
	const { ws, sheet, session } = t;
	const current = () =>
		ctx.session() === session &&
		target(ctx)?.ws === ws &&
		!ctx.readOnly() &&
		!ctx.collaborationActive?.() &&
		!ws.protection;
	const report = (error: unknown) =>
		ctx.toast(ctx.t(error instanceof Error ? error.message : String(error)), 'warning');
	const list = listBox(ctx, 'Views:', () => sync());
	const note = el(ctx, 'div', 'xve-note');
	const add = button(ctx, 'Add...');
	const rename = button(ctx, 'Rename view');
	const update = button(ctx, 'Update');
	const remove = button(ctx, 'Delete');
	const selected = () => ws.namedSheetViews?.find((view) => view.id === list.value());
	function sync(): void {
		const view = selected();
		rename.disabled = remove.disabled = !view;
		update.disabled = !view?.filters || !!ws.activeNamedView;
		note.textContent =
			view && !view.filters
				? ctx.t('This sheet view has filters or sorts that cannot be applied here.')
				: ctx.t(
						'Sheet views save filters and value sorts. Return to Default before changing the layout.',
					);
	}
	function refresh(id?: string): void {
		list.setItems([
			['', ctx.t('Default')],
			...(ws.namedSheetViews ?? []).map((view) => [view.id, view.name] as const),
		]);
		list.select(id ?? ws.activeNamedView?.id ?? '');
	}
	async function nameView(existing: boolean) {
		const view = existing ? selected() : undefined;
		if (existing && !view) return;
		const name = textInput(ctx, view?.name ?? '');
		const id = await showDialog<string>(ctx, {
			name: 'sheet-view-name',
			heading: existing ? 'Rename view' : 'Add View',
			body: [field(ctx, 'Name:', name)],
			opened: () => {
				name.focus();
				name.select();
			},
			submit: () => {
				if (!current()) return;
				try {
					return session.saveNamedSheetView(sheet, name.value, view?.id);
				} catch (error) {
					report(error);
					return undefined;
				}
			},
		});
		if (id && current()) refresh(id);
	}
	add.addEventListener('click', () => void nameView(false));
	rename.addEventListener('click', () => void nameView(true));
	update.addEventListener('click', () => {
		const view = selected();
		if (!view || !current()) return;
		try {
			refresh(session.saveNamedSheetView(sheet, view.name, view.id, true));
		} catch (error) {
			report(error);
		}
	});
	remove.addEventListener('click', () => {
		const view = selected();
		if (!view || !current()) return;
		try {
			session.deleteNamedSheetView(sheet, view.id);
			refresh();
		} catch (error) {
			report(error);
		}
	});
	refresh();
	return showDialog<boolean>(ctx, {
		name: 'sheet-view',
		heading: 'Sheet View',
		okLabel: 'Show',
		cancelLabel: 'Close',
		buttons: [add, rename, update, remove],
		body: [list.element, note],
		opened: () => list.element.focus(),
		submit: () => {
			if (!current()) return;
			try {
				session.showNamedSheetView(sheet, list.value() || undefined);
				return true;
			} catch (error) {
				report(error);
				return undefined;
			}
		},
	}).then(() => undefined);
}
