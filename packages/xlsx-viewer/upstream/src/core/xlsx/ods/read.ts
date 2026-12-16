// Reads an OpenDocument Spreadsheet (.ods package or flat .fods) into the shared workbook model.
import { declaredEntrySize, openZip } from '../../opc/zip-limits';
import { decodeXmlBytes, parseReadOnlyXml } from '../../xml/index';
import {
	WorkbookTooLargeError,
	resolveLoadLimits,
	zipLimitsFor,
	type XlsxLoadLimits,
} from '../read/limits';
import { createWorkbook } from '../workbook';
import { prepareXlsxChartEngine } from '../chart-engine';
import type { DefinedName, Workbook } from '../model';
import {
	MAX_ODS_CELLS,
	MAX_ODS_EMPTY_CELLS,
	MAX_ODS_ROW_RECORDS,
	NS,
	ODS_TEMPLATE_MIME,
	attr,
	child,
	is,
	isOdsMime,
	kids,
} from './odf';
import { readTable, type SheetContext } from './read-sheet';
import { createStyleBook } from './styles-read';
import { readMeta, readSettings } from './read-extras';
import { readValidations } from './read-validations';
import { openFormulaToExcel } from './formula-read';
import { rangeAddress } from './ranges';
import { readFilters } from './filters';
import { readReports } from './read-reports';
import { PRINT_TITLES_NAME } from '../layout/print-titles';
import { printReader } from './print';
import { ODS_PRINT_TITLES_NAME, readOdsPrintTitles } from './print-titles';
import { PictureReader } from './pictures';

const LABEL = 'OpenDocument Spreadsheet';

function parsePart(bytes: Uint8Array, rootName: string, part: string, maxNodes: number): Element {
	const root = parseReadOnlyXml(decodeXmlBytes(bytes), {
		label: LABEL,
		limits: { maxNodes },
	}).documentElement;
	if (!root || root.namespaceURI !== NS.office || root.localName !== rootName)
		throw new Error(`Invalid ${LABEL} ${part}.`);
	return root;
}

function readNames(container: Element | undefined, workbook: Workbook, local?: number): void {
	for (const el of kids(container)) {
		if (el.namespaceURI !== NS.table) continue;
		const name = attr(el, NS.table, 'name');
		if (!name) continue;
		let formula: string | undefined;
		if (el.localName === 'named-range')
			formula = rangeAddress(attr(el, NS.table, 'cell-range-address') ?? '');
		else if (el.localName === 'named-expression') {
			const expression = attr(el, NS.table, 'expression') ?? '';
			formula = openFormulaToExcel(expression.replace(/^[A-Za-z][\w.-]*:=?/, ''));
		}
		if (formula === undefined) {
			workbook.warnings.push(`The named item "${name}" could not be converted and was skipped.`);
			continue;
		}
		const sheet = local === undefined ? undefined : workbook.sheets[local];
		const titles =
			sheet && name === ODS_PRINT_TITLES_NAME
				? readOdsPrintTitles(sheet.name, attr(el, NS.table, 'cell-range-address'), formula)
				: undefined;
		const item: DefinedName = titles
			? { name: PRINT_TITLES_NAME, formula: titles }
			: { name, formula };
		if (local !== undefined) item.localSheet = local;
		workbook.definedNames.push(item);
	}
}

/** Builds the workbook from the content root (and the styles root of a package). */
function build(
	content: Element,
	styles: Element | undefined,
	settings: Element | undefined,
	meta: Element | undefined,
	limits: Required<XlsxLoadLimits>,
): { workbook: Workbook; pictures: PictureReader } {
	const workbook = createWorkbook({ sheets: ['Sheet1'] });
	workbook.sheets = [];
	workbook.format = 'ods';
	const warned = new Set<string>();
	const spreadsheet = child(child(content, NS.office, 'body'), NS.office, 'spreadsheet');
	if (!spreadsheet) throw new Error(`${LABEL} has no spreadsheet.`);
	const warn = (message: string) => {
		if (warned.has(message)) return;
		warned.add(message);
		workbook.warnings.push(message);
	};
	const roots = styles && styles !== content ? [styles, content] : [content];
	if (kids(child(content, NS.office, 'scripts')).length) {
		workbook.requiresMacroCopy = true;
		warn('Embedded scripts and event handlers are not imported. Keep the original spreadsheet.');
	}
	if (child(spreadsheet, NS.table, 'tracked-changes'))
		warn('The spreadsheet change history is not imported.');
	if (child(spreadsheet, NS.office, 'forms')) warn('Form controls are not imported.');
	if (['true', '1'].includes(attr(spreadsheet, NS.table, 'structure-protected') ?? '')) {
		workbook.structureLocked = true;
		if (attr(spreadsheet, NS.table, 'protection-key'))
			warn('Workbook structure protection was imported without its OpenDocument password.');
	}
	const readPrint = printReader(roots);
	const pictures = new PictureReader(warn);
	const ctx: SheetContext = {
		workbook,
		pictures,
		styles: createStyleBook(workbook, roots),
		warn,
		validations: readValidations(spreadsheet, warn),
		budget: {
			// A repeat expands to at most as many cells as the XML element limit allows for.
			cells: Math.min(MAX_ODS_CELLS, limits.maxXmlElements),
			empty: Math.min(MAX_ODS_EMPTY_CELLS, limits.maxXmlElements),
			rows: Math.min(MAX_ODS_ROW_RECORDS, limits.maxXmlElements),
		},
	};
	// The date system: `1904-01-01` is the Mac system; LibreOffice's 1899-12-30 is Excel's own.
	const settingsNode = child(spreadsheet, NS.table, 'calculation-settings');
	const nullDate =
		attr(child(settingsNode, NS.table, 'null-date'), NS.table, 'date-value') ??
		attr(settingsNode, NS.table, 'null-date');
	if (nullDate?.startsWith('1904')) workbook.date1904 = true;
	for (const el of kids(spreadsheet)) {
		if (!is(el, NS.table, 'table')) continue;
		const sheet = readTable(el, workbook.sheets.length + 1, ctx);
		readPrint(el, sheet, warn);
		workbook.sheets.push(sheet);
		readNames(child(el, NS.table, 'named-expressions'), workbook, workbook.sheets.length - 1);
	}
	if (!workbook.sheets.length) throw new Error(`${LABEL} has no sheets.`);
	readNames(child(spreadsheet, NS.table, 'named-expressions'), workbook);
	readFilters(spreadsheet, workbook, warn);
	readReports(spreadsheet, workbook, warn, limits.maxXmlElements);
	if (settings) readSettings(settings, workbook);
	if (meta) workbook.properties = { ...workbook.properties, ...readMeta(meta) };
	return { workbook, pictures };
}

