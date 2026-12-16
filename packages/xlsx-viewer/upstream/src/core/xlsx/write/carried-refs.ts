// Reference rewriting for parts the writer copies from the source package without modelling them
// (pivot cache definitions, chart parts behind chartsheets): sheet renames, deleted sheets and row
// or column inserts and deletes made in the editor must reach them, as Excel does on save.
import type { Band } from '../edit/shift-sheet';
import { decodeXmlEntities } from '../../xml/lite-doc';
import { xmlTagAttributes, xmlTagSpans } from '../../xml/tags';
import { escapeAttr, escapeText } from './xml-out';
import { CHART_EX_PART_CONTENT_TYPE } from '../../chart/ex/new-part';
import { CONTENT_TYPES } from '../read/package';
import type { Workbook, Worksheet } from '../model';
import type { SourceIndex } from '../read/package';
import { parseWorkbookPart } from '../read/workbook-part';
import type { PackageWriter } from './package-writer';
import { shiftFormulaInBand } from '../edit/band-formulas';
import {
	deleteSheetInFormula,
	renameSheetInFormula,
	shiftFormula,
	type ShiftSpec,
} from '../formula/index';

/** A row or column insert (`count` > 0) or delete (`count` < 0) on one sheet. */
export interface CarriedShift {
	axis: 'row' | 'col';
	/** Zero-based first row or column affected. */
	at: number;
	count: number;
	/** Insert/delete cells: only the band of columns (row shift) or rows (column shift) moves. */
	band?: Band;
}

/**
 * The structural edits since load that carried parts must follow, in the sheet names the source
 * package uses. Apply order: shifts (in order), then deleted sheets, then renames (simultaneous).
 */
export interface CarriedRefEdits {
	/** Shifts in edit order, keyed by the source name of the sheet they happened on. */
	shifts: { sheet: string; shift: CarriedShift }[];
	/** Source names of sheets that no longer exist. */
	deleted: string[];
	/** Source name to current name, for sheets whose name changed. */
	renamed: [from: string, to: string][];
}

interface SheetIdentity {
	name: string;
	sheetId: number;
}

/**
 * Derives the edits by comparing the sheets in the source `workbook.xml` with the current ones
 * (matched by the stable `sheetId`). `shiftsOf` returns the shifts recorded for a current sheet.
 */
export function carriedRefEdits<T extends SheetIdentity>(
	sourceSheets: readonly SheetIdentity[],
	currentSheets: readonly T[],
	shiftsOf: (sheet: T) => readonly CarriedShift[] = () => [],
): CarriedRefEdits {
	const edits: CarriedRefEdits = { shifts: [], deleted: [], renamed: [] };
	const byId = new Map(currentSheets.map((sheet) => [sheet.sheetId, sheet]));
	for (const source of sourceSheets) {
		const current = byId.get(source.sheetId);
		if (!current) {
			edits.deleted.push(source.name);
			continue;
		}
		for (const shift of shiftsOf(current)) edits.shifts.push({ sheet: source.name, shift });
		if (current.name !== source.name) edits.renamed.push([source.name, current.name]);
	}
	return edits;
}

export const hasCarriedRefEdits = (edits: CarriedRefEdits): boolean =>
	edits.shifts.length > 0 || edits.deleted.length > 0 || edits.renamed.length > 0;

function shiftOne(
	formula: string,
	formulaSheet: string,
	sheet: string,
	shift: CarriedShift,
): string {
	if (shift.band) return shiftFormulaInBand(formula, formulaSheet, sheet, shift, shift.band);
	const spec: ShiftSpec = { sheet, axis: shift.axis, at: shift.at, count: shift.count };
	return shiftFormula(formula, formulaSheet, spec);
}

