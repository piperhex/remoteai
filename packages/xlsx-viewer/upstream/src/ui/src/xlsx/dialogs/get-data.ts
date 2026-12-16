// Data > Get Data > From Text/CSV and From Workbook: a file the user picks becomes a new sheet
// holding a table. Reuses the CSV and workbook loaders; formulas, macros and links in the file are
// not imported.
import type { GetDataResult } from 'ooxml-core/xlsx/load';
import { target } from 'ooxml-core/xlsx/ui';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { pickFile } from '../file-commands';
import { csvImportOptions } from '../csv-preferences';
import { field, select } from './fields';
import { showDialog } from './frame';

const ACCEPT = { text: '.csv,.tsv,.txt', workbook: '.xlsx,.xlsm,.xlsb,.xls' } as const;

function showConversionWarnings(ctx: EditorContext, warnings: readonly string[]): void {
	const doc = ctx.host.ownerDocument;
	const list = doc.createElement('ul');
	list.className = 'xve-checklist';
	const shown = warnings.slice(0, 20);
	for (const warning of shown) {
		const item = doc.createElement('li');
		item.textContent = warning;
		list.append(item);
	}
	const body: HTMLElement[] = [list];
	if (shown.length < warnings.length) {
		const more = doc.createElement('p');
		more.textContent = ctx.t('Showing {shown} of {count} conversion warnings.', {
			shown: shown.length,
			count: warnings.length,
		});
		body.push(more);
	}
	void showDialog(ctx, {
		name: 'csv-conversions',
		heading: 'CSV conversion warnings',
		body,
		okLabel: null,
	});
}

export async function openGetData(
	ctx: EditorContext,
	props: { kind?: 'text' | 'workbook' },
): Promise<undefined> {
	const t = target(ctx);
	if (!t) return undefined;
	const kind = props.kind ?? 'text';
	const file = await pickFile(ctx.root, ACCEPT[kind]);
	if (!file) return undefined;
	try {
		const { loadWorkbook, importAsTable } = await import('ooxml-core/xlsx/load');
		const source = await loadWorkbook(file.bytes, {
			fileName: file.name,
			csv: csvImportOptions(),
		});
		let sheet: number | undefined;
		const named = source.sheets.filter((s) => s.rows.size > 0);
		if (kind === 'workbook' && named.length > 1) {
			const picker = select(
				ctx,
				named.map((s) => [String(source.sheets.indexOf(s)), s.name] as const),
				undefined,
				true,
			);
			const chosen = await showDialog<number>(ctx, {
				name: 'get-data-sheet',
				heading: 'Select Sheet',
				body: [field(ctx, 'Sheet:', picker)],
				opened: () => picker.focus(),
				submit: () => Number(picker.value),
			});
			if (chosen === undefined) return undefined;
			sheet = chosen;
		}
		if (target(ctx)?.session !== t.session) return undefined;
		const result: GetDataResult = importAsTable(
			t.session,
			source,
			sheet === undefined ? {} : { sheet },
		);
		t.session.workbook.activeSheet = result.sheet;
		ctx.setActiveSheet(result.sheet);
		ctx.toast(
			ctx.t(
				result.truncated ? 'Loaded {name}; some data was cut to fit the limits.' : 'Loaded {name}.',
				{
					name: file.name,
				},
			),
			result.truncated ? 'warning' : 'info',
		);
		if (source.format === 'csv' && source.warnings.length)
			showConversionWarnings(ctx, source.warnings);
	} catch (error) {
		const { GetDataError } = await import('ooxml-core/xlsx/load');
		const message =
			error instanceof GetDataError
				? error.message
				: `${ctx.t('The file could not be loaded.')} ${error instanceof Error ? error.message : ''}`;
		ctx.toast(ctx.t(message.trim()), 'warning');
	}
	return undefined;
}
