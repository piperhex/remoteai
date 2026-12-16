import type { ChartViewModel } from '../chart/index';
import { NS } from '../xml/index';
import { VISIO_CHART_OBJECT_MAX_BYTES } from './edit-chart-object-commands';
import type { VisioEmbeddedObject } from './model';
import type { VisioPackage } from './package';
import { attribute, children, yes, type Report } from './sheet';

const CHART_EX_VIEW_TYPES = new Set<ChartViewModel['type']>([
	'waterfall',
	'histogram',
	'treemap',
	'sunburst',
	'funnel',
	'boxWhisker',
	'regionMap',
]);

export const CHART_EX_PART = /^xl\/charts\/chartEx(\d+)\.xml$/i;

const CHART_EX_NAME = [...'xl/charts/chartex'].map((char) => char.charCodeAt(0));

/**
 * Whether a zip package names an `xl/charts/chartEx*` part, letter case aside: a zip stores its
 * entry names as written, so a package without that text has no such part. (Bytes compare with
 * bit 5 set, which lower-cases ASCII letters; a stray match only costs reading the package.)
 */
export function namesChartExPart(bytes: Uint8Array): boolean {
	const last = bytes.length - CHART_EX_NAME.length;
	search: for (let at = 0; at <= last; at++) {
		for (let index = 0; index < CHART_EX_NAME.length; index++)
			if ((bytes[at + index]! | 0x20) !== CHART_EX_NAME[index]) continue search;
		return true;
	}
	return false;
}

/** True when `type` is one of the Office 2016+ ChartEx (`cx:chartSpace`) families. */
export const isChartExViewType = (type: ChartViewModel['type']): boolean =>
	CHART_EX_VIEW_TYPES.has(type);

/**
 * An embedded Excel workbook that holds a chart (Insert > Chart in Visio, or this editor): the
 * Foreign shape's ForeignData is an Object whose relationship is a package. Anything else embedded
 * (a Word document, a PDF) is not read and the shape is reported as unsupported, as before.
 */
export async function readEmbeddedChartObject(
	pkg: VisioPackage,
	sourcePart: string,
	foreignData: Element,
	report: Report,
): Promise<VisioEmbeddedObject | undefined> {
	// A workbook inserted as a file can itself contain charts. The icon opens
	// the complete document and must never become a chart editing target.
	if (yes(attribute(foreignData, 'ShowAsIcon'))) return undefined;
	const refs = children(foreignData, 'Rel');
	const id = refs.length === 1 ? refs[0]?.getAttributeNS(NS.r, 'id') : undefined;
	const rel = id ? (await pkg.relationships(sourcePart)).get(id) : undefined;
	if (!rel || rel.mode !== 'Internal' || rel.type !== `${NS.r}/package`) return undefined;
	if (pkg.getPartByteLength(rel.target) > VISIO_CHART_OBJECT_MAX_BYTES) {
		report('embedded-object-limit', 'An embedded object is larger than 8 MiB and was not read.');
		return undefined;
	}
	const bytes = await pkg.readBytes(rel.target);
	const reader = await import('#embedded-workbook-chart').catch(() => {
		report('embedded-chart-reader-unavailable', 'The embedded chart reader could not be loaded.');
		return undefined;
	});
	const embedded = await reader?.readEmbeddedChart(bytes);
	// The standalone ChartEx fallback (and the chart reader with it) loads only for a package that
	// names a ChartEx part; an embedded Word document or PDF never needs it.
	const view =
		embedded?.view ??
		(namesChartExPart(bytes)
			? await (await import('./prepare-embedded-chartex')).readStandaloneChartEx(bytes)
			: undefined);
	if (!view) return undefined;
	const chartEx =
		!embedded ||
		Boolean(embedded.chart.partName && CHART_EX_PART.test(embedded.chart.partName)) ||
		isChartExViewType(view.type);
	const objectType = Number(foreignData.getAttribute('ObjectType'));
	return {
		...(Number.isFinite(objectType) ? { objectType } : {}),
		bytes,
		chart: view,
		...(chartEx ? { chartEx: true } : {}),
	};
}