/** Opens the package with the usual size, part name and spreadsheet MIME checks. */
export async function openOdsPackage(input: Uint8Array | ArrayBuffer, limits: XlsxLoadLimits) {
	const resolved = resolveLoadLimits(limits);
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	const zip = await openZip(bytes, {
		...zipLimitsFor(resolved),
		label: LABEL,
		caseSensitiveNames: true,
		createOpenError: (cause) =>
			new Error(
				`Not a valid ${LABEL} package: ${cause instanceof Error ? cause.message : String(cause)}`,
				{ cause },
			),
	});
	const mime = zip.file('mimetype');
	const type = mime && declaredEntrySize(mime) <= 128 ? (await mime.async('string')).trim() : '';
	if (!isOdsMime(type)) throw new Error('This OpenDocument file is not a spreadsheet.');
	return { resolved, zip, type };
}

/** Reads an .ods package. */
export async function loadOds(
	input: Uint8Array | ArrayBuffer,
	limits: XlsxLoadLimits = {},
): Promise<Workbook> {
	const { resolved, zip, type } = await openOdsPackage(input, limits);
	const part = async (name: string, root: string): Promise<Element | undefined> => {
		const entry = zip.file(name);
		if (!entry) return undefined;
		return parsePart(await entry.async('uint8array'), root, name, resolved.maxXmlElements);
	};
	const content = await part('content.xml', 'document-content');
	if (!content) throw new Error(`${LABEL} package is missing content.xml.`);
	const { workbook, pictures } = build(
		content,
		await part('styles.xml', 'document-styles'),
		await part('settings.xml', 'document-settings'),
		await part('meta.xml', 'document-meta'),
		resolved,
	);
	await pictures.fromZip(workbook, zip, resolved.maxXmlElements);
	if (pictures.charts.size) await prepareXlsxChartEngine(workbook);
	if (type === ODS_TEMPLATE_MIME)
		workbook.warnings.push('OpenDocument templates are saved as spreadsheets.');
	// Only inspect entry names. Script libraries, embedded documents and signature parts
	// belong to the original package and cannot be transplanted into a rebuilt spreadsheet.
	const names = Object.keys(zip.files);
	if (names.some((name) => /^(?:Basic|Scripts|Dialogs)\//i.test(name))) {
		workbook.requiresMacroCopy = true;
		if (zip.file('Basic/script-lc.xml')) workbook.hasBasicCatalog = true;
		workbook.warnings.push(
			'Ordinary copies omit macros and dialog libraries. Keep the original spreadsheet.',
		);
	}
	if (names.some((name) => /^META-INF\/[^/]*signatures\.xml$/i.test(name)))
		workbook.warnings.push('OpenDocument digital signatures are not retained on save.');
	if (
		names.some(
			(name) =>
				/^Object(?: ?\d+)?(?:\/|$)/i.test(name) && !pictures.charts.has(name.split('/')[0]!),
		)
	)
		workbook.warnings.push('Embedded objects are not retained on save.');
	return workbook;
}

/** Reads a flat OpenDocument Spreadsheet (`.fods`). */
export function loadFlatOds(
	input: Uint8Array | ArrayBuffer,
	limits: XlsxLoadLimits = {},
): Workbook {
	const resolved = resolveLoadLimits(limits);
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	const largest = Math.min(resolved.maxInputBytes, resolved.maxPartBytes);
	if (bytes.length > largest)
		throw new WorkbookTooLargeError(
			`Flat ${LABEL} exceeds the document size limit.`,
			bytes.length > resolved.maxInputBytes ? 'maxInputBytes' : 'maxPartBytes',
			largest,
		);
	const root = parsePart(bytes, 'document', 'document', resolved.maxXmlElements);
	const mime = attr(root, NS.office, 'mimetype');
	if (mime !== undefined && !isOdsMime(mime))
		throw new Error('This OpenDocument file is not a spreadsheet.');
	const { workbook, pictures } = build(
		root,
		root,
		child(root, NS.office, 'settings'),
		child(root, NS.office, 'meta'),
		resolved,
	);
	pictures.fromFlat(workbook);
	if (mime === ODS_TEMPLATE_MIME)
		workbook.warnings.push('OpenDocument templates are saved as spreadsheets.');
	return workbook;
}
