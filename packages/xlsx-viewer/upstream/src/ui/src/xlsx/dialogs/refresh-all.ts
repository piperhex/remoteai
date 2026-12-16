// Data > Refresh All: refreshes every connection the host can supply data for, then the
// PivotTables, then recalculates. Without a data provider only the last two happen.
import { connectionsOf, queryTargets } from 'ooxml-core/xlsx/links';
import { dataEditBlock, target } from 'ooxml-core/xlsx/ui';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { refreshConnection } from './connections';

export async function refreshAll(ctx: EditorContext): Promise<undefined> {
	const t = target(ctx);
	if (!t) return undefined;
	const provider = ctx.dataSources?.()?.connections;
	const failures: string[] = [];
	let refreshed = 0;
	const blocked = dataEditBlock(ctx);
	if (provider && !blocked) {
		for (const connection of connectionsOf(t.workbook)) {
			if (!queryTargets(t.workbook, connection.id).length) continue;
			const result = await refreshConnection(ctx, t, connection);
			if (result.ok) refreshed++;
			else failures.push(result.message);
		}
	}
	try {
		t.session.refreshAllPivotTables();
	} catch {
		// A workbook without refreshable PivotTables has nothing to refresh.
	}
	t.session.calculateNow({ full: true });
	ctx.requestRender();
	if (failures.length) ctx.toast(failures[0] ?? '', 'warning');
	else if (refreshed)
		ctx.toast(ctx.t('Refreshed {count} connection(s).', { count: refreshed }), 'info');
	else if (blocked && connectionsOf(t.workbook).length) ctx.toast(ctx.t(blocked), 'info');
	else if (!provider && connectionsOf(t.workbook).length)
		ctx.toast(
			ctx.t('Recalculated. Connections were not refreshed because the host provides no data.'),
			'info',
		);
	return undefined;
}
