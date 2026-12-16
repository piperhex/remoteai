// Writes a workbook as an OpenDocument Spreadsheet (.ods): the mimetype stored first and
// uncompressed, a manifest, meta.xml, styles.xml, content.xml and a LibreOffice-style settings.xml
// for the active sheet and frozen panes.
import JSZip from 'jszip';
import { OFFICE_ZIP_DATE } from '../../opc/reproducible';
import { tokenize } from '../formula/tokenizer';
import type { Workbook } from '../model';
import { defaultViewWorkbook } from '../named-views';
import { DEFAULT_XLSX_LOAD_LIMITS } from '../read/limits';
import { excelToOpenFormula, sheetRef, tableFormulas } from './formula-write';
import { writeFilters } from './filters';
import { writeReports } from './write-reports';
import { PRINT_TITLES_NAME } from '../layout/print-titles';
import { PrintStyles } from './print';
import { writeOdsPrintTitles } from './print-titles';
import { PictureWriter } from './write-pictures';
import { NS, ODS_MIME, esc } from './odf';
import { createStyleWriter, colorHex } from './styles-write';
import { sheetXml, type SheetWriteContext } from './write-sheet';
import { metaXml, settingsXml } from './write-extras';
import { reportLosses } from './write-loss';

const NAMESPACES = Object.entries({
	office: NS.office,
	style: NS.style,
	text: NS.text,
	table: NS.table,
	draw: NS.draw,
	fo: NS.fo,
	xlink: NS.xlink,
	dc: NS.dc,
	number: NS.number,
	svg: NS.svg,
	meta: NS.meta,
	calcext: NS.calcext,
	tableooo: NS.tableooo,
	of: 'urn:oasis:names:tc:opendocument:xmlns:of:1.2',
})
	.map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
	.join(' ');

const XML = '<?xml version="1.0" encoding="UTF-8"?>';

/** `Data!$A$1:$B$2` as `Data.$A$1:Data.$B$2`, for a named range; undefined for other formulas. */
function rangeAddress(formula: string): { address: string; base: string } | undefined {
	try {
		const tokens = tokenize(formula).filter((t) => t.text !== '=' || t.kind !== 'ws');
		const [only, extra] = tokens;
		if (!only || extra || only.kind !== 'ref' || !only.ref || !only.prefix || only.prefix.sheet2)
			return undefined;
		if (only.prefix.book) return undefined;
		const sheet = only.prefix.sheet;
		const prefix = sheetRef(sheet);
		const refs = only.text.slice(only.prefix.text.length).split(':');
		return {
			address: refs.map((r) => prefix + r).join(':'),
			base: `${prefix}$A$1`,
		};
	} catch {
		return undefined;
	}
}

function names(workbook: Workbook, local: number | undefined, ctx: SheetWriteContext): string {
	let out = '';
	for (const name of workbook.definedNames) {
		if (name.localSheet !== local) continue;
		if (name.name === PRINT_TITLES_NAME) {
			const sheet = local === undefined ? undefined : workbook.sheets[local];
			const titles = sheet && writeOdsPrintTitles(sheet.name, name.formula);
			if (titles) out += titles;
			else ctx.loss.add('Some print title ranges are not saved in .ods.');
			continue;
		}
		if (name.hidden) continue;
		const formula = ctx.tableFormula(name.formula);
		const range = rangeAddress(formula);
		if (range) {
			out += `<table:named-range table:name="${esc(name.name)}" table:base-cell-address="${esc(range.base)}" table:cell-range-address="${esc(range.address)}"/>`;
			continue;
		}
		const converted = excelToOpenFormula(formula);
		if (converted === undefined) {
			ctx.loss.add('Some defined names were not saved.');
			continue;
		}
		const sheet =
			workbook.sheets[name.localSheet ?? 0]?.name ?? workbook.sheets[0]?.name ?? 'Sheet1';
		out += `<table:named-expression table:name="${esc(name.name)}" table:base-cell-address="${esc(sheetRef(sheet) + '$A$1')}" table:expression="of:=${esc(converted)}"/>`;
	}
	return out ? `<table:named-expressions>${out}</table:named-expressions>` : '';
}

export interface SaveOdsOptions {
	/** Copy only the named, existing plaintext Basic modules. No event bindings or dialogs.
	 * Supply the original unsigned .ods bytes explicitly. Not supported for flat .fods. */
	readonly basicModules?: {
		readonly source: Uint8Array | ArrayBuffer;
		readonly modules: readonly { readonly name: string; readonly library?: string }[];
	};
	/** Called once with a plain-language list of what the file cannot hold. */
	onLoss?: (messages: string[]) => void;
}

