import type JSZip from 'jszip';
import { openZip } from '../opc/zip-limits';
import {
	chartExSummaryFromModel,
	chartSummaryView,
	chartThemePalette,
	parseChartExSpace,
	type ChartViewModel,
} from '../chart/index';
import { parseThemeXml } from '../drawingml/theme';
import { CHART_EX_PART } from './prepare-embedded';

/**
 * Fallback for embedded workbooks whose ChartEx part is not anchored on a worksheet drawing
 * (for example, a chartsheet-hosted `xl/charts/chartEx*.xml`). Reads cached series values and
 * theme colours through the shared `ooxml-core/chart` parser and view builder.
 */
export async function readStandaloneChartEx(
	bytes: Uint8Array,
): Promise<ChartViewModel | undefined> {
	let zip: JSZip;
	try {
		zip = await openZip(bytes);
	} catch {
		return undefined;
	}
	const parts = Object.keys(zip.files)
		.map((name) => ({ name, match: CHART_EX_PART.exec(name) }))
		.filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
		.sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
	if (parts.length === 0) return undefined;
	let palette = chartThemePalette(undefined);
	const themeEntry = zip.file('xl/theme/theme1.xml');
	if (themeEntry) {
		try {
			const theme = parseThemeXml(await themeEntry.async('string'));
			palette = chartThemePalette(theme.colorScheme, {
				...(theme.fontScheme.major.latin ? { major: theme.fontScheme.major.latin } : {}),
				...(theme.fontScheme.minor.latin ? { minor: theme.fontScheme.minor.latin } : {}),
			});
		} catch {
			// Fall back to the default Office chart theme palette.
		}
	}
	for (const { name } of parts) {
		try {
			const xml = await zip.file(name)?.async('string');
			if (!xml) continue;
			const parsed = parseChartExSpace(xml);
			const extended = chartExSummaryFromModel(parsed.chartExSpace);
			if (extended.summary) return chartSummaryView(extended.summary, palette);
		} catch {
			// Try the next ChartEx part if one is malformed.
		}
	}
	return undefined;
}
