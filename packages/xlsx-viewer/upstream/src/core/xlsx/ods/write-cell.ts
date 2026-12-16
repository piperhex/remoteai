import { isCellError, type Workbook, type Worksheet, type Cell, type CellValue } from '../model';
import { formatValue } from '../numfmt/format';
import { serialToDate } from '../numfmt/date';
import { excelToOpenFormula } from './formula-write';
import { esc } from './odf';
import type { SheetWriteContext } from './write-sheet';
import { paragraphs } from './write-text';

function dateAttr(serial: number, date1904: boolean | undefined): string | undefined {
	if (!(serial >= (date1904 ? 0 : 1) && serial < (date1904 ? 2957004 : 2958466))) return undefined;
	// Excel's fictitious 1900-02-29 has no XML date equivalent. Keep its serial.
	if (!date1904 && Math.floor(serial) === 60) return undefined;
	const date = serialToDate(serial, date1904 === true);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString().replace(/(?:\.000)?Z$/, '');
}

function timeAttr(fraction: number): string | undefined {
	if (!(Math.abs(fraction) < 1e6)) return undefined;
	const millis = Math.round(Math.abs(fraction) * 86400000);
	const seconds = (millis % 60000) / 1000;
	const minutes = Math.floor(millis / 60000);
	return `${fraction < 0 ? '-' : ''}PT${Math.floor(minutes / 60)}H${String(minutes % 60).padStart(2, '0')}M${seconds < 10 ? '0' : ''}${seconds}S`;
}

function display(value: CellValue, numFmt: string, workbook: Workbook): string {
	try {
		return formatValue(value, numFmt, { date1904: workbook.date1904 }).text;
	} catch {
		return String(value ?? '');
	}
}

export function cellXml(
	cell: Cell,
	styleName: string | undefined,
	kind: string,
	numFmt: string,
	extra: string,
	link: string | undefined,
	note: string,
	ctx: SheetWriteContext,
): string {
	const attrs: string[] = [];
	if (styleName) attrs.push(`table:style-name="${styleName}"`);
	if (cell.valueMetadata || cell.inCellPicture)
		ctx.loss.add('In-cell images and linked data types lose their metadata in .ods.');
	const v = cell.value;
	const phonetic = typeof v === 'string' && cell.formula === undefined ? cell.phonetic : undefined;
	if (cell.phonetic && (!phonetic || phonetic.properties))
		ctx.loss.add('Some phonetic guides or their formatting cannot be saved in .ods.');
	let body = '';
	const formula = cell.formula === undefined ? undefined : excelToOpenFormula(cell.formula);
	if (cell.formula !== undefined && formula === undefined)
		ctx.loss.add('Some formulas were saved as values.');
	if (formula !== undefined) {
		attrs.push(`table:formula="of:=${esc(formula)}"`);
		if (cell.arrayRange) {
			const { start, end } = cell.arrayRange;
			attrs.push(
				`table:number-matrix-columns-spanned="${end.col - start.col + 1}"`,
				`table:number-matrix-rows-spanned="${end.row - start.row + 1}"`,
			);
		}
	}
	const asText = (text: string): void => {
		attrs.push('office:value-type="string"');
		if (formula !== undefined) attrs.push(`office:string-value="${esc(text)}"`);
		body = paragraphs(text, link, cell.richText, ctx.styles, phonetic, ctx.loss);
	};
	if (typeof v === 'number' && Number.isFinite(v)) {
		const shown = display(v, numFmt, ctx.workbook);
		const date = kind === 'date' ? dateAttr(v, ctx.workbook.date1904) : undefined;
		const time = kind === 'time' ? timeAttr(v) : undefined;
		if (date) attrs.push('office:value-type="date"', `office:date-value="${date}"`);
		else if (time) attrs.push('office:value-type="time"', `office:time-value="${time}"`);
		else
			attrs.push(
				`office:value-type="${kind === 'percent' ? 'percentage' : 'float'}"`,
				`office:value="${v}"`,
			);
		body = paragraphs(shown, link);
	} else if (typeof v === 'boolean') {
		attrs.push('office:value-type="boolean"', `office:boolean-value="${v}"`);
		body = paragraphs(v ? 'TRUE' : 'FALSE', link);
	} else if (typeof v === 'string') asText(v);
	else if (isCellError(v)) {
		// ODF has no error value type: Excel and LibreOffice write a string with this extension.
		attrs.push(
			'office:value-type="string"',
			`office:string-value="${esc(v.error)}"`,
			'calcext:value-type="error"',
		);
		body = paragraphs(v.error, link);
	}
	if (extra) attrs.push(extra);
	const attributes = attrs.length ? ` ${attrs.join(' ')}` : '';
	return `<table:table-cell${attributes}>${note}${body}</table:table-cell>`;
}

export const noteXml = (note: Worksheet['comments'][number] | undefined): string => {
	if (!note) return '';
	const date =
		note.date && /^\d{4}-\d\d-\d\dT[\d:]{8}/.test(note.date)
			? `<dc:date>${esc(note.date.slice(0, 19))}</dc:date>`
			: '';
	return `<office:annotation><dc:creator>${esc(note.author)}</dc:creator>${date}${paragraphs(note.text)}</office:annotation>`;
};
