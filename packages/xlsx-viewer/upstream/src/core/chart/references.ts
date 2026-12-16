import { children, elements, first, NS, type XmlElement } from '../xml/index';
import type { ChartSpace } from './model';
import type { ChartDataLabels, ChartDataSource, ChartText, ChartTitle } from './model-series';

/** A reference and the text that displays its first point, if any. With a
 * source tree, also locate the exact formula to patch in a carried chart. */
export interface ChartReference {
	source: ChartDataSource;
	owner?: { tx?: ChartText };
	title?: ChartTitle;
	seriesName?: true;
	node?: XmlElement;
}

const child = (parent: XmlElement | undefined, name: string) => first(parent, name, NS.c);
const list = (parent: XmlElement | undefined, name: string) =>
	parent ? children(parent, name, NS.c) : [];

/** Order is stable across a clone of the chart. Extension formulas and
 * unrecognised children have no model owner and are never patched here. */
export function chartReferences(space: ChartSpace, root?: XmlElement): ChartReference[] {
	const result: ChartReference[] = [];
	function add(
		source: ChartDataSource | undefined,
		holder: XmlElement | undefined,
		owner?: ChartReference['owner'],
		kind?: 'series' | 'title',
	) {
		if (!source?.formula) return;
		const entry: ChartReference = { source };
		if (owner) {
			entry.owner = owner;
			if (kind === 'series') entry.seriesName = true;
			if (kind === 'title') entry.title = owner;
		}
		if (holder && source.kind) {
			const node = child(child(holder, source.kind), 'f');
			if (node && node.textContent === source.formula) entry.node = node;
		}
		result.push(entry);
	}
	function title(item: ChartTitle | undefined, node: XmlElement | undefined) {
		add(item?.tx?.reference, child(child(node, 'title'), 'tx'), item, 'title');
	}
	function labels(items: ChartDataLabels | undefined, node: XmlElement | undefined) {
		if (!items) return;
		const nodes = list(child(node, 'dLbls'), 'dLbl');
		items.labels.forEach((item, i) => add(item.tx?.reference, child(nodes[i], 'tx'), item));
	}
	const chart = child(root, 'chart');
	title(space.title, chart);
	const plot = child(chart, 'plotArea');
	const parts = plot ? elements(plot).filter((node) => node.namespaceURI === NS.c) : [];
	const axes = parts.filter((node) => /^(?:cat|val|date|ser)Ax$/.test(node.localName));
	space.plotArea.axes.forEach((axis, i) => title(axis.title, axes[i]));
	const groups = parts.filter((node) => /Chart$/.test(node.localName));
	space.plotArea.groups.forEach((group, i) => {
		labels(group.dataLabels, groups[i]);
		const nodes = list(groups[i], 'ser');
		group.series.forEach((series, j) => {
			const node = nodes[j];
			add(series.tx?.reference, child(node, 'tx'), series, 'series');
			add(series.categories, child(node, 'cat'));
			add(series.values, child(node, 'val'));
			add(series.xValues, child(node, 'xVal'));
			add(series.yValues, child(node, 'yVal'));
			add(series.bubbleSizes, child(node, 'bubbleSize'));
			labels(series.dataLabels, node);
			const bars = list(node, 'errBars');
			series.errorBars?.forEach((bar, k) => {
				add(bar.plus, child(bars[k], 'plus'));
				add(bar.minus, child(bars[k], 'minus'));
			});
			const lines = list(node, 'trendline');
			series.trendlines?.forEach(({ label }, k) =>
				add(label?.tx?.reference, child(child(lines[k], 'trendlineLbl'), 'tx'), label),
			);
		});
	});
	return result;
}