/** Serializes `workbook` as an .ods package. */
export async function saveOds(
	workbook: Workbook,
	options: SaveOdsOptions = {},
	flat = false,
): Promise<Uint8Array> {
	const basic = options.basicModules;
	if (flat && basic !== undefined) throw new Error('Flat .fods cannot preserve Basic modules.');
	workbook = defaultViewWorkbook(workbook);
	const flatLimit = Math.min(
		DEFAULT_XLSX_LOAD_LIMITS.maxInputBytes,
		DEFAULT_XLSX_LOAD_LIMITS.maxPartBytes,
	);
	const styles = createStyleWriter(workbook);
	styles.use(0);
	const loss = new Set<string>();
	const ctx: SheetWriteContext = {
		workbook,
		styles,
		auto: [],
		validations: [],
		pictures: new PictureWriter(flat ? flatLimit : undefined),
		loss,
		tableFormula: tableFormulas(workbook, loss),
	};
	const normal = workbook.styles[0];
	const font = normal?.font.name ?? 'Calibri';
	const print = new PrintStyles();
	let tables = '';
	workbook.sheets.forEach((sheet, index) => {
		tables += sheetXml(sheet, ctx, names(workbook, index, ctx), print.forSheet(sheet, ctx.loss));
	});
	const global = names(workbook, undefined, ctx);
	const filters = writeFilters(workbook, ctx.loss);
	const reports = writeReports(workbook, ctx.loss);
	const validations = ctx.validations.length
		? `<table:content-validations>${ctx.validations.join('')}</table:content-validations>`
		: '';
	reportLosses(workbook, ctx.loss, basic !== undefined);
	// The date system: the default null date (1899-12-30) is Excel's 1900 system.
	const calc = workbook.date1904
		? '<table:calculation-settings><table:null-date table:date-value="1904-01-01"/></table:calculation-settings>'
		: '';
	const fontFaces = [font, ...styles.fonts]
		.map((f) => `<style:font-face style:name="${esc(f)}" svg:font-family="${esc(f)}"/>`)
		.join('');
	const size = normal?.font.size ?? 11;
	const color = (normal && colorHex(workbook, normal.font.color)) ?? '#000000';
	const foreground = normal?.font.color?.auto
		? 'style:use-window-font-color="true"'
		: `fo:color="${color}"`;
	const defaultStyle = `<style:style style:name="Default" style:family="table-cell"><style:text-properties style:font-name="${esc(font)}" fo:font-size="${size}pt" ${foreground}/></style:style>`;
	const protection = workbook.structureLocked ? ' table:structure-protected="true"' : '';
	const faces = `<office:font-face-decls>${fontFaces}</office:font-face-decls>`;
	const named = `<office:styles>${defaultStyle}${styles.named.join('')}</office:styles>`;
	const automatic = styles.xml.join('') + ctx.auto.join('');
	const layouts = print.layouts.join('');
	const masters = `<office:master-styles>${print.masters.join('')}</office:master-styles>`;
	const body = `<office:body><office:spreadsheet${protection}>${calc}${validations}${tables}${global}${filters}${reports}</office:spreadsheet></office:body>`;
	if (flat) {
		const xml =
			`${XML}<office:document ${NAMESPACES} xmlns:config="${NS.config}" office:version="1.3" office:mimetype="${ODS_MIME}">` +
			metaXml(workbook, true) +
			settingsXml(workbook, true) +
			faces +
			named +
			`<office:automatic-styles>${layouts}${automatic}</office:automatic-styles>` +
			masters +
			body +
			'</office:document>';
		const bytes = xml.length <= flatLimit ? new TextEncoder().encode(xml) : undefined;
		if (!bytes || bytes.length > flatLimit)
			throw new Error('The flat spreadsheet exceeds the document size limit.');
		if (ctx.loss.size)
			options.onLoss?.([...ctx.loss].map((message) => message.replaceAll('.ods', '.fods')));
		return bytes;
	}
	const content = `${XML}<office:document-content ${NAMESPACES} office:version="1.3">${faces}<office:automatic-styles>${automatic}</office:automatic-styles>${body}</office:document-content>`;
	const stylesPart = `${XML}<office:document-styles ${NAMESPACES} office:version="1.3">${faces}${named}<office:automatic-styles>${layouts}</office:automatic-styles>${masters}</office:document-styles>`;
	const manifest = `${XML}<manifest:manifest xmlns:manifest="${NS.manifest}" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODS_MIME}"/>${[
		'content.xml',
		'styles.xml',
		'meta.xml',
		'settings.xml',
	]
		.map((p) => `<manifest:file-entry manifest:full-path="${p}" manifest:media-type="text/xml"/>`)
		.join('')}`;
	const zip = new JSZip();
	const date = OFFICE_ZIP_DATE;
	zip.file('mimetype', ODS_MIME, { compression: 'STORE', date, createFolders: false });
	const images = ctx.pictures.write(zip, date);
	const scripts =
		basic === undefined
			? ''
			: await (await import('./write-basic')).writeBasicModules(zip, date, basic);
	zip.file('META-INF/manifest.xml', manifest + images + scripts + '</manifest:manifest>', {
		date,
		createFolders: false,
	});
	zip.file('content.xml', content, { date });
	zip.file('styles.xml', stylesPart, { date });
	zip.file('meta.xml', metaXml(workbook), { date });
	zip.file('settings.xml', settingsXml(workbook), { date });
	if (ctx.loss.size) options.onLoss?.([...ctx.loss]);
	return zip.generateAsync({
		type: 'uint8array',
		compression: 'DEFLATE',
		compressionOptions: { level: 6 },
	});
}
