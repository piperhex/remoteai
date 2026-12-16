// The diagram parts of the SmartArt graphics a workbook holds, read through the format-neutral
// `diagram` area (`loadDiagram`) as `src/core/docx/diagram.ts` does for Word: node text, layout id
// and the cached drawing. Loaded by `smart-art.ts` only for a workbook with SmartArt. Unedited parts
// are kept verbatim on save.
import { diagramNodesInTreeOrder } from '../../diagram/edit/node-tree';
import { loadDiagram } from '../../diagram/load';
import { parseDiagramDataModel } from '../../diagram/data-model';
import { GENERATED_DIAGRAM_CACHE_NOTICE } from '../../diagram/cache-metadata';
import { parseRelationships, resolvePartPath } from '../../opc/index';
import type { SmartArtObject, Worksheet } from '../model';
import type { SourceIndex } from './package';
import { SMART_ART_NOTICES } from '../smart-art-notices';
import { takePendingSmartArt, type PendingSmartArt } from './smart-art';

const NOTICES = SMART_ART_NOTICES;

/** Reads the diagram parts of one SmartArt object. Never throws: problems go to `issues`. */
async function resolveOne(object: SmartArtObject, info: PendingSmartArt, source: SourceIndex) {
	const { hostPart, relationshipIds } = info;
	const rels = source.rels(hostPart);
	const own = new Set(Object.values(relationshipIds));
	// Only the cached drawing the data model names is offered: guessing among the sheet's drawing
	// relationships could attach another diagram's drawing.
	let declared: string | undefined;
	const dataRel = relationshipIds.dataRelId ? rels.get(relationshipIds.dataRelId) : undefined;
	if (dataRel) {
		try {
			const xml = source.text(resolvePartPath(hostPart, dataRel.target));
			declared = xml ? parseDiagramDataModel(xml).drawingRelId : undefined;
		} catch {
			// Reported by loadDiagram below.
		}
	}
	const offered = new Map(
		[...rels.values()]
			.filter((rel) => rel.mode !== 'External' && (own.has(rel.id) || rel.id === declared))
			.map((rel) => [rel.id, rel.target] as const),
	);
	const loaded = await loadDiagram(hostPart, relationshipIds, {
		hostRelationships: () => offered,
		resolvePath: resolvePartPath,
		readText: async (part) => source.text(part),
		readRelationshipEntries: async (relsPart) => {
			const xml = source.text(relsPart);
			if (!xml) return undefined;
			try {
				return [...parseRelationships(xml).values()].map(({ id, type, target, mode }) => ({
					id,
					type,
					target,
					...(mode ? { mode } : {}),
				}));
			} catch {
				return undefined;
			}
		},
	});
	object.issues.push(...loaded.issues);
	if (loaded.layoutSource) object.layoutSource = loaded.layoutSource;
	const paths = loaded.paths;
	object.parts = {
		...(paths.data ? { data: paths.data } : {}),
		...(paths.layout ? { layout: paths.layout } : {}),
		...(paths.quickStyle ? { quickStyle: paths.quickStyle } : {}),
		...(paths.colors ? { colors: paths.colors } : {}),
		...(paths.drawing ? { drawing: paths.drawing } : {}),
	};
	if (loaded.layout?.uniqueId) object.layoutId = loaded.layout.uniqueId;
	if (loaded.layout?.family) object.layoutFamily = loaded.layout.family;
	if (loaded.colors?.uniqueId) object.colorsId = loaded.colors.uniqueId;
	if (loaded.quickStyle?.uniqueId) object.quickStyleId = loaded.quickStyle.uniqueId;
	if (loaded.data) object.nodes = diagramNodesInTreeOrder(loaded.data);
	if (loaded.drawing && loaded.drawing.shapes.length > 0) {
		object.diagram = loaded.drawing;
		object.notice = loaded.generatedCache ? GENERATED_DIAGRAM_CACHE_NOTICE : NOTICES.cached;
		if (loaded.generatedCache) object.cacheGenerated = true;
	}
}

/** Reads the diagram parts of every pending SmartArt object; warns once per one with no drawing. */
export async function resolveSmartArtParts(
	sheets: readonly Worksheet[],
	source: SourceIndex,
	warn: (message: string) => void,
): Promise<void> {
	for (const sheet of sheets)
		for (const drawing of sheet.drawings) {
			if (drawing.kind !== 'smartArt') continue;
			const info = takePendingSmartArt(drawing);
			if (!info) continue;
			await resolveOne(drawing, info, source);
			if (!drawing.diagram)
				warn(
					`A SmartArt graphic on sheet "${sheet.name}" has no cached drawing; it is drawn with an approximate layout. It is kept on save.`,
				);
		}
}
