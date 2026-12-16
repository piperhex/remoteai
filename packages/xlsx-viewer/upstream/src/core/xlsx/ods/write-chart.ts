import type JSZip from 'jszip';
import { MAX_COL, formatAddress } from '../address';
import { resolveSparklineRange } from '../layout/sparkline-data';
import type { ChartObject, Workbook, Worksheet } from '../model';
import { chartClasses, legendPositions } from './chart-types';
import { NS, esc } from './odf';
import { sheetRef } from './formula-write';
import { tableRange } from './ranges';
import { paragraphs } from './write-text';

const mime = 'application/vnd.oasis.opendocument.chart';
const namespaces = Object.entries(NS)
	.map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
	.join(' ');

function cell(value: string | number | null) {
	if (value === null) return '<table:table-cell/>';
	if (typeof value === 'number')
		return Number.isFinite(value)
			? `<table:table-cell office:value-type="float" office:value="${value}"/>`
			: '<table:table-cell/>';
	return `<table:table-cell office:value-type="string">${paragraphs(value)}</table:table-cell>`;
}

/** Store literal series in rows, keeping the cost linear for unequal series lengths. */
function literalTable(chart: ChartObject) {
	const rows: string[] = [];
	const address = (data: (string | number | null)[], title?: string) => {
		if (!data.length) return undefined;
		const row = rows.length;
		rows.push(
			`<table:table-row>${cell(title ?? null)}${data.map(cell).join('')}</table:table-row>`,
		);
		return tableRange('local-table', { start: { row, col: 1 }, end: { row, col: data.length } });
	};
	const refs = chart.series.map((s) => {
		const categories = address(s.categories);
		const name = s.name === undefined ? undefined : `'local-table'.A${rows.length + 1}`;
		return { categories, name, values: address(s.values, s.name) };
	});
	return { refs, table: `<table:table table:name="local-table">${rows.join('')}</table:table>` };
}

function content(
	book: Workbook,
	sheet: Worksheet,
	chart: ChartObject,
	width: string,
	height: string,
	loss: Set<string>,
	flat: boolean,
): string | undefined {
	const kind = chartClasses.get(chart.chartType);
	if (!kind || !chart.series.length || chart.extraGroups?.length) return undefined;
	const address = (ref: string | undefined, single = false) => {
		if (!ref) return undefined;
		const entry = resolveSparklineRange(book, sheet, ref);
		if (!entry) return undefined;
		const { start, end } = entry.range;
		if (start.row === end.row && start.col === end.col)
			return sheetRef(entry.sheet.name) + formatAddress(start);
		if (!single && (start.row === end.row || start.col === end.col))
			return tableRange(entry.sheet.name, entry.range);
		return undefined;
	};
	let refs = chart.series.map((series) => ({
		values: address(series.valuesRef),
		name: address(series.nameRef, true),
		categories: address(series.categoriesRef),
	}));
	let table = '';
	if (
		refs.some((r, i) => {
			const series = chart.series[i]!;
			return (
				!r.values ||
				(!r.name && (series.name || series.nameRef)) ||
				(!r.categories && (series.categories.length || series.categoriesRef))
			);
		})
	) {
		if (
			chart.series.some(
				(s) => !s.values.length || s.values.length > MAX_COL || s.categories.length > MAX_COL,
			)
		)
			return undefined;
		({ refs, table } = literalTable(chart));
		if (chart.series.some((s) => s.valuesRef || s.categoriesRef || s.nameRef))
			loss.add(
				'Some charts use cached values in .ods because their data sources could not be linked.',
			);
	}
	const scatter = chart.chartType === 'scatter';
	const categories = refs[0]?.categories;
	if (!scatter) {
		const first = chart.series[0]!.categories;
		for (const [index, ref] of refs.entries()) {
			if (ref.categories === categories) continue;
			const labels = chart.series[index]!.categories;
			if (!table || first.length !== labels.length || labels.some((label, i) => label !== first[i]))
				return undefined;
		}
	}
	if (scatter && refs.some((r) => !r.categories)) return undefined;
	const series = refs
		.map((r) => {
			const label = r.name ? ` chart:label-cell-address="${esc(r.name)}"` : '';
			const domain = scatter
				? `<chart:domain table:cell-range-address="${esc(r.categories!)}"/>`
				: '';
			return `<chart:series chart:class="chart:${kind}" chart:values-cell-range-address="${esc(r.values!)}"${label}>${domain}</chart:series>`;
		})
		.join('');
	const labels =
		categories && !scatter
			? `<chart:categories table:cell-range-address="${esc(categories)}"/>`
			: '';
	const axes =
		`<chart:axis chart:dimension="x" chart:name="x">${labels}</chart:axis>` +
		'<chart:axis chart:dimension="y" chart:name="y"/>';
	const vertical = chart.chartType === 'bar';
	const percent = chart.grouping === 'percentStacked';
	const stacked = percent || chart.grouping === 'stacked';
	const title = chart.title ? `<chart:title>${paragraphs(chart.title)}</chart:title>` : '';
	const legend = chart.showLegend
		? `<chart:legend chart:legend-position="${legendPositions[chart.legendPosition ?? 'r']}"/>`
		: '';
	loss.add('Chart formatting, axes and annotations may differ in .ods.');
	const start = flat
		? `<office:document ${namespaces} office:version="1.3" office:mimetype="${mime}">`
		: `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${namespaces} office:version="1.3">`;
	return (
		start +
		'<office:automatic-styles><style:style style:name="plot" style:family="chart">' +
		`<style:chart-properties chart:vertical="${vertical}" chart:stacked="${stacked}" chart:percentage="${percent}"/>` +
		'</style:style></office:automatic-styles><office:body><office:chart>' +
		`<chart:chart chart:class="chart:${kind}" svg:width="${width}" svg:height="${height}" xlink:type="simple" xlink:href="${table ? '.' : '..'}">` +
		`${title}${legend}<chart:plot-area chart:style-name="plot">${axes}${series}</chart:plot-area>${table}` +
		'</chart:chart></office:chart></office:body>' +
		(flat ? '</office:document>' : '</office:document-content>')
	);
}

export class ChartWriter {
	private readonly objects = new Map<string, string>();

	constructor(private readonly flat = false) {}

	object(
		book: Workbook,
		sheet: Worksheet,
		chart: ChartObject,
		width: string,
		height: string,
		loss: Set<string>,
	): string | undefined {
		const xml = content(book, sheet, chart, width, height, loss, this.flat);
		if (!xml) {
			loss.add('Some charts have an unsupported type or data source and were not saved in .ods.');
			return undefined;
		}
		if (this.flat) return `<draw:object>${xml}</draw:object>`;
		const path = `Object${this.objects.size + 1}`;
		this.objects.set(path, xml);
		return `<draw:object xlink:href="./${path}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
	}

	write(zip: JSZip, date: Date): string {
		let entries = '';
		for (const [path, xml] of this.objects) {
			zip.file(`${path}/content.xml`, xml, { date, createFolders: false });
			entries +=
				`<manifest:file-entry manifest:full-path="${path}/" manifest:media-type="${mime}"/>` +
				`<manifest:file-entry manifest:full-path="${path}/content.xml" manifest:media-type="text/xml"/>`;
		}
		return entries;
	}
}
