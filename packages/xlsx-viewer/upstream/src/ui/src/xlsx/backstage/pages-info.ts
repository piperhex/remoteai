/** File > Info: name and save state, compatibility notes, properties and workbook facts. */
import {
	recoverableWorksheetModules,
	type Workbook,
	type WorkbookProperties,
} from 'ooxml-core/xlsx';
import { binaryCopyExtension } from '../file-commands';
import {
	card,
	facts,
	heading,
	labelled,
	noteList,
	paragraph,
	primary,
	type PageContext,
} from './parts';
import { customProperties } from './properties-custom';
import { signaturePanel } from '../../notices/signature-chrome';

type T = PageContext['t'];

/** Notes about what this editor does with the opened format (shown on Info and on load). */
export function formatNotes(workbook: Workbook, t: T): string[] {
	if (workbook.format === 'xls' && workbook.legacyAddin)
		return [
			t(
				'Save converts this add-in to an .xlam copy. Keep the original .xla file for features that cannot be converted.',
			),
		];
	if (workbook.format === 'xls')
		return [
			workbook.vba?.trusted
				? t(
						'Save creates an .xlsm copy with the VBA project. Keep the original Excel 97-2003 file for features that cannot be converted.',
					)
				: t(
						'Save converts this Excel 97-2003 file to .xlsx. Keep the original for features that cannot be converted.',
					),
		];
	if (workbook.format === 'xlsb')
		return [
			workbook.vba?.trusted
				? t(
						'Save creates a macro-enabled workbook (.xlsm) with the VBA project and leaves the original .xlsb unchanged.',
					)
				: t(
						'This workbook was opened from an Excel Binary Workbook (.xlsb). Save writes an Excel Workbook (.xlsx); the original .xlsb file is not changed.',
					),
		];
	if (workbook.format === 'csv')
		return [
			t(
				'This workbook was opened from a CSV file, which keeps values only. Save writes an Excel Workbook (.xlsx); use Export to write CSV.',
			),
		];
	return [];
}

/** Notes about content that is kept but not shown or run as Excel would. */
export function contentNotes(workbook: Workbook, t: T): string[] {
	const notes: string[] = [];
	const sheets = workbook.sheets;
	if (sheets.some((sheet) => sheet.drawings.some((d) => d.kind === 'formControl' && d.activeX)))
		notes.push(
			t(
				'ActiveX controls are drawn from their saved picture and kept in the file, but they do not run in this editor.',
			),
		);
	if (sheets.some((sheet) => sheet.namedSheetViews?.length))
		notes.push(t('Use Sheet View on the View tab to switch between saved filters.'));
	return notes;
}

/** Every note for Info: the format notes, then what the loader reported. */
export function compatibilityNotes(workbook: Workbook, t: T): string[] {
	return [...formatNotes(workbook, t), ...contentNotes(workbook, t), ...workbook.warnings];
}

type TextProperty = {
	[K in keyof WorkbookProperties]-?: WorkbookProperties[K] extends string | undefined ? K : never;
}[keyof WorkbookProperties];
/** The properties Info shows at first, as Word does; the rest open with Show all properties. */
const PROPERTY_FIELDS: ReadonlyArray<readonly [TextProperty, string]> = [
	['title', 'Title'],
	['subject', 'Subject'],
	['creator', 'Author'],
	['keywords', 'Tags'],
	['description', 'Comments'],
];
const MORE_PROPERTY_FIELDS: ReadonlyArray<readonly [TextProperty, string]> = [
	['category', 'Category'],
	['contentStatus', 'Content status'],
	['company', 'Company'],
	['manager', 'Manager'],
	['hyperlinkBase', 'Hyperlink base'],
];

const FORMAT_NAMES: Record<Workbook['format'], string> = {
	xlsx: 'Excel Workbook (.xlsx)',
	xlsm: 'Excel Macro-Enabled Workbook (.xlsm)',
	xltx: 'Excel Template (.xltx)',
	xltm: 'Excel Macro-Enabled Template (.xltm)',
	xlam: 'Excel Add-In (.xlam)',
	xls: 'Excel 97-2003 Workbook (.xls)',
	xlsb: 'Excel Binary Workbook (.xlsb)',
	csv: 'CSV (Comma delimited)',
	ods: 'OpenDocument Spreadsheet (.ods)',
	new: 'New workbook',
};

function countCells(workbook: Workbook): { cells: number; formulas: number } {
	let cells = 0;
	let formulas = 0;
	for (const sheet of workbook.sheets)
		for (const row of sheet.rows.values())
			for (const cell of row.values()) {
				cells++;
				if (cell.formula) formulas++;
			}
	return { cells, formulas };
}

function propertyInputs(
	page: PageContext,
	workbook: Workbook,
	fields: ReadonlyArray<readonly [TextProperty, string]>,
): HTMLElement {
	const { doc, host, t } = page;
	const list = doc.createElement('div');
	list.className = 'xve-backstage-property-fields';
	for (const [key, label] of fields) {
		const input = doc.createElement('input');
		input.type = 'text';
		input.value = workbook.properties[key] ?? '';
		input.readOnly = host.ctx.readOnly();
		input.addEventListener('change', () => host.setProperty(key, input.value));
		list.append(labelled(page, t(label), input));
	}
	return list;
}

