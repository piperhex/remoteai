import { PRINT_MARGINS, PRINT_PAPER_INCHES } from '../layout/print-layout';
import type { PageSetup, PrintOptions, Worksheet } from '../model';
import { NS, attr, child, esc, intAttr, is, kids, lengthToPoints } from './odf';
import { readTableRange, tableRange } from './ranges';
import { readPageText, writePageText } from './print-text';

const edges = ['left', 'right', 'top', 'bottom'] as const;

const pageBands = [
	{ edge: 'top', region: 'header', gap: 'bottom' },
	{ edge: 'bottom', region: 'footer', gap: 'top' },
] as const;

function readPageBands(layout: Element, margins: NonNullable<PageSetup['margins']>): void {
	for (const { edge, region, gap } of pageBands) {
		const props = child(
			child(layout, NS.style, `${region}-style`),
			NS.style,
			'header-footer-properties',
		);
		const height = lengthToPoints(attr(props, NS.fo, 'min-height'));
		if (height === undefined || height < 0) continue;
		const spacing = lengthToPoints(attr(props, NS.fo, `margin-${gap}`)) ?? 0;
		margins[region] = margins[edge];
		margins[edge] += (height + Math.max(0, spacing)) / 72;
	}
}

function readLayout(
	props: Element,
	page: PageSetup,
	options: PrintOptions,
	warn: (s: string) => void,
) {
	const orientation = attr(props, NS.style, 'print-orientation');
	if (orientation === 'landscape' || orientation === 'portrait') page.orientation = orientation;
	const width = lengthToPoints(attr(props, NS.fo, 'page-width'));
	const height = lengthToPoints(attr(props, NS.fo, 'page-height'));
	if (width && height) {
		const size = Object.entries(PRINT_PAPER_INCHES).find(
			([, [w, h]]) =>
				Math.abs(w * 72 - Math.min(width, height)) < 1 &&
				Math.abs(h * 72 - Math.max(width, height)) < 1,
		);
		if (size) page.paperSize = Number(size[0]);
		else warn('A custom paper size could not be imported.');
		if (!orientation && width > height) page.orientation = 'landscape';
	}
	const fallback = lengthToPoints(attr(props, NS.fo, 'margin'));
	for (const edge of edges) {
		const margin = lengthToPoints(attr(props, NS.fo, `margin-${edge}`)) ?? fallback;
		if (margin === undefined || margin < 0) continue;
		page.margins ??= { ...PRINT_MARGINS };
		page.margins[edge] = margin / 72;
	}
	const order = attr(props, NS.style, 'print-page-order');
	if (order) page.pageOrder = order === 'ltr' ? 'overThenDown' : 'downThenOver';
	const start = intAttr(props, NS.style, 'first-page-number', 0);
	if (start > 0 && start <= 32767) page.firstPageNumber = start;
	const x = intAttr(props, NS.style, 'scale-to-X', 0);
	const y = intAttr(props, NS.style, 'scale-to-Y', 0);
	const scale = Number(attr(props, NS.style, 'scale-to')?.replace(/%$/, ''));
	if (x || y) {
		page.fitToWidth = Math.min(x, 32767);
		page.fitToHeight = Math.min(y, 32767);
	} else if (intAttr(props, NS.style, 'scale-to-pages', 0) === 1) {
		page.fitToWidth = 1;
		page.fitToHeight = 1;
	} else if (scale >= 10 && scale <= 400) page.scale = Math.round(scale);
	const center = attr(props, NS.style, 'table-centering');
	if (center === 'horizontal' || center === 'both') options.horizontalCentered = true;
	if (center === 'vertical' || center === 'both') options.verticalCentered = true;
	const print = attr(props, NS.style, 'print')?.split(/\s+/);
	if (print?.includes('annotations')) page.cellComments = 'asDisplayed';
	if (print?.includes('grid')) options.gridLines = true;
	if (print?.includes('headers')) options.headings = true;
}

