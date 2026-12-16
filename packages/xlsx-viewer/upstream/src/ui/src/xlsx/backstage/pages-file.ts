/** File > New, Open, Save As, Print and Export. */
import {
	binaryCopyExtension,
	currentExtension,
	saveExtension,
	withExtension,
} from '../file-commands';
import { printRange } from '../print';
import {
	card,
	facts,
	heading,
	labelled,
	paragraph,
	primary,
	runFile,
	type PageContext,
} from './parts';
import { TEMPLATES } from 'ooxml-core/xlsx/ui';
import { formatRange, hasDetachedVbaEdits } from 'ooxml-core/xlsx';

function tile(
	page: PageContext,
	label: string,
	run: () => void,
	template?: string,
): HTMLButtonElement {
	const { doc } = page;
	const button = doc.createElement('button');
	button.type = 'button';
	button.className = 'xve-backstage-tile';
	const preview = doc.createElement('span');
	preview.className = 'xve-backstage-tile-preview';
	if (template) preview.dataset.template = template;
	const text = doc.createElement('span');
	text.textContent = label;
	button.append(preview, text);
	button.setAttribute('aria-label', label);
	button.addEventListener('click', run);
	return button;
}

export function renderNew(page: PageContext): void {
	const { t, host, doc } = page;
	const tiles = doc.createElement('div');
	tiles.className = 'xve-backstage-tiles';
	tiles.append(tile(page, t('Blank workbook'), runFile(page, 'new')));
	for (const template of TEMPLATES) {
		const button = tile(
			page,
			t(template.label),
			() => {
				host.close();
				host.newFromTemplate(template.id);
			},
			template.id,
		);
		button.title = t(template.description);
		tiles.append(button);
	}
	page.content.replaceChildren(heading(page, t('New')), tiles);
}

export function renderSaveAs(page: PageContext): void {
	const { t, host, doc } = page;
	const name = doc.createElement('input');
	name.type = 'text';
	name.value = host.fileName().replace(/\.[^.]+$/, '');
	const format = doc.createElement('select');
	const workbook = host.ctx.workbook();
	const source = currentExtension(host.fileName(), workbook);
	const binary = binaryCopyExtension(host.fileName(), workbook);
	const pending = host.ctx.hasVbaEdits?.();
	const workbookExtension =
		pending && source !== 'xlam'
			? source === 'xltm' || source === 'xltx'
				? 'xltm'
				: 'xlsm'
			: source;
	const labels = {
		ods: 'OpenDocument Spreadsheet (*.ods)',
		fods: 'Flat OpenDocument Spreadsheet (*.fods)',
		xlsm: 'Excel Macro-Enabled Workbook (*.xlsm)',
		xltx: 'Excel Template (*.xltx)',
		xltm: 'Excel Macro-Enabled Template (*.xltm)',
		xlam: 'Excel Add-In (*.xlam)',
		xlsx: 'Excel Workbook (*.xlsx)',
	} as const;
	// Preserve the source first. Offer conversion without adding or silently discarding VBA.
	const macro = pending || saveExtension('', workbook, 'workbook') === 'xlsm';
	const workbookFormats = new Set<keyof typeof labels>([
		workbookExtension,
		macro ? 'xlsm' : 'xlsx',
		macro ? 'xltm' : 'xltx',
		'xlam',
		'ods',
		'fods',
	]);
	format.append(
		...[...workbookFormats].map((extension) => new Option(t(labels[extension]), extension)),
		new Option(t('CSV UTF-8 (Comma delimited) (*.csv), current sheet only'), 'csv'),
	);
	if (
		(binary === 'xls' || binary === 'xla') &&
		(!pending ||
			(workbook?.legacyVbaCopy && workbook.vba?.trusted && !hasDetachedVbaEdits(workbook)))
	)
		format.append(
			new Option(
				binary === 'xla' ? t('Excel 97-2003 Add-In (.xla)') : t('Excel 97-2003 Workbook (.xls)'),
				binary,
			),
		);
	if (
		workbook?.format === 'xlsb' &&
		!workbook.signatures &&
		!workbook.vba?.suspicious &&
		(!pending || (workbook.vba?.trusted && !workbook.vba.signed && !hasDetachedVbaEdits(workbook)))
	)
		format.append(new Option(t('Excel Binary Workbook (.xlsb)'), 'xlsb'));
	const save = () => {
		const base = name.value.trim();
		if (!base) return;
		const csv = format.value === 'csv';
		runFile(page, csv ? 'exportCsv' : 'saveAs', withExtension(base, csv ? 'csv' : format.value))();
	};
	name.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') save();
	});
	page.content.replaceChildren(
		heading(page, t('Save As')),
		paragraph(page, t('Save a copy of this workbook to your device.'), 'xve-backstage-muted'),
		labelled(page, t('File name'), name),
		labelled(page, t('Format'), format),
		primary(page, t('Save'), save),
	);
}

export function renderPrint(page: PageContext): void {
	const { t, host } = page;
	const workbook = host.ctx.workbook();
	const sheet = host.ctx.activeSheet();
	const area = workbook ? printRange(workbook, sheet) : undefined;
	const hasPrintArea = Boolean(workbook?.sheets[sheet]?.pageSetup?.printArea);
	page.content.replaceChildren(
		heading(page, t('Print')),
		primary(page, t('Print'), runFile(page, 'print')),
		facts(page, [
			['Sheet', workbook?.sheets[sheet]?.name ?? '-'],
			[hasPrintArea ? 'Print area' : 'Used range', area ? formatRange(area) : t('Empty sheet')],
		]),
		paragraph(
			page,
			t(
				'Browser printing includes page setup, manual breaks, leading print titles and header/footer fields. Drawings and unsupported formatting are preserved but not rendered.',
			),
			'xve-backstage-muted',
		),
	);
}

export function renderExport(page: PageContext): void {
	const { t } = page;
	page.content.replaceChildren(
		heading(page, t('Export')),
		card(
			page,
			t('Create a PDF'),
			t('Opens the print dialog; choose Save as PDF as the destination.'),
			primary(page, t('Create PDF'), runFile(page, 'print')),
		),
		card(
			page,
			t('Save a copy as XLSX'),
			t('Download the workbook as an Excel .xlsx file.'),
			primary(page, t('Save a copy as XLSX'), runFile(page, 'export')),
		),
		card(
			page,
			t('Export the current sheet as CSV'),
			t('Download the values of the current sheet as CSV UTF-8, as the cells display them.'),
			primary(page, t('Export as CSV'), runFile(page, 'exportCsv')),
		),
	);
}
