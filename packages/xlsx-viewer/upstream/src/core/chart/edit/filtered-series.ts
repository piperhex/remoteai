// Series hidden by a chart filter ([MS-ODRAWXML] 2.3.4: `c15:filteredBarSeries`,
// `c15:filteredLineSeries`... in a chart group's extension list, under the extension URI
// {02D57815-91ED-43cb-92C2-25804820EDAC}). A hidden series keeps its data, references and
// formatting inside the extension, as PowerPoint and Excel write it when the Chart Filters pane
// clears a series: hiding moves the series there, restoring moves it back to its group, in plot
// order, and removing drops it.
import { NS, buildXml, elements, first, parseXml, type XmlElement } from '../../xml/index';
import type { ChartGroupKind, ChartPlotGroup, ChartSpace } from '../model';
import type { ChartSpaceSeries } from '../model-series';
import { parseSeries } from '../parse-series';
import { seriesXml } from '../write-series';
import { CHART_ROOT_BINDINGS } from '../xml-fragment';
import { chartSeriesEntries, editChartSpace } from './draft';

const C15 = 'http://schemas.microsoft.com/office/drawing/2012/chart';
const FILTERED_URI = '{02D57815-91ED-43cb-92C2-25804820EDAC}';

/** The filtered series element of each group family ([MS-ODRAWXML] CT_FilteredXxxSeries). */
export const FILTERED_SERIES_WRAPPER: Readonly<Record<ChartGroupKind, string>> = {
	bar: 'filteredBarSeries',
	line: 'filteredLineSeries',
	stock: 'filteredLineSeries',
	area: 'filteredAreaSeries',
	pie: 'filteredPieSeries',
	doughnut: 'filteredPieSeries',
	ofPie: 'filteredPieSeries',
	scatter: 'filteredScatterSeries',
	radar: 'filteredRadarSeries',
	bubble: 'filteredBubbleSeries',
	surface: 'filteredSurfaceSeries',
};

const EMPTY_EXTENSIONS = `<c:extLst xmlns:c="${NS.c}"/>`;

function extensionList(group: ChartPlotGroup): XmlElement {
	return parseXml(group.extLst ?? EMPTY_EXTENSIONS, { label: 'Chart extension list' })
		.documentElement;
}

/** The hidden series elements (`c15:ser`) of `extLst`, with their wrapper. */
function filteredEntries(extLst: XmlElement): XmlElement[] {
	return elements(extLst)
		.filter((ext) => ext.localName === 'ext' && ext.getAttribute('uri') === FILTERED_URI)
		.flatMap((ext) =>
			elements(ext).filter((wrapper) => /^filtered\w*Series$/u.test(wrapper.localName)),
		)
		.flatMap((wrapper) => elements(wrapper).filter((item) => item.localName === 'ser'));
}

const entryIndex = (entry: XmlElement): number | undefined => {
	const value = first(entry, 'idx', NS.c)?.getAttribute('val');
	return value === null || value === undefined ? undefined : Number(value);
};

/** Writes `extLst` back to the group, dropping wrappers, the extension and the list once empty. */
function storeExtensions(group: ChartPlotGroup, extLst: XmlElement): void {
	for (const ext of elements(extLst)) {
		if (ext.getAttribute('uri') !== FILTERED_URI) continue;
		for (const wrapper of elements(ext))
			if (/^filtered\w*Series$/u.test(wrapper.localName) && elements(wrapper).length === 0)
				ext.removeChild(wrapper);
		if (elements(ext).length === 0) extLst.removeChild(ext);
	}
	if (elements(extLst).length === 0) delete group.extLst;
	else group.extLst = buildXml(extLst);
}

const REFERENCES = new Set(['strRef', 'numRef', 'multiLvlStrRef']);

function references(entry: XmlElement): XmlElement[] {
	const found: XmlElement[] = [];
	const visit = (element: XmlElement) => {
		for (const child of elements(element)) {
			if (child.namespaceURI === NS.c && REFERENCES.has(child.localName)) found.push(child);
			else if (child.localName !== 'extLst') visit(child);
		}
	};
	visit(entry);
	return found;
}

/**
 * A hidden series names its cells in `c15:formulaRef/c15:sqref` instead of `c:f`, as Excel 16 writes
 * a series its Chart Filters (`Series.IsFiltered`) hide, so the cells are not recalculated into it.
 */
function formulasToReferences(entry: XmlElement): void {
	const doc = entry.ownerDocument;
	for (const reference of references(entry)) {
		const formula = first(reference, 'f', NS.c);
		if (!formula) continue;
		const extLst = doc.createElementNS(NS.c, 'c:extLst');
		const ext = doc.createElementNS(NS.c, 'c:ext');
		ext.setAttribute('uri', FILTERED_URI);
		const ref = doc.createElementNS(C15, 'c15:formulaRef');
		const sqref = doc.createElementNS(C15, 'c15:sqref');
		sqref.textContent = formula.textContent ?? '';
		ref.appendChild(sqref);
		ext.appendChild(ref);
		extLst.appendChild(ext);
		reference.replaceChild(extLst, formula);
	}
}

/** The reverse of {@link formulasToReferences}, for a series shown again. */
function referencesToFormulas(entry: XmlElement): void {
	const doc = entry.ownerDocument;
	for (const reference of references(entry)) {
		const extLst = first(reference, 'extLst', NS.c);
		if (!extLst || first(reference, 'f', NS.c)) continue;
		const ext = elements(extLst).find((item) => item.getAttribute('uri') === FILTERED_URI);
		const sqref = ext && first(first(ext, 'formulaRef', C15), 'sqref', C15);
		if (!ext || !sqref) continue;
		const formula = doc.createElementNS(NS.c, 'c:f');
		formula.textContent = sqref.textContent ?? '';
		reference.insertBefore(formula, reference.firstChild);
		extLst.removeChild(ext);
		if (elements(extLst).length === 0) reference.removeChild(extLst);
	}
}