/** Resolve the table style, master page and layout once for each part. */
export function printReader(roots: readonly Element[]) {
	const tables = new Map<string, string>();
	const masters = new Map<string, Element>();
	const layouts = new Map<string, Element>();
	for (const root of roots) {
		for (const section of kids(root)) {
			for (const node of kids(section)) {
				const name = attr(node, NS.style, 'name');
				if (!name) continue;
				if (is(node, NS.style, 'master-page')) masters.set(name, node);
				if (is(node, NS.style, 'page-layout')) layouts.set(name, node);
				if (is(node, NS.style, 'style') && attr(node, NS.style, 'family') === 'table') {
					const master = attr(node, NS.style, 'master-page-name');
					if (master) tables.set(name, master);
				}
			}
		}
	}
	return (table: Element, sheet: Worksheet, warn: (s: string) => void) => {
		const page: PageSetup = {};
		const options: PrintOptions = {};
		const area = attr(table, NS.table, 'print-ranges');
		if (area) {
			const target = readTableRange(area);
			if (target?.sheet === sheet.name) page.printArea = target.range;
			else warn('Multiple or invalid print ranges could not be imported.');
		}
		const master = masters.get(tables.get(attr(table, NS.table, 'style-name') ?? '') ?? '');
		const layout = layouts.get(attr(master, NS.style, 'page-layout-name') ?? '');
		const props = child(layout, NS.style, 'page-layout-properties');
		if (props) readLayout(props, page, options, warn);
		if (layout && page.margins) readPageBands(layout, page.margins);
		if (master) readPageText(master, page, warn);
		if (Object.keys(page).length) sheet.pageSetup = page;
		if (Object.keys(options).length) sheet.printOptions = options;
	};
}

export class PrintStyles {
	readonly layouts: string[] = [];
	readonly masters: string[] = [];

	forSheet(sheet: Worksheet, loss: Set<string>): string {
		if (!sheet.pageSetup && !sheet.printOptions) return '';
		const page = sheet.pageSetup ?? {};
		const opts = sheet.printOptions ?? {};
		const id = this.layouts.length + 1;
		const attrs: string[] = [];
		const paper = page.paperSize && PRINT_PAPER_INCHES[page.paperSize];
		if (paper) {
			const [w, h] = paper;
			const rotate = page.orientation === 'landscape';
			attrs.push(`fo:page-width="${rotate ? h : w}in"`, `fo:page-height="${rotate ? w : h}in"`);
		} else if (page.paperSize) loss.add('Some paper sizes are not saved in .ods.');
		if (page.orientation) attrs.push(`style:print-orientation="${page.orientation}"`);
		let bands = '';
		const margins = page.margins;
		if (margins) {
			const outer = { ...margins };
			for (const { edge, region, gap } of pageBands) {
				// ODF separates the paper-edge margin from the height of the print band.
				const offset = Math.max(0, Math.min(margins[edge], margins[region]));
				if (offset !== margins[region])
					loss.add('Header or footer margins beyond the print body were reduced in .ods.');
				outer[edge] = offset;
				bands += `<style:${region}-style><style:header-footer-properties fo:min-height="${margins[edge] - offset}in" fo:margin-${gap}="0in"/></style:${region}-style>`;
			}
			for (const edge of edges) attrs.push(`fo:margin-${edge}="${outer[edge]}in"`);
		}
		if (page.firstPageNumber) attrs.push(`style:first-page-number="${page.firstPageNumber}"`);
		if (page.pageOrder)
			attrs.push(`style:print-page-order="${page.pageOrder === 'overThenDown' ? 'ltr' : 'ttb'}"`);
		if (page.fitToWidth || page.fitToHeight) {
			if (page.fitToWidth) attrs.push(`style:scale-to-X="${page.fitToWidth}"`);
			if (page.fitToHeight) attrs.push(`style:scale-to-Y="${page.fitToHeight}"`);
		} else if (page.scale) attrs.push(`style:scale-to="${page.scale}%"`);
		const center = opts.horizontalCentered
			? opts.verticalCentered
				? 'both'
				: 'horizontal'
			: opts.verticalCentered
				? 'vertical'
				: 'none';
		attrs.push(`style:table-centering="${center}"`);
		const print = ['objects', 'charts', 'drawings', 'zero-values'];
		if (page.errors && page.errors !== 'displayed')
			loss.add('The cell error printing setting is not preserved in .ods.');
		if (page.cellComments === 'asDisplayed') print.push('annotations');
		else if (page.cellComments === 'atEnd')
			loss.add('Printing notes at the end of a sheet is not preserved in .ods.');
		if (opts.gridLines) print.push('grid');
		if (opts.headings) print.push('headers');
		attrs.push(`style:print="${print.join(' ')}"`);
		this.layouts.push(
			`<style:page-layout style:name="pm${id}"><style:page-layout-properties ${attrs.join(' ')}/>${bands}</style:page-layout>`,
		);
		this.masters.push(
			`<style:master-page style:name="mp${id}" style:page-layout-name="pm${id}">${writePageText(page, loss)}</style:master-page>`,
		);
		return ` style:master-page-name="mp${id}"`;
	}
}

export function printRanges(sheet: Worksheet): string {
	const range = sheet.pageSetup?.printArea;
	return range ? ` table:print-ranges="${esc(tableRange(sheet.name, range))}"` : '';
}
