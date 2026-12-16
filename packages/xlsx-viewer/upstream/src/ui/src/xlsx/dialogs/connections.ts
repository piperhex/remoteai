// Data > Queries & Connections: the connections of the workbook with their query tables, Connection
// Properties (name, description, refresh on open, every N minutes, background), Refresh through the
// host's data provider, and Delete. Power Query (M) queries are listed by name and kept untouched:
// they run only in Microsoft Excel.
import {
	ConnectionError,
	REFRESH_MAX_COLUMNS,
	REFRESH_MAX_ROWS,
	RefreshError,
	applyConnectionData,
	connectionMessage,
	connectionsOf,
	deleteConnection,
	queryTargets,
	setConnectionProperties,
} from 'ooxml-core/xlsx/links';
import type { DataConnection } from 'ooxml-core/xlsx';
import { dataEditBlock, displayAddress, target } from 'ooxml-core/xlsx/ui';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import type { ConnectionDescriptor } from 'ooxml-core/embedding';
import {
	checkbox,
	el,
	field,
	invalid,
	listBox,
	numberInput,
	text,
	textArea,
	textInput,
} from './fields';
import { button, showDialog } from './frame';
import { confirmDialog } from './prompts';
import { callProvider } from './provider-call';

type Target = NonNullable<ReturnType<typeof target>>;

const NO_PROVIDER =
	'Refreshing a connection needs the host to provide its data (customization.dataSources.connections).';

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const describeConnection = (c: DataConnection): ConnectionDescriptor => ({
	id: c.id,
	name: c.name,
	kind: c.kind,
	...(c.description ? { description: c.description } : {}),
	...(c.source ? { source: c.source } : {}),
	...(c.queryName ? { queryName: c.queryName } : {}),
});

function requireCurrent(ctx: EditorContext, t: Target, connection: DataConnection) {
	const blocked = dataEditBlock(ctx);
	if (blocked) throw new Error(blocked);
	if (ctx.session() !== t.session || !connectionsOf(t.workbook).includes(connection))
		throw new Error('This query table cannot be refreshed.');
}

/** Refreshes one connection through the host provider; returns a summary line key and vars. */
export async function refreshConnection(
	ctx: EditorContext,
	t: Target,
	connection: DataConnection,
): Promise<{ ok: boolean; message: string }> {
	const provider = ctx.dataSources?.()?.connections;
	const blocked = dataEditBlock(ctx);
	if (blocked) return { ok: false, message: ctx.t(blocked) };
	if (!provider) return { ok: false, message: ctx.t(NO_PROVIDER) };
	const descriptor = describeConnection(connection);
	if (provider.canRefresh && !provider.canRefresh(descriptor))
		return { ok: false, message: ctx.t('The host cannot refresh this connection.') };
	const targets = queryTargets(t.workbook, connection.id);
	if (!targets.length) return { ok: false, message: ctx.t('No query table uses this connection.') };
	if (targets.some((target) => target.disabled))
		return { ok: false, message: ctx.t('This query table cannot be refreshed.') };
	try {
		requireCurrent(ctx, t, connection);
		let changed = false;
		const stop = t.session.onChange(() => {
			changed = true;
		});
		const result = await callProvider((signal) =>
			provider.refresh({
				connection: descriptor,
				maxRows: REFRESH_MAX_ROWS,
				maxColumns: REFRESH_MAX_COLUMNS,
				signal,
			}),
		).finally(stop);
		requireCurrent(ctx, t, connection);
		if (changed || ctx.dataSources?.()?.connections !== provider)
			throw new Error(
				'The workbook changed during refresh. Refresh again to use the current data.',
			);
		const outcomes = applyConnectionData(t.session, connection.id, result);
		const rows = outcomes.reduce((n, o) => n + o.rows, 0);
		return {
			ok: true,
			message:
				ctx.t('{name}: {rows} row(s) loaded.', { name: connection.name, rows }) +
				(outcomes.some((o) => o.truncated)
					? ` ${ctx.t('Some data was cut to fit the limits.')}`
					: ''),
		};
	} catch (error) {
		const text = error instanceof RefreshError ? error.message : messageOf(error);
		const where = error instanceof RefreshError && error.cell ? ` (${error.cell})` : '';
		return { ok: false, message: `${connection.name}: ${ctx.t(text)}${where}` };
	}
}