/** Renames sheets simultaneously (a swap of two names must not collapse them into one). */
function renameAll(
	formula: string,
	renamed: CarriedRefEdits['renamed'],
	taken: Set<string>,
): string {
	if (!renamed.length) return formula;
	let out = formula;
	const temps: [string, string][] = [];
	const references = formula.toLowerCase();
	renamed.forEach(([from, to], i) => {
		let temp = `zzCarriedSheet${i}`;
		while (taken.has(temp.toLowerCase()) || references.includes(temp.toLowerCase())) temp += '_';
		temps.push([temp, to]);
		out = renameSheetInFormula(out, from, temp);
	});
	for (const [temp, to] of temps) out = renameSheetInFormula(out, temp, to);
	return out;
}

const takenNames = (edits: CarriedRefEdits): Set<string> =>
	new Set(
		[...edits.deleted, ...edits.renamed.flat(), ...edits.shifts.map((s) => s.sheet)].map((n) =>
			n.toLowerCase(),
		),
	);

/**
 * Applies the edits to one formula as it appears in a carried part. `formulaSheet` resolves
 * unqualified references (`''` when every reference is sheet-qualified, as in chart parts).
 */
export function patchCarriedFormula(
	formula: string,
	formulaSheet: string,
	edits: CarriedRefEdits,
): string {
	let out = formula;
	for (const { sheet, shift } of edits.shifts) out = shiftOne(out, formulaSheet, sheet, shift);
	for (const sheet of edits.deleted) out = deleteSheetInFormula(out, sheet);
	return renameAll(out, edits.renamed, takenNames(edits));
}

/** Rewrite only complete formula text nodes. XML comments can contain examples
 * of formula tags, and the start tag itself may have a quoted '>' character. */
export function patchChartFormulas(xml: string, patch: (formula: string) => string): string {
	let open: { name: string; start: number } | undefined;
	let out = '';
	let copied = 0;
	for (const { tag, start, end } of xmlTagSpans(xml)) {
		if (open && tag.closing && open.name === tag.name) {
			const raw = xml.slice(open.start, start);
			// One CDATA section and nothing else: it ends at its first `]]>`, the last three characters.
			const cdata =
				raw.length >= 12 &&
				raw.startsWith('<![CDATA[') &&
				raw.endsWith(']]>') &&
				!raw.slice(9, -3).includes(']]>');
			const formula = cdata
				? raw.slice(9, -3)
				: raw.includes('<')
					? undefined
					: decodeXmlEntities(raw);
			if (formula !== undefined) {
				const next = patch(formula);
				if (next !== formula) {
					out += xml.slice(copied, open.start) + escapeText(next);
					copied = start;
				}
			}
		}
		open =
			!tag.closing && !tag.selfClosing && tag.local === 'f'
				? { name: tag.name, start: end }
				: undefined;
	}
	return out + xml.slice(copied);
}

/** Patch the local sheet and ref inside cacheSource. Preserve a named source,
 * an external source and the cache of a deleted sheet or range. */
