import type { ExternalLink, Workbook } from 'ooxml-core/xlsx';
import { displayAddress, type EditorContext } from 'ooxml-core/xlsx/ui';
import { XLSX_EDITOR_EVENTS } from '../events';
import { pickFile } from '../file-commands';
import { el, field, select, text } from './fields';
import { showDialog } from './frame';
import { callProvider } from './provider-call';

/** A local selection supplies this link's contents only. Pointing the workbook
 * at a different file belongs to Change Source. */
export async function pickLinkFile(ctx: EditorContext, link: ExternalLink) {
	const file = await pickFile(ctx.root);
	if (!file) return;
	const path = /^[a-z][a-z0-9+.-]*:\/\//i.test(link.target)
		? link.target.split(/[?#]/, 1)[0]!
		: link.target;
	const leaf = path.split(/[\\/]/).at(-1) ?? '';
	let expected = leaf;
	try {
		expected = decodeURIComponent(leaf);
	} catch {
		// An ordinary local file name can contain a literal percent sign.
	}
	if (![leaf, expected].some((name) => name.toLowerCase() === file.name.toLowerCase()))
		throw new Error('Choose the linked file or use Change Source to select another workbook.');
	return file;
}

/** Give the linked document its own grid and selection. In particular a
 * workbook-change event from this surface must never reach the saving host. */
async function showSource(ctx: EditorContext, workbook: Workbook, fileName: string) {
	const choices = workbook.sheets.flatMap((sheet, i) =>
		sheet.state === 'visible' ? [[String(i), sheet.name] as const] : [],
	);
	if (!choices.length) throw new Error('The source has no visible sheets.');
	const current = choices.find(([key]) => Number(key) === workbook.activeSheet) ?? choices[0]!;
	const sheet = select(ctx, choices, current[0], true);
	const grid = el(ctx, 'xlsx-editor');
	for (const event of XLSX_EDITOR_EVENTS)
		grid.addEventListener(event, (e) => {
			e.stopPropagation();
			if (e.cancelable) e.preventDefault();
		});
	grid.surfaceOnly = true;
	grid.googleFonts = false;
	grid.readOnly = true;
	grid.locale = ctx.locale();
	grid.style.cssText = 'display:block;width:100%;height:min(52vh,480px);min-height:140px';
	grid.fileName = fileName;
	grid.workbook = workbook;
	grid.activeSheet = Number(current[0]);
	sheet.addEventListener('change', () => {
		grid.activeSheet = Number(sheet.value);
	});
	const name = text(ctx, 'This workbook is read only.');
	name.prepend(fileName + ' · ');
	await showDialog<never>(ctx, {
		name: 'linked-workbook',
		heading: 'Open Source',
		wide: true,
		okLabel: null,
		body: [name, field(ctx, 'Sheet:', sheet), grid],
		opened: () => sheet.focus(),
	});
}

/** Inspect only the explicitly requested file, without changing the current
 * workbook's link cache. A picked file says nothing about a remote path. */
export async function inspectLink(
	ctx: EditorContext,
	workbook: Workbook,
	index: number,
	link: ExternalLink,
	open: boolean,
	current: () => boolean,
): Promise<string | undefined> {
	const provider = ctx.dataSources?.()?.linkedWorkbooks;
	const file = provider
		? await callProvider((signal) => provider.resolve({ target: link.target, index, signal }))
		: await pickLinkFile(ctx, link);
	if (!current()) return;
	if (!file) return provider ? ctx.t('Error: the source could not be found.') : undefined;
	const { loadWorkbook, readLinkedValues } = await import('ooxml-core/xlsx/load');
	if (!current()) return;
	const fileName = file.name || displayAddress(link.target);
	if (open) {
		const linked = await loadWorkbook(file.bytes, { fileName });
		if (current()) await showSource(ctx, linked, fileName);
		return;
	}
	const cache = await readLinkedValues(workbook, index, file.bytes, fileName);
	if (!current()) return;
	const missing = cache.sheetNames.filter((_, i) => cache.sheets[i]?.refreshError);
	if (missing.length)
		return ctx.t('Missing sheets in {file}: {sheets}', {
			file: fileName,
			sheets: missing.join(', '),
		});
	return provider
		? ctx.t('Source available.')
		: ctx.t('Selected file is readable: {file}', { file: fileName });
}
