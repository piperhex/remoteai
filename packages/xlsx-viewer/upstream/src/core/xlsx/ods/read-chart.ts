import type { ChartPointBudget } from '../../chart/point-limit';
import type { ChartObject, ChartSeries, Workbook } from '../model';
import { chartData } from './chart-data';
import { categoryValue } from '../chart-label';
import { NS, attr, child, is, kids } from './odf';
import { cellText } from './read-cell';
import { chartClasses, legendPositions } from './chart-types';

/** ODF 1.3 section 11. A domain holds a scatter series' X values. Other charts share
 * their category labels on the horizontal axis. No linked document is opened. */
export function readChart(
	root: Element,
	book: Workbook,
	budget: ChartPointBudget,
	warn: (message: string) => void,
): Omit<ChartObject, 'anchor'> | undefined {
	const body = child(root, NS.office, 'body');
	const chart = child(child(body, NS.office, 'chart'), NS.chart, 'chart');
	const plot = child(chart, NS.chart, 'plot-area');
	if (!chart || !plot) return undefined;
	const href = attr(chart, NS.xlink, 'href');
	if (href && !['.', '..', './', '../'].includes(href)) return undefined;
	const raw = attr(chart, NS.chart, 'class')?.split(':').pop();
	let type = [...chartClasses].find(([, name]) => name === raw)?.[0];
	if (!type) return undefined;
	const style = kids(child(root, NS.office, 'automatic-styles')).find(
		(node) =>
			is(node, NS.style, 'style') &&
			attr(node, NS.style, 'name') === attr(plot, NS.chart, 'style-name'),
	);
	const props = child(style, NS.style, 'chart-properties');
	const flag = (name: string) => ['true', '1'].includes(attr(props, NS.chart, name) ?? '');
	if (type === 'column' && flag('vertical')) type = 'bar';
	const data = chartData(
		book,
		child(chart, NS.table, 'table'),
		budget,
		href === '..' || href === '../',
	);
	const nodes = kids(plot);
	const x = nodes.find((el) => is(el, NS.chart, 'axis') && attr(el, NS.chart, 'dimension') === 'x');
	const categories = child(x, NS.chart, 'categories') ?? child(plot, NS.chart, 'categories');
	let domain = attr(categories, NS.table, 'cell-range-address');
	const series: ChartSeries[] = [];
	for (const node of nodes) {
		if (!is(node, NS.chart, 'series')) continue;
		const kind = attr(node, NS.chart, 'class')?.split(':').pop();
		if (kind && kind !== raw) return undefined;
		const values = data(attr(node, NS.chart, 'values-cell-range-address'));
		if (!values) return undefined;
		if (type === 'scatter')
			domain = attr(child(node, NS.chart, 'domain'), NS.table, 'cell-range-address') ?? domain;
		const labels = data(domain);
		if ((domain || type === 'scatter') && !labels) return undefined;
		const name = attr(node, NS.chart, 'label-cell-address');
		const title = data(name, true);
		if (name && !title) warn('Some chart series names could not be imported.');
		const item: ChartSeries = {
			values: values.values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)),
			categories: labels?.values.map(categoryValue) ?? [],
		};
		if (values.ref) item.valuesRef = values.ref;
		if (labels?.ref) item.categoriesRef = labels.ref;
		if (title?.ref) item.nameRef = title.ref;
		if (title) item.name = String(categoryValue(title.values[0] ?? null));
		series.push(item);
	}
	if (!series.length) return undefined;
	const legend = child(chart, NS.chart, 'legend');
	const position = attr(legend, NS.chart, 'legend-position');
	const result: Omit<ChartObject, 'anchor'> = {
		kind: 'chart',
		chartType: type,
		series,
		showLegend: !!legend,
	};
	for (const key of Object.keys(legendPositions) as (keyof typeof legendPositions)[])
		if (legendPositions[key] === position) result.legendPosition = key;
	const title = child(chart, NS.chart, 'title');
	if (title) result.title = cellText(title).text;
	if (flag('percentage')) result.grouping = 'percentStacked';
	else if (flag('stacked')) result.grouping = 'stacked';
	warn('Chart formatting, axes and annotations may differ from the OpenDocument original.');
	return result;
}