function patchWorksheetSource(xml: string, edits: CarriedRefEdits): string {
	const parents: string[] = [];
	for (const { tag, start } of xmlTagSpans(xml)) {
		if (tag.closing) {
			parents.pop();
			continue;
		}
		const source = tag.local === 'worksheetSource' && parents.at(-1) === 'cacheSource';
		if (!tag.selfClosing) parents.push(tag.local);
		if (!source) continue;
		const fields: { name: string; start: number; end: number }[] = [];
		const attrs = xmlTagAttributes(tag.attributes, (name, start, end) => {
			if (name === 'sheet' || name === 'ref') fields.push({ name, start, end });
		});
		if (
			!attrs ||
			fields.length !== 2 ||
			attrs.has('name') ||
			[...attrs.keys()].some((name) => name.endsWith(':id'))
		)
			return xml;
		const sheet = decodeXmlEntities(attrs.get('sheet') ?? '');
		const ref = decodeXmlEntities(attrs.get('ref') ?? '');
		if (!sheet || !ref || edits.deleted.some((name) => name.toLowerCase() === sheet.toLowerCase()))
			return xml;
		let nextRef = ref;
		for (const shifted of edits.shifts)
			nextRef = shiftOne(nextRef, sheet, shifted.sheet, shifted.shift);
		if (nextRef.includes('#REF!')) nextRef = ref;
		const rename = edits.renamed.find(([from]) => from.toLowerCase() === sheet.toLowerCase());
		const offset = start + 1 + tag.name.length;
		for (const field of fields.reverse()) {
			const value = field.name === 'sheet' ? rename?.[1] : nextRef;
			if (value === undefined || value === (field.name === 'sheet' ? sheet : ref)) continue;
			const end = offset + field.end;
			const quote = xml[end - 1]!;
			const from = xml.indexOf(quote, offset + field.start) + 1;
			const escaped = escapeAttr(value).replace(/'/g, '&apos;');
			xml = xml.slice(0, from) + escaped + xml.slice(end - 1);
		}
		return xml;
	}
	return xml;
}

function rootName(xml: string): string | undefined {
	return xmlTagSpans(xml).next().value?.tag.local;
}

/**
 * The carried part rewritten for the structural edits, or `undefined` when it needs no change
 * (or is not a part this function knows: pivot cache definitions, `chartSpace` chart and chartEx
 * parts). Everything except the touched references keeps its source text.
 */
export function patchCarriedPart(
	partName: string,
	xml: string,
	edits: CarriedRefEdits,
): string | undefined {
	if (!hasCarriedRefEdits(edits) || !/\.xml$/i.test(partName) || /^customXml\//i.test(partName))
		return undefined;
	const root = rootName(xml);
	let next: string;
	if (root === 'pivotCacheDefinition') next = patchWorksheetSource(xml, edits);
	else if (root === 'chartSpace')
		next = patchChartFormulas(xml, (formula) => patchCarriedFormula(formula, '', edits));
	else return undefined;
	return next === xml ? undefined : next;
}

/**
 * The edits between the source package and the current workbook: renames and deletions come from
 * the sheets of the source `workbook.xml` (matched by `sheetId`), shifts from `shiftsOf`.
 */
export function workbookRefEdits(
	workbook: Workbook,
	source: SourceIndex | undefined,
	shiftsOf: (sheet: Worksheet) => readonly CarriedShift[] = (sheet) => sheet.sourceShifts ?? [],
): CarriedRefEdits {
	const bookPart = source?.workbookPart();
	const xml = bookPart ? source?.text(bookPart) : undefined;
	if (!xml) return { shifts: [], deleted: [], renamed: [] };
	let sheets: SheetIdentity[];
	try {
		sheets = parseWorkbookPart(xml).sheets;
	} catch {
		return { shifts: [], deleted: [], renamed: [] };
	}
	return carriedRefEdits(sheets, workbook.sheets, shiftsOf);
}

/**
 * Rewrites every part the writer has so far copied byte for byte (and not regenerated) for the
 * edits. Call it after all parts are written and before `writer.build()`.
 */
export function patchCarriedParts(writer: PackageWriter, edits: CarriedRefEdits): void {
	const source = writer.source;
	if (!source || !hasCarriedRefEdits(edits)) return;
	for (const [output, sourceName] of writer.carriedParts()) {
		if (!/\.xml$/i.test(output) || /^customXml\//i.test(sourceName)) continue;
		const type = source.contentType(sourceName)?.toLowerCase();
		if (
			type !== CONTENT_TYPES.chart &&
			type !== CHART_EX_PART_CONTENT_TYPE &&
			type !==
				'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotcachedefinition+xml' &&
			!/^xl\/(?:charts|pivotCache)\//i.test(sourceName)
		)
			continue;
		const xml = source.text(sourceName);
		if (xml === undefined) continue;
		const patched = patchCarriedPart(output, xml, edits);
		if (patched !== undefined) writer.replace(output, patched);
	}
}
