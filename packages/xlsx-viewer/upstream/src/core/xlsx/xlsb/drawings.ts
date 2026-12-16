// BrtDrawing ([MS-XLSB] 2.4.354) names a DrawingML part. The XML drawing
// reader and writer can use it unchanged. Give them only its local drawing
// dependencies, never the binary sheet or the binary workbook's relationships.
import { CHART_COLOR_STYLE_CONTENT_TYPE, CHART_COLOR_STYLE_REL } from '../../chart/color-style';
import { CHART_EX_PART_CONTENT_TYPE, CHART_EX_RELATIONSHIP_TYPE } from '../../chart/ex/new-part';
import { CHART_STYLE_CONTENT_TYPE, CHART_STYLE_REL } from '../../chart/ex/style-part';
import { DIAGRAM_CONTENT_TYPES } from '../../diagram/relationships';
import { buildContentTypesXml, parseContentTypes } from '../../opc/content-types';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import { buildRelationshipsXml, relationshipsPartFor } from '../../opc/relationships';
import { NS } from '../../xml/index';
import { loadXlsxChartEngine, packageHasCharts } from '../chart-engine';
import type { FormControlObject, Workbook, Worksheet } from '../model';
import { parseDrawing } from '../read/drawing';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { resolveSmartArt } from '../read/smart-art';
import { readChartSheet } from './chart-sheet';
import { isPackageImage } from './package-image';

const encoder = new TextEncoder();
const types = new Map<string, string>([
	[REL.chart, CONTENT_TYPES.chart],
	[REL.themeOverride, 'application/vnd.openxmlformats-officedocument.themeOverride+xml'],
	[CHART_EX_RELATIONSHIP_TYPE, CHART_EX_PART_CONTENT_TYPE],
	[CHART_STYLE_REL, CHART_STYLE_CONTENT_TYPE],
	[CHART_COLOR_STYLE_REL, CHART_COLOR_STYLE_CONTENT_TYPE],
	[REL.diagramData, DIAGRAM_CONTENT_TYPES.data],
	[REL.diagramLayout, DIAGRAM_CONTENT_TYPES.layout],
	[REL.diagramQuickStyle, DIAGRAM_CONTENT_TYPES.quickStyle],
	[REL.diagramColors, DIAGRAM_CONTENT_TYPES.colors],
	[REL.diagramDrawing, DIAGRAM_CONTENT_TYPES.drawing],
]);

function supported(type: string, path: string, content: string): boolean {
	if (type === REL.image)
		return /^xl\/media\/[\w.-]+$/i.test(path) && isPackageImage(path, content);
	const chart =
		type === REL.chart ||
		type === CHART_EX_RELATIONSHIP_TYPE ||
		type === CHART_STYLE_REL ||
		type === CHART_COLOR_STYLE_REL;
	const folder =
		type === REL.drawing
			? 'drawings'
			: chart
				? 'charts'
				: type === REL.themeOverride
					? 'theme'
					: 'diagrams';
	const expected = type === REL.drawing ? CONTENT_TYPES.drawing : types.get(type);
	return (
		!!expected &&
		expected.toLowerCase() === content.toLowerCase() &&
		path.toLowerCase().startsWith(`xl/${folder}/`) &&
		/^xl\/\w+\/[\w.-]+\.xml$/i.test(path)
	);
}

/** Accept a complete graph or leave it out. A dangling r:id in carried XML
 * could otherwise point at an unrelated part allocated during conversion. */
function drawingParts(
	source: SourceIndex,
	drawing: string,
	known: ReadonlyMap<string, Uint8Array>,
) {
	const parts = new Map<string, Uint8Array>();
	const pending: { path: string; type: string }[] = [{ path: drawing, type: REL.drawing }];
	while (pending.length) {
		const { path, type } = pending.pop()!;
		const content = source.contentType(path);
		if (!content || !supported(type, path, content)) return undefined;
		if (parts.has(path) || known.has(path)) continue;
		const bytes = source.bytes(path);
		if (!bytes?.length) return undefined;
		parts.set(path, bytes);
		const links = source.rels(path);
		if (!links.size) continue;
		for (const rel of links.values()) {
			const target = source.target(path, rel);
			if (!target) return undefined;
			// A drawing owns its frames. Below those frames only styles, the
			// diagram cache and local image data are meaningful dependencies.
			if (type === REL.image || rel.type === REL.drawing) return undefined;
			if (type !== REL.drawing && rel.type !== REL.image) {
				const style =
					rel.type === CHART_STYLE_REL ||
					rel.type === CHART_COLOR_STYLE_REL ||
					rel.type === REL.themeOverride;
				const chart = type === REL.chart || type === CHART_EX_RELATIONSHIP_TYPE;
				const cache = type === REL.diagramData && rel.type === REL.diagramDrawing;
				if (!(style && chart) && !cache) return undefined;
			}
			pending.push({ path: target, type: rel.type });
		}
		parts.set(relationshipsPartFor(path), encoder.encode(buildRelationshipsXml(links)));
	}
	return parts;
}

// Admit the sheet only after its entire drawing can be carried. The sheet
// index used by names and the active tab must never count a failed import.
export class BinaryChartSheets {
	constructor(private readonly windowCount: number) {}
	readonly parts = new Map<string, Uint8Array>();
	readonly sheets = new Map<Worksheet, { xml: string; drawing: string }>();
	private readonly seen = new Set<string>();

