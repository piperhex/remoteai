import { NS, parseXml } from '../../xml/index';
import { xlsxChartKit } from '../chart-engine';
import { forEachChart } from '../drawing-charts';
import type { ChartObject, Workbook } from '../model';
import { afterRemoval, carriedPartsReading, linksReadBy, renumberLinks } from './external-refs';
import { chartReferences } from '../../chart/references';

// A formula carried in extension data has no model owner to rewrite.
function onlyModelledLinks(xml: string, book: number): boolean {
	const doc = parseXml(xml);
	if (doc.documentElement.namespaceURI !== NS.c || doc.documentElement.localName !== 'chartSpace')
		return false;
	const { chartSpace } = xlsxChartKit().parseChartSpace(doc.documentElement);
	const nodes = new Set(chartReferences(chartSpace, doc.documentElement).map((ref) => ref.node));
	for (const node of Array.from(doc.getElementsByTagName('*'))) {
		if (node.localName !== 'f') continue;
		const formula = node.textContent ?? '';
		if (![...formula.matchAll(/\[(\d+)\]/g)].some((match) => Number(match[1]) >= book)) continue;
		if (!nodes.has(node) || !linksReadBy(formula).some((id) => id >= book)) return false;
	}
	return true;
}

/** Plan before the undo step. Every series must be convertible, including
 * combination groups, charts inside shapes and unsaved copies of sheets. */
export function chartLinkPlan(
	workbook: Workbook,
	book: number,
	reads: (formula: string, sheet: number) => boolean,
): Map<ChartObject, ChartObject> | undefined {
	const replacements = new Map<ChartObject, ChartObject>();
	const editable = new Set<string>();
	const renumber = afterRemoval(book);
	function update(chart: ChartObject, index: number): boolean {
		const affects = (f: string | undefined) =>
			!!f && (reads(f, index) || linksReadBy(f).some((id) => id > book));
		const space = chart.chartSpace;
		const affected = space && chartReferences(space).some(({ source }) => affects(source.formula));
		if (!space || chart.editBlocked)
			return (
				!affected &&
				!chart.series.some((s) => [s.nameRef, s.categoriesRef, s.valuesRef].some(affects))
			);
		if (chart.partName) editable.add(chart.partName);
		if (chart.copiedFrom) editable.add(chart.copiedFrom);
		if (!affected) return true;
		const draft = structuredClone(space);
		for (const { source, owner, title, seriesName } of chartReferences(draft)) {
			if (!reads(source.formula!, index)) {
				source.formula = renumberLinks(source.formula!, renumber);
				continue;
			}
			const cache = source.cache;
			if (!cache?.points.length || (source.kind !== 'strRef' && source.kind !== 'numRef'))
				return false;
			if (owner) {
				if (
					cache.points.length !== 1 ||
					(cache.points[0]!.index ?? 0) !== 0 ||
					(cache.pointCount ?? 1) !== 1 ||
					owner.tx?.rich ||
					owner.tx?.value !== undefined
				)
					return false;
				const value = cache.points[0]!.value;
				owner.tx = seriesName
					? { value, text: value }
					: xlsxChartKit().chartPointLabelWithText(owner.tx, value);
				if (title) title.text = owner.tx.text ?? value;
			} else {
				source.kind = source.kind === 'numRef' ? 'numLit' : 'strLit';
				delete source.formula;
			}
		}
		replacements.set(chart, xlsxChartKit().chartObjectFromSpace(draft, chart));
		return true;
	}
	let blocked = false;
	workbook.sheets.forEach((sheet, index) => {
		forEachChart(sheet.drawings, (chart) => {
			if (!blocked && !update(chart, index)) blocked = true;
		});
	});
	if (
		blocked ||
		carriedPartsReading(
			workbook,
			book,
			(part, xml) => editable.has(part) && onlyModelledLinks(xml, book),
		).length
	)
		return;
	return replacements;
}
