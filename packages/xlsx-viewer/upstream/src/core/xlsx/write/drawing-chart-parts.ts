// Chart parts of a worksheet drawing, written with the chart engine: the light drawing writer
// (`drawing.ts`) calls these through `xlsxChartKit()` for the chart objects it meets.
import { writeChartExSpaceOverSource } from '../../chart/ex/keep-source';
import { parseChartSpace } from '../../chart/parse-space';
import { writeChartSpace } from '../../chart/write-space';
import { withUnmodelledChartChildren } from '../../chart/keep-unmodelled';
import { CHART_MEDIA_FOLDERS, embedChartPartPictures } from '../../chart/picture-parts';
import { isPendingChartPicture } from '../../chart/edit/picture';
import {
	chartIssuesLostOnWrite,
	patchChartFormulas,
	sameChartModel,
} from '../../chart/keep-source';
import type { ChartObject } from '../model';
import { CONTENT_TYPES } from '../read/package';
import { chartXml } from './chart';
import { writeChartColorStyle } from './chart-colors';
import { writeCopiedChartPart } from './chart-copy';
import { relativeTarget } from './drawing';
import type { PackageWriter } from './package-writer';

export { writeInsertedChartEx } from './chart-ex';
export { writeChartExSpaceOverSource };

/**
 * The part to write for a kept chart, or `undefined` when its model is the source part's (the part
 * is then copied byte for byte). An edited model is written with `writeChartSpace` in the source's
 * declaration style, keeping the source's unmodelled top-level children.
 */
export function editedChartPart(source: string, chart: ChartObject): string | undefined {
	if (!chart.chartSpace) return undefined;
	let parsed;
	try {
		parsed = parseChartSpace(source);
	} catch {
		return undefined;
	}
	const loaded = parsed.chartSpace;
	// The pictures the painter reads are not part of the XML.
	const { pictureSources: _pictures, ...model } = chart.chartSpace;
	if (sameChartModel(loaded, model)) return undefined;
	// A part with unmodelled content below the top level keeps its bytes (reference moves only).
	if (chartIssuesLostOnWrite(parsed.issues).length)
		return patchChartFormulas(source, loaded, chart.chartSpace);
	const declarationBreak = (/^<\?xml[^>]*\?>(\r\n|\n)?/.exec(source)?.[1] ?? '') as
		| ''
		| '\n'
		| '\r\n';
	return withUnmodelledChartChildren(
		source,
		writeChartSpace(chart.chartSpace, { declarationBreak }),
		chart.chartSpace.protection === null,
		!!loaded.pivotSource && !chart.chartSpace.pivotSource,
	);
}

/** Writes (or keeps) the chart part behind a chart object and returns its part name. */
export function writeChart(writer: PackageWriter, chart: ChartObject): string {
	const source = writer.source;
	if (chart.partName && source?.has(chart.partName)) {
		if (writer.has(chart.partName)) return chart.partName;
		const edited = editedChartPart(source.text(chart.partName) ?? '', chart);
		writer.carry(chart.partName);
		if (edited) writer.add(chart.partName, edited, CONTENT_TYPES.chart);
		writeChartColorStyle(writer, chart.partName, chart);
		storeChartPictures(writer, chart.partName, chart);
		return chart.partName;
	}
	// A chart a sheet copy made starts from the part it was copied from.
	if (!chart.partName && chart.copiedFrom && source?.has(chart.copiedFrom)) {
		const text = source.text(chart.copiedFrom) ?? '';
		return writeCopiedChartPart(
			writer,
			chart,
			chart.copiedFrom,
			editedChartPart(text, chart),
			relativeTarget,
		);
	}
	const part = writer.uniqueName(
		(n) => `xl/charts/chart${n}.xml`,
		source ? new Set(source.parts.keys()) : undefined,
	);
	const xml = chart.chartSpace
		? writeChartSpace(chart.chartSpace, { declarationBreak: '\n' })
		: chartXml(chart);
	writer.add(part, xml, CONTENT_TYPES.chart);
	writeChartColorStyle(writer, part, chart);
	storeChartPictures(writer, part, chart);
	return part;
}

/**
 * Pictures chosen in the Format pane this session are written under pending ids; once the package
 * is zipped they become media parts of the chart part (`chart/picture-parts`), ids rewritten.
 */
function storeChartPictures(writer: PackageWriter, part: string, chart: ChartObject): void {
	const sources = chart.chartSpace?.pictureSources;
	if (!sources || !Object.keys(sources).some(isPendingChartPicture)) return;
	writer.finish((zip) => embedChartPartPictures(zip, part, CHART_MEDIA_FOLDERS.xlsx, sources));
}