	add(
		source: SourceIndex,
		sheet: Worksheet,
		bytes: Uint8Array,
		target: string,
		max: number,
	): boolean {
		if (this.seen.has(target)) return false;
		this.seen.add(target);
		const data = readChartSheet(sheet, bytes, target, max, this.windowCount);
		if (!data) return false;
		const rel = source.rels(target).get(data.id);
		const drawing = rel?.type === REL.drawing && source.target(target, rel);
		if (!drawing || this.parts.has(drawing)) return false;
		const graph = drawingParts(source, drawing, this.parts);
		if (!graph) return false;
		for (const [path, bytes] of graph) this.parts.set(path, bytes);
		sheet.carriedSheet = 'other';
		sheet.carriedKind = 'chart';
		this.sheets.set(sheet, { xml: data.xml, drawing });
		return true;
	}
}

export async function loadBinaryDrawings(
	workbook: Workbook,
	source: SourceIndex,
	drawings: ReadonlyMap<Worksheet, string>,
	warn: (message: string) => void,
	remapChart?: (xml: string) => string,
	charts?: BinaryChartSheets,
	controlFrames?: ReadonlyMap<Worksheet, FormControlObject[]>,
): Promise<void> {
	const parts = workbook.source?.parts ?? new Map<string, Uint8Array>();
	const originalTypes = parts.get('[Content_Types].xml');
	const contentTypes = parseContentTypes(originalTypes && new TextDecoder().decode(originalTypes));
	contentTypes.defaults.set('rels', CONTENT_TYPES.rels);
	contentTypes.defaults.set('xml', CONTENT_TYPES.xml);
	const accepted = new Map<Worksheet, string>();
	const claimed = new Set<string>();
	function copyGraph(graph: ReadonlyMap<string, Uint8Array>) {
		for (const [path, bytes] of graph) {
			const content = source.contentType(path);
			const chart =
				content?.toLowerCase() === CONTENT_TYPES.chart.toLowerCase() ||
				content?.toLowerCase() === CHART_EX_PART_CONTENT_TYPE.toLowerCase();
			const xml = remapChart && chart ? source.text(path) : undefined;
			const next = xml && remapChart?.(xml);
			parts.set(path, next && next !== xml ? encoder.encode(next) : bytes);
			if (content && !path.endsWith('.rels')) contentTypes.overrides.set(`/${path}`, content);
		}
	}
	function project(sheet: Worksheet, drawing: string, xml: string, chart: boolean) {
		const folder = chart ? 'chartsheets' : 'worksheets';
		const part = `xl/${folder}/sheet${sheet.sheetId}.xml`;
		sheet.partName = part;
		contentTypes.overrides.set(
			`/${part}`,
			chart ? CONTENT_TYPES.chartsheet : CONTENT_TYPES.worksheet,
		);
		parts.set(part, encoder.encode(xml));
		parts.set(
			relationshipsPartFor(part),
			encoder.encode(
				buildRelationshipsXml(
					new Map([
						['rId1', { type: REL.drawing, target: `/${drawing}`, mode: 'Internal' as const }],
					]),
				),
			),
		);
	}
	if (charts) {
		copyGraph(charts.parts);
		for (const [sheet, { xml, drawing }] of charts.sheets) {
			claimed.add(drawing);
			project(sheet, drawing, xml, true);
		}
	}
	for (const [sheet, drawing] of drawings) {
		const graph = !claimed.has(drawing) && drawingParts(source, drawing, parts);
		if (!graph) {
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			warn(
				`The drawing on "${sheet.name}" has missing, shared or unsupported parts and was not imported. Keep the original .xlsb file.`,
			);
			continue;
		}
		claimed.add(drawing);
		copyGraph(graph);
		accepted.set(sheet, drawing);
	}
	if (!claimed.size) return;
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(contentTypes)));
	workbook.source = { parts };
	if (!accepted.size) return;
	const projected = new SourceIndex(parts);
	if (packageHasCharts(parts.keys(), (name) => projected.text(name))) await loadXlsxChartEngine();
	for (const [sheet, drawing] of accepted) {
		let objects: Worksheet['drawings'];
		try {
			objects = parseDrawing(projected, drawing, warn);
		} catch (error) {
			if (error instanceof Error && error.name === 'XmlLimitError') throw error;
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			warn(`The drawing on "${sheet.name}" could not be read. Keep the original .xlsb file.`);
			continue;
		}
		// Slicer and timeline frames are matched to their views after the PivotTables
		// and the worksheet drawings have both been read.
		const frames = objects.filter((o) => o.kind !== 'formControl' && o.kind !== 'embeddedObject');
		const controls = controlFrames?.get(sheet);
		if (controls) {
			for (const frame of objects) if (frame.kind === 'formControl') controls.push(frame);
		}
		const count = frames.length + (controls?.length ?? 0);
		if (!count || count !== objects.length) {
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			warn(
				`Some objects on "${sheet.name}" need additional worksheet records and could not be imported as DrawingML.`,
			);
		}
		if (!count) continue;
		sheet.drawings = frames;
		// The source worksheet is used only to find the original drawing when
		// writing. Its actual cells and settings come from the binary reader.
		project(
			sheet,
			drawing,
			`<worksheet xmlns="${NS.x}" xmlns:r="${NS.r}"><sheetData/><drawing r:id="rId1"/></worksheet>`,
			false,
		);
	}
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(contentTypes)));
	await resolveSmartArt(workbook.sheets, projected, warn);
}