/** Title to Comments, then a toggle for the rest and the custom properties (Excel's link). */
function properties(page: PageContext, workbook: Workbook): HTMLElement[] {
	const { doc, t } = page;
	const more = doc.createElement('div');
	more.className = 'xve-backstage-more-properties';
	more.id = 'xve-backstage-more-properties';
	more.hidden = true;
	more.append(
		propertyInputs(page, workbook, MORE_PROPERTY_FIELDS),
		customProperties(page, workbook),
	);
	const toggle = doc.createElement('button');
	toggle.type = 'button';
	toggle.className = 'xve-backstage-link';
	toggle.setAttribute('aria-controls', more.id);
	const sync = () => {
		toggle.textContent = t(more.hidden ? 'Show all properties' : 'Show fewer properties');
		toggle.setAttribute('aria-expanded', String(!more.hidden));
	};
	toggle.addEventListener('click', () => {
		more.hidden = !more.hidden;
		sync();
	});
	sync();
	return [propertyInputs(page, workbook, PROPERTY_FIELDS), more, toggle];
}

/** Protect Workbook as a Word-style card: what a save writes, and the password actions. */
function protectCard(page: PageContext): HTMLElement | null {
	const { doc, host, t } = page;
	if (!host.setPassword) return null;
	const protectedSave = host.passwordProtected?.() ?? false;
	const actions = doc.createElement('div');
	actions.className = 'xve-backstage-actions';
	const encrypt = primary(
		page,
		t(protectedSave ? 'Change password' : 'Encrypt Workbook'),
		() => void host.setPassword?.(),
	);
	encrypt.disabled = host.ctx.readOnly();
	actions.append(encrypt);
	if (protectedSave) {
		const remove = primary(page, t('Remove password'), () => host.removePassword?.());
		remove.disabled = host.ctx.readOnly();
		actions.append(remove);
	}
	return card(
		page,
		t('Protect Workbook'),
		t(
			protectedSave
				? 'Excel saves are encrypted with the password set for this workbook. CSV exports are not encrypted.'
				: 'Saving writes this workbook without a password. Set a password here to encrypt Excel saves.',
		),
		actions,
	);
}

function worksheetRecovery(page: PageContext, workbook: Workbook) {
	const { host, t } = page;
	const { ctx } = host;
	const modules = recoverableWorksheetModules(workbook);
	if (!modules.length) return;
	const session = ctx.session();
	const editable = () =>
		session?.recoverWorksheetModules &&
		ctx.session() === session &&
		ctx.workbook() === workbook &&
		!ctx.readOnly() &&
		!workbook.structureLocked &&
		!ctx.isCollaborating?.() &&
		!ctx.collaborationActive?.();
	const restore = primary(page, t('Attach to blank sheets'), () => {
		if (!editable() || !session?.recoverWorksheetModules) return;
		const current = recoverableWorksheetModules(workbook);
		if (
			current.length !== modules.length ||
			current.some((item, i) => item.id !== modules[i]?.id)
		) {
			renderInfo(page);
			return;
		}
		try {
			const index = session.recoverWorksheetModules();
			if (ctx.session() !== session) return;
			ctx.setActiveSheet(index);
			host.close();
		} catch (error) {
			ctx.toast(t(error instanceof Error ? error.message : String(error)), 'warning');
		}
	});
	restore.disabled = !editable();
	const message = t(
		'Use Undo to restore deleted sheets and their data. Attaching VBA to blank sheets recovers only the code.',
	);
	return card(
		page,
		t('Recover worksheet VBA'),
		`${message} (${modules.map((m) => m.name).join(', ')})`,
		restore,
	);
}

export function renderInfo(page: PageContext): void {
	const { host, t, doc, content } = page;
	const workbook = host.ctx.workbook();
	const state = host.saveState();
	const status =
		state === 'dirty'
			? 'Unsaved changes'
			: state === 'saved-local'
				? 'Saved to this device'
				: 'Saved';
	const title = heading(page, host.fileName());
	title.classList.add('xve-backstage-title');
	const left = doc.createElement('div');
	left.append(
		title,
		paragraph(page, t(status), 'xve-backstage-muted'),
		...signaturePanel(doc, workbook?.signatures, host.ctx.locale()),
	);
	const protect = workbook ? protectCard(page) : null;
	if (protect) left.append(protect);
	const recovery = workbook && worksheetRecovery(page, workbook);
	if (recovery) left.append(recovery);
	left.append(
		heading(page, t('Inspect Workbook'), 'h3'),
		paragraph(page, t('Compatibility notes'), 'xve-backstage-muted'),
		noteList(
			page,
			workbook ? compatibilityNotes(workbook, t) : [],
			t('No compatibility notes for this workbook.'),
		),
	);
	const right = doc.createElement('aside');
	right.className = 'xve-backstage-properties';
	right.append(heading(page, t('Properties'), 'h3'));
	if (workbook) {
		const { cells, formulas } = countCells(workbook);
		const pivots = workbook.sheets.reduce((n, sheet) => n + (sheet.pivotTables?.length ?? 0), 0);
		left.append(
			heading(page, t('Manage Workbook'), 'h3'),
			facts(page, [
				['Sheets', String(workbook.sheets.length)],
				['Cells with content', String(cells)],
				['Formulas', String(formulas)],
				['Defined names', String(workbook.definedNames.length)],
				['PivotTables', String(pivots)],
			]),
		);
		const stamp = (value: string | undefined) =>
			value ? new Date(value).toLocaleString(host.ctx.locale()) : '-';
		right.append(
			...properties(page, workbook),
			facts(page, [
				[
					'Format',
					binaryCopyExtension(host.fileName(), workbook) === 'xla'
						? t('Excel 97-2003 Add-In (.xla)')
						: t(FORMAT_NAMES[workbook.format]),
				],
				['Created', stamp(workbook.properties.created)],
				['Last modified', stamp(workbook.properties.modified)],
			]),
		);
	}
	const layout = doc.createElement('div');
	layout.className = 'xve-backstage-columns';
	layout.append(left, right);
	content.replaceChildren(heading(page, t('Info')), layout);
}
