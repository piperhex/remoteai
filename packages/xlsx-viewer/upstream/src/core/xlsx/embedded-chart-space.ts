// The chart of an embedded workbook (an OLE chart object: Visio's Insert > Chart, or a chart another
// document embeds) read and written as a neutral `ChartSpace`, so a host edits it through
// `chart/edit` and the chart data sheet (`chart/edit/data-sheet`) and embeds the result again.
//
// Write individual edits to known literal source cells. Changes that would grow, shift or
// replace a source range get a fresh sheet, so unrelated cells and formulas survive.
import { appendChartWorkbookSheet } from '../chart/workbook/append-sheet';
import { rebaseChartData } from '../chart/workbook/rebase-data';
import { chartSpaceRangeConflicts, chartSpaceWorkbookWrites } from '../chart/workbook/space-writes';
import { needsChartDataSheet, writeChartWorkbookUpdates } from '../chart/workbook/writer';
import type { ChartColorScheme } from '../chart/color-palettes';
import { chartColorScheme } from '../chart/render/chart-colors';
import type { ChartSpace } from '../chart/model';
import { parseChartSpace } from '../chart/parse-space';
import { chartIssuesLostOnWrite, writeChartSpaceOverSource } from '../chart/keep-source';
import { CHART_POINTS_LIMITED } from '../chart/point-limit';
import {
	CHART_MEDIA_FOLDERS,
	chartSpacePictureSources,
	embedChartPartPictures,
} from '../chart/picture-parts';
import { parseRelationships, relationshipsPartFor } from '../opc/relationships';
import type { ChartParseIssue } from '../chart/model-series';
import type { Workbook } from './model';
import { loadXlsx } from './read/index';
import { resolveLoadLimits } from './read/limits';
import { openPackage } from './read/package';

export interface EmbeddedChartSpace {
	/** The chart part (`xl/charts/chart1.xml`). */
	partName: string;
	/** Index of the sheet whose drawing holds the chart. */
	sheet: number;
	space: ChartSpace;
	/** Original chart XML and parser issues, retained for safe source-backed editing. */
	sourceXml: string;
	issues: ChartParseIssue[];
	editable: boolean;
	/** The workbook theme's colours (`accent1`, `dk1`, ... as `#RRGGBB`), to resolve scheme colours. */
	scheme: ChartColorScheme;
}

const decoder = new TextDecoder();

function locate(workbook: Workbook): EmbeddedChartSpace | undefined {
	for (const [sheet, ws] of workbook.sheets.entries())
		for (const drawing of ws.drawings) {
			if (drawing.kind !== 'chart' || !drawing.partName) continue;
			const bytes = workbook.source?.parts.get(drawing.partName);
			if (!bytes) continue;
			const sourceXml = decoder.decode(bytes);
			const { chartSpace, issues } = parseChartSpace(sourceXml);
			if (chartSpace.plotArea.groups.length)
				return {
					partName: drawing.partName,
					sheet,
					space: chartSpace,
					sourceXml,
					issues,
					editable: chartIssuesLostOnWrite(issues).length === 0,
					scheme: chartColorScheme(workbook.theme),
				};
		}
	return undefined;
}

/** The first chart of an embedded workbook as a `ChartSpace`, or undefined when there is none. */
export async function readEmbeddedChartSpace(
	bytes: Uint8Array,
): Promise<EmbeddedChartSpace | undefined> {
	try {
		const workbook = await loadXlsx(bytes);
		const found = locate(workbook);
		const parts = workbook.source?.parts;
		if (!found || !parts) return found;
		// The pictures of its picture fills, so the painter draws them.
		const rels = parseRelationships(
			decoder.decode(parts.get(relationshipsPartFor(found.partName)) ?? new Uint8Array()),
		);
		const pictures = await chartSpacePictureSources(found.space, found.partName, rels, (part) =>
			parts.get(part),
		);
		if (Object.keys(pictures).length) found.space.pictureSources = pictures;
		return found;
	} catch {
		return undefined;
	}
}

async function writeData(bytes: Uint8Array, found: EmbeddedChartSpace, space: ChartSpace) {
	const writes = chartSpaceWorkbookWrites(space, found.space);
	const structural =
		chartSpaceRangeConflicts(space, found.space).length > 0 || needsChartDataSheet(writes);
	if (!structural) {
		if (!writes.length) return { bytes, space };
		const updated = await writeChartWorkbookUpdates(bytes, writes, { literalCellsOnly: true });
		if (!updated.unresolved) return { bytes: updated.bytes ?? bytes, space };
	}
	if (found.issues.some((issue) => issue.code === CHART_POINTS_LIMITED))
		throw new Error('The cells this chart reads its data from could not be updated.');
	let next: ChartSpace;
	const allocated = await appendChartWorkbookSheet(bytes, (name) => {
		const layout = rebaseChartData(space, name);
		next = layout.chartSpace;
		return layout.rows;
	});
	return { bytes: allocated.bytes, space: next! };
}

/**
 * The embedded workbook `bytes` with its first chart replaced by `space` (from
 * {@link readEmbeddedChartSpace}, edited). Throws when the workbook has no chart.
 */
export async function writeEmbeddedChartSpace(
	bytes: Uint8Array,
	space: ChartSpace,
): Promise<Uint8Array> {
	const workbook = await loadXlsx(bytes);
	const found = locate(workbook);
	if (!found) throw new Error('The embedded workbook has no chart.');
	// Validate before changing workbook cells, including callers bypassing the UI.
	const written = writeChartSpaceOverSource(found.sourceXml, space, { declarationBreak: '\n' });
	if (written === found.sourceXml) return bytes;
	if (workbook.signatures)
		throw new Error('Editing this chart requires an unsigned copy of the embedded workbook.');
	const { bytes: base, space: next } = await writeData(bytes, found, space);
	const zip = await openPackage(base, resolveLoadLimits());
	// No folder entries: an Open XML package lists parts only.
	zip.file(
		found.partName,
		writeChartSpaceOverSource(found.sourceXml, next, { declarationBreak: '\n' }),
		{
			createFolders: false,
		},
	);
	// Pictures chosen in the Format pane become media parts of the workbook's chart part.
	await embedChartPartPictures(zip, found.partName, CHART_MEDIA_FOLDERS.xlsx, space.pictureSources);
	return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