/** Connection Properties. */
async function properties(ctx: EditorContext, t: Target, c: DataConnection): Promise<boolean> {
	const name = textInput(ctx, c.name);
	const description = textArea(ctx, c.description ?? '', 3);
	const background = checkbox(ctx, 'Enable background refresh', c.background);
	const every = checkbox(ctx, 'Refresh every', c.interval !== undefined);
	const minutes = numberInput(ctx, c.interval ?? 60, 1, 32767);
	minutes.setAttribute('aria-label', ctx.t('minutes'));
	const unit = el(ctx, 'span', 'xve-field-label');
	unit.textContent = ctx.t('minutes');
	const onLoad = checkbox(ctx, 'Refresh data when opening the file', c.refreshOnLoad);
	const interval = el(ctx, 'div', 'xve-row');
	interval.append(every.wrapper, minutes, unit);
	const done = await showDialog<boolean>(ctx, {
		name: 'connection-properties',
		heading: 'Connection Properties',
		body: [
			field(ctx, 'Connection name:', name),
			field(ctx, 'Description:', description),
			background.wrapper,
			interval,
			onLoad.wrapper,
		],
		opened: () => name.focus(),
		submit: () => {
			name.removeAttribute('aria-invalid');
			try {
				requireCurrent(ctx, t, c);
				setConnectionProperties(t.session, c.id, {
					name: name.value,
					description: description.value,
					background: background.input.checked,
					refreshOnLoad: onLoad.input.checked,
					interval: every.input.checked ? Number(minutes.value) : null,
				});
				return true;
			} catch (error) {
				if (error instanceof ConnectionError)
					return invalid(ctx, error.problem === 'interval' ? minutes : name, error.message);
				throw error;
			}
		},
	});
	return done === true;
}

export function openConnections(ctx: EditorContext): Promise<undefined> {
	const found = target(ctx);
	if (!found) return Promise.resolve(undefined);
	const t: Target = found;
	const list = listBox(ctx, 'Connections', () => sync());
	const details = el(ctx, 'div', 'xve-note');
	details.setAttribute('role', 'status');
	const power = text(
		ctx,
		'Power Query (M) queries are kept in the file but run only in Microsoft Excel. Refreshing needs data from the host.',
	);
	const props = button(ctx, 'Properties...');
	const refresh = button(ctx, 'Refresh');
	const del = button(ctx, 'Delete');
	const provider = ctx.dataSources?.()?.connections;
	const all = (): readonly DataConnection[] => connectionsOf(t.workbook);
	const chosen = (): DataConnection | undefined => {
		const id = Number(list.value());
		return all().find((c) => c.id === id);
	};
	let last = '';
	function sync(): void {
		const c = chosen();
		const blocked = dataEditBlock(ctx);
		const reason = blocked ? ctx.t(blocked) : '';
		props.disabled = !c || !!blocked;
		del.disabled = !c || !!blocked || !!c.usedElsewhere;
		props.title = reason;
		del.title = reason || (c?.usedElsewhere ? ctx.t(connectionMessage('in-use')) : '');
		const targets = c ? queryTargets(t.workbook, c.id) : [];
		const disabled = targets.some((target) => target.disabled);
		const usable = !!c && !!provider && !blocked && targets.length > 0 && !disabled;
		refresh.disabled = !usable;
		refresh.title = reason
			? reason
			: !provider
				? ctx.t(NO_PROVIDER)
				: disabled
					? ctx.t('This query table cannot be refreshed.')
					: c && !usable
						? ctx.t('No query table uses this connection.')
						: '';
		if (!c) {
			details.textContent = ctx.t('This workbook has no data connections.');
			return;
		}
		const parts = [
			`${ctx.t('Type')}: ${ctx.t(c.powerQuery ? 'Power Query' : c.kind)}`,
			c.queryName ? `${ctx.t('Query')}: ${c.queryName}` : '',
			c.source ? `${ctx.t('Source')}: ${displayAddress(c.source)}` : '',
			c.queryTables.length ? `${ctx.t('Loaded to')}: ${c.queryTables.join(', ')}` : '',
			c.description ?? '',
			last,
		].filter(Boolean);
		details.textContent = parts.join('. ');
	}
	const rebuild = (): void => {
		const keep = list.value();
		list.setItems(all().map((c) => [String(c.id), c.name] as const));
		if (all().length)
			list.select(
				keep !== undefined && all().some((c) => String(c.id) === keep)
					? keep
					: String(all()[0]?.id),
			);
		sync();
	};
	props.addEventListener('click', () => {
		const c = chosen();
		if (c) void properties(ctx, t, c).then(rebuild);
	});
	refresh.addEventListener('click', () => {
		const c = chosen();
		if (!c) return;
		refresh.disabled = true;
		void refreshConnection(ctx, t, c).then((result) => {
			last = result.message;
			ctx.toast(result.message, result.ok ? 'info' : 'warning');
			rebuild();
		});
	});
	del.addEventListener('click', () => {
		const c = chosen();
		if (!c) return;
		void confirmDialog(ctx, {
			heading: 'Delete Connection',
			message: c.queryTables.length
				? 'Deleting this connection stops its query tables from refreshing. The data stays in the sheet. You can undo this.'
				: 'Delete this connection? You can undo this.',
			okLabel: 'Delete',
		}).then((ok) => {
			if (!ok) return;
			try {
				requireCurrent(ctx, t, c);
				deleteConnection(t.session, c.id);
			} catch (error) {
				ctx.toast(ctx.t(messageOf(error)), 'warning');
			}
			last = '';
			rebuild();
		});
	});
	rebuild();
	return showDialog<boolean>(ctx, {
		name: 'queries-connections',
		heading: 'Queries & Connections',
		okLabel: null,
		cancelLabel: 'Close',
		wide: true,
		buttons: [props, refresh, del],
		body: [list.element, details, power],
		opened: () => list.element.focus(),
	}).then(() => undefined);
}