/** The `c:idx` of every series a filter hides, in document order. */
export function chartFilteredSeriesIndexes(space: ChartSpace): number[] {
	return space.plotArea.groups.flatMap((group) =>
		group.extLst
			? filteredEntries(extensionList(group)).flatMap((entry) => {
					const index = entryIndex(entry);
					return index === undefined ? [] : [index];
				})
			: [],
	);
}

function appendHiddenSeries(
	extLst: XmlElement,
	kind: ChartGroupKind,
	series: ChartSpaceSeries,
	position: number,
): void {
	const doc = extLst.ownerDocument;
	// Each filtered series extension contains one wrapper with one c15:ser.
	const ext = doc.createElementNS(NS.c, 'c:ext');
	ext.setAttribute('uri', FILTERED_URI);
	ext.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:c15', C15);
	const wrapper = doc.createElementNS(C15, `c15:${FILTERED_SERIES_WRAPPER[kind]}`);
	ext.appendChild(wrapper);
	extLst.appendChild(ext);
	const declarations = [...CHART_ROOT_BINDINGS]
		.map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`)
		.join('');
	const written = seriesXml({ bindings: CHART_ROOT_BINDINGS }, series, position)
		.replace(/^<c:ser>/u, `<c15:ser xmlns:c15="${C15}"${declarations}>`)
		.replace(/<\/c:ser>$/u, '</c15:ser>');
	const hidden = parseXml(written, { label: 'Chart series' }).documentElement;
	formulasToReferences(hidden);
	const moved = doc.importNode(hidden, true) as XmlElement;
	// The extension declares `c15`; the series repeats none of the declarations it was parsed with.
	for (const attribute of [...moved.attributes])
		if (attribute.name.startsWith('xmlns')) moved.removeAttribute(attribute.name);
	wrapper.appendChild(moved);
}

/** Move a combination's hidden series into the new family along with its visible series.
 * Rebuild the wrapper and change the vectors (e.g. cat/val to xVal/yVal) in one pass. */
export function convertFilteredSeries(
	sources: readonly ChartPlotGroup[],
	target: ChartPlotGroup,
	convert: (series: ChartSpaceSeries, from: ChartPlotGroup) => ChartSpaceSeries,
): void {
	if (
		!sources.some((group) => group.extLst) ||
		(sources.length === 1 && sources[0]!.kind === target.kind)
	)
		return;
	const dest = extensionList(target);
	// newGroup inherits the first plot's extensions. Keep unrelated entries intact.
	for (const old of filteredEntries(dest)) old.parentNode!.removeChild(old);
	let count = 0;
	for (const source of sources) {
		if (!source.extLst) continue;
		for (const hidden of filteredEntries(extensionList(source))) {
			referencesToFormulas(hidden);
			const parsed = parseSeries({ issues: [] }, hidden);
			appendHiddenSeries(
				dest,
				target.kind,
				convert(parsed, source),
				parsed.index ?? target.series.length + count,
			);
			count++;
		}
	}
	if (count) storeExtensions(target, dest);
}

/** Hides the series whose `c:idx` is `index`: it moves into its group's filtered series. */
export function filterChartSeries(space: ChartSpace, index: number): ChartSpace {
	return editChartSpace(space, (draft) => {
		const plotted = chartSeriesEntries(draft);
		const entry = plotted.find(({ series }) => series.index === index);
		if (!entry) throw new RangeError(`No chart series with idx ${index}`);
		const { group, position } = entry;
		if (plotted.length < 2) throw new RangeError('The chart must keep its last series visible');
		// The stock chart schema requires plotted series in the group.
		if (group.kind === 'stock' && group.series.length < 2)
			throw new RangeError('The stock group must keep its last series visible');
		const extLst = extensionList(group);
		appendHiddenSeries(extLst, group.kind, entry.series, position);
		group.series.splice(position, 1);
		storeExtensions(group, extLst);
	});
}

/** Takes the hidden series `index` out of every group's filtered series; returns the group. */
function takeEntry(draft: ChartSpace, index: number) {
	for (const group of draft.plotArea.groups) {
		if (!group.extLst) continue;
		const extLst = extensionList(group);
		const entry = filteredEntries(extLst).find((item) => entryIndex(item) === index);
		if (!entry) continue;
		entry.parentNode!.removeChild(entry);
		storeExtensions(group, extLst);
		return { group, entry };
	}
	throw new RangeError(`No hidden chart series with idx ${index}`);
}

/** Shows the hidden series `index` again, in its group at its plot position. */
export function restoreChartFilteredSeries(space: ChartSpace, index: number): ChartSpace {
	return editChartSpace(space, (draft) => {
		const { group, entry } = takeEntry(draft, index);
		referencesToFormulas(entry);
		const series: ChartSpaceSeries = parseSeries({ issues: [] }, entry);
		const at = group.series.findIndex(
			(item) => (item.order ?? item.index ?? 0) > (series.order ?? index),
		);
		group.series.splice(at < 0 ? group.series.length : at, 0, series);
	});
}

/** Drops the hidden series `index` (its data leaves the part). */
export function removeChartFilteredSeries(space: ChartSpace, index: number): ChartSpace {
	return editChartSpace(space, (draft) => {
		takeEntry(draft, index);
	});
}
