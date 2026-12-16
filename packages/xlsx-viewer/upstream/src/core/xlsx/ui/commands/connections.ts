// Data > Queries & Connections (Queries & Connections, Refresh All, Edit Links) and Get Data. The
// dialogs load on demand; data comes only from what the user picks or the host supplies.
import { externalLinksOf } from '../../links/external-eval';
import type { Command } from '../commands';
import { icon } from './icons';
import { editing, hasWorkbook, viewing } from './util';

const NO_POWER_QUERY =
	'This editor reads local files only; other data sources need Power Query in Microsoft Excel.';

/** A Get Data source this editor cannot run, shown disabled with the reason. */
const unsupportedSource = (id: string, label: string): Command =>
	viewing({
		id: `data.get-data-${id}`,
		label,
		enabled: () => false,
		unavailable: NO_POWER_QUERY,
		run: () => undefined,
	});

export function connectionCommands(): Command[] {
	return [
		editing({
			id: 'data.get-data-text',
			label: 'From Text/CSV',
			icon: icon('getData'),
			run: (ctx) => void ctx.dialogs.open('get-data', { kind: 'text' }),
		}),
		editing({
			id: 'data.get-data-workbook',
			label: 'From Workbook',
			icon: icon('getData'),
			run: (ctx) => void ctx.dialogs.open('get-data', { kind: 'workbook' }),
		}),
		unsupportedSource('web', 'From Web'),
		unsupportedSource('database', 'From Database'),
		unsupportedSource('other', 'From Other Sources'),
		viewing({
			id: 'data.queries-connections',
			label: 'Queries & Connections',
			icon: icon('connections'),
			description: 'Show the data connections and queries of this workbook.',
			enabled: hasWorkbook,
			run: (ctx) => void ctx.dialogs.open('queries-connections'),
		}),
		editing({
			id: 'data.refresh-all',
			label: 'Refresh All',
			icon: icon('refreshAll'),
			description: 'Refresh connections (when the host provides data), pivots and formulas.',
			run: (ctx) => void ctx.dialogs.open('refresh-all'),
		}),
		viewing({
			id: 'data.edit-links',
			label: 'Edit Links',
			icon: icon('editLinks'),
			description: 'Update, change or break the links to other workbooks.',
			enabled: (ctx) => {
				const workbook = ctx.workbook();
				return !!workbook && externalLinksOf(workbook).length > 0;
			},
			unavailable: 'This workbook has no links to other files.',
			run: (ctx) => void ctx.dialogs.open('edit-links'),
		}),
	];
}
