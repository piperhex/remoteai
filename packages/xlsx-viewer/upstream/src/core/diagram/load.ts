// Loads every part of one diagram through a host-supplied part reader, reporting what is missing
// or unreadable instead of throwing, so a host can show an honest fallback.
import { parseReadOnlyXml, type XmlDocument } from '../xml/index';
import {
	parseDiagramColors,
	parseDiagramLayoutSummary,
	parseDiagramQuickStyle,
} from './definitions';
import { parseDiagramDataModel } from './data-model';
import { parseDiagramDrawing } from './drawing';
import {
	resolveDiagramDrawingPart,
	diagramRelationshipsPart,
	type DiagramPartHost,
} from './relationships';
import type { DiagramLayoutSource } from './layout-preview';
import { captureDiagramPictures } from './picture-layout';
import { generatedDrawingDigest } from './cache-metadata';
import type {
	DiagramColorsDefinition,
	DiagramDataModel,
	DiagramDrawing,
	DiagramIssue,
	DiagramLayoutSummary,
	DiagramQuickStyleDefinition,
	DiagramRelationshipIds,
} from './types';
import { diagramQuickStyle3d } from './scene-3d';

/** A part host that can also read part text. */
export interface DiagramPackageHost extends DiagramPartHost {
	/** The text of a part, or `undefined` when the package has no such part. */
	readText(partPath: string): Promise<string | undefined>;
	/** Optional already-inflated part texts keyed by package path to avoid re-inflation. */
	preloadedTexts?: ReadonlyMap<string, string>;
}

/** Optional overrides for {@link loadDiagram}. */
export interface LoadDiagramOptions {
	/** Optional already-inflated part texts keyed by package path to avoid re-inflation. */
	preloadedTexts?: ReadonlyMap<string, string>;
}

/** Package paths of the diagram parts that could be resolved. */
export interface DiagramPartPaths {
	data?: string;
	layout?: string;
	quickStyle?: string;
	colors?: string;
	drawing?: string;
}

/** Every part of a diagram, parsed, with the problems met on the way. */
export interface LoadedDiagram {
	/** Verified against the exact drawing bytes; a native application's rewrite clears this status. */
	generatedCache?: true;
	/** Original definitions and source metadata for an uncached preview. */
	layoutSource?: DiagramLayoutSource;
	relationshipIds: DiagramRelationshipIds;
	paths: DiagramPartPaths;
	/** Relationship id (in the host part) of the cached drawing, when one was found. */
	drawingRelId?: string;
	drawingOwnerPart?: string;
	data?: DiagramDataModel;
	layout?: DiagramLayoutSummary;
	colors?: DiagramColorsDefinition;
	quickStyle?: DiagramQuickStyleDefinition;
	/** The cached layout. Absent when the producer wrote none: only the data model then describes the diagram. */
	drawing?: DiagramDrawing;
	issues: DiagramIssue[];
}

const slot = [
	['data', 'dataRelId'],
	['layout', 'layoutRelId'],
	['quickStyle', 'styleRelId'],
	['colors', 'colorsRelId'],
] as const;

type InitialPartResult<T> = {
	value?: T;
	doc?: XmlDocument;
	xml?: string;
	issue?: DiagramIssue;
};

/**
 * Resolves and parses the five parts of a diagram referenced by `relationshipIds` from
 * `hostPart` (a slide, `word/document.xml`, a header...). Missing relationships, missing parts and
 * parse failures become `issues`; the other parts still load.
 */
export async function loadDiagram(
	hostPart: string,
	relationshipIds: DiagramRelationshipIds,
	host: DiagramPackageHost,
	options?: LoadDiagramOptions,
): Promise<LoadedDiagram> {
	const issues: DiagramIssue[] = [];
	const paths: DiagramPartPaths = {};
	const hostRels = host.hostRelationships(hostPart);
	for (const [name, key] of slot) {
		const relId = relationshipIds[key];
		if (!relId) {
			issues.push({
				code: 'DIAGRAM_RELATIONSHIP_MISSING',
				message: `The diagram has no ${name} relationship id.`,
			});
			continue;
		}
		const target = hostRels?.get(relId);
		if (target === undefined)
			issues.push({
				code: 'DIAGRAM_RELATIONSHIP_UNRESOLVED',
				message: `Relationship ${relId} (${name}) is not in ${hostPart}.`,
			});
		else paths[name] = host.resolvePath(hostPart, target);
	}

	const getText = async (part: string): Promise<string | undefined> => {
		const preloaded = options?.preloadedTexts?.get(part) ?? host.preloadedTexts?.get(part);
		if (preloaded !== undefined) return preloaded;
		return host.readText(part);
	};

	const readInitial = async <T>(
		name: 'data' | 'layout' | 'colors' | 'quickStyle',
		parse: (doc: XmlDocument, part: string) => T,
	): Promise<InitialPartResult<T>> => {
		const part = paths[name];
		if (!part) return {};
		try {
			const xml = await getText(part);
			if (xml === undefined) {
				return {
					issue: {
						code: 'DIAGRAM_PART_MISSING',
						message: `Part ${part} is not in the package.`,
						part,
					},
				};
			}
			const doc = parseReadOnlyXml(xml, { label: 'DiagramML' });
			return { value: parse(doc, part), doc, xml };
		} catch (error) {
			return {
				issue: {
					code: 'DIAGRAM_PART_UNREADABLE',
					message: `Part ${part} could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
					part,
				},
			};
		}
	};

	// Read and parse the four independent diagram parts in parallel, then commit in deterministic order.
	const [dataRes, layoutRes, colorsRes, quickStyleRes] = await Promise.all([
		readInitial('data', (doc, part) => parseDiagramDataModel(doc, part)),
		readInitial('layout', (doc) => parseDiagramLayoutSummary(doc)),
		readInitial('colors', (doc) => parseDiagramColors(doc)),
		readInitial('quickStyle', (doc) => parseDiagramQuickStyle(doc)),
	]);

	const layoutSource: DiagramLayoutSource = {};
	if (dataRes.xml !== undefined) layoutSource.dataXml = dataRes.xml;
	if (layoutRes.xml !== undefined) layoutSource.layoutXml = layoutRes.xml;
	if (colorsRes.xml !== undefined) layoutSource.colorsXml = colorsRes.xml;
	if (quickStyleRes.xml !== undefined) layoutSource.quickStyleXml = quickStyleRes.xml;

	if (dataRes.issue) issues.push(dataRes.issue);
	const data = dataRes.value;
	if (data) issues.push(...data.issues);
	if (layoutRes.issue) issues.push(layoutRes.issue);
	const layout = layoutRes.value;
	if (colorsRes.issue) issues.push(colorsRes.issue);
	const colors = colorsRes.value;
	if (quickStyleRes.issue) issues.push(quickStyleRes.issue);
	const quickStyle = quickStyleRes.value;

	let drawingResolution: { relId: string; path: string; ownerPart?: string } | undefined;
	try {
		drawingResolution = await resolveDiagramDrawingPart(
			hostPart,
			relationshipIds.dataRelId ?? '',
			data?.drawingRelId ?? '',
			host,
		);
	} catch (error) {
		issues.push({
			code: 'DIAGRAM_DRAWING_UNRESOLVED',
			message: `The cached drawing could not be located: ${error instanceof Error ? error.message : String(error)}`,
		});
	}
	let drawing: DiagramDrawing | undefined;
	let generatedCache = false;
	if (drawingResolution) {
		paths.drawing = drawingResolution.path;
		try {
			const xml = await getText(drawingResolution.path);
			if (xml === undefined) {
				issues.push({
					code: 'DIAGRAM_PART_MISSING',
					message: `Part ${drawingResolution.path} is not in the package.`,
					part: drawingResolution.path,
				});
			} else {
				generatedCache = Boolean(
					data?.generatedCacheDigest && data.generatedCacheDigest === generatedDrawingDigest(xml),
				);
				drawing = parseDiagramDrawing(xml, drawingResolution.path);
			}
		} catch (error) {
			issues.push({
				code: 'DIAGRAM_PART_UNREADABLE',
				message: `Part ${drawingResolution.path} could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
				part: drawingResolution.path,
			});
		}
		if (drawing) {
			try {
				const entries = await host.readRelationshipEntries(
					diagramRelationshipsPart(drawingResolution.path),
				);
				const pictures = (entries ?? []).filter(
					(entry) =>
						entry.type.endsWith('/image') &&
						entry.mode !== 'External' &&
						!/^[a-z][a-z0-9+.-]*:/i.test(entry.target),
				);
				if (pictures.length)
					drawing.pictureParts = Object.fromEntries(
						pictures.map((entry) => [
							entry.id,
							host.resolvePath(drawingResolution.path, entry.target),
						]),
					);
			} catch {
				issues.push({
					code: 'DIAGRAM_PICTURE_RELATIONSHIPS_UNREADABLE',
					message: 'Picture relationships in the cached drawing could not be read.',
				});
			}
			issues.push(...drawing.issues);
			// Reuse the already-parsed quickStyle document instead of re-parsing quickStyleXml.
			const scene = quickStyleRes.doc
				? diagramQuickStyle3d(quickStyleRes.doc).scene
				: layoutSource.quickStyleXml
					? diagramQuickStyle3d(layoutSource.quickStyleXml).scene
					: undefined;
			if (scene) drawing.scene3d = scene;
		}
	} else if (data)
		issues.push({
			code: 'DIAGRAM_DRAWING_ABSENT',
			message:
				'The package has no cached drawing for this diagram; its layout can only be recomputed from the layout definition.',
		});

	if (data && (dataRes.doc || layoutSource.dataXml)) {
		let pictureParts: Record<string, string> = {};
		if (paths.data) {
			const owner = paths.data;
			try {
				const entries = await host.readRelationshipEntries(diagramRelationshipsPart(owner));
				pictureParts = Object.fromEntries(
					(entries ?? [])
						.filter(
							(entry) =>
								entry.type.endsWith('/image') &&
								entry.mode !== 'External' &&
								!/^[a-z][a-z0-9+.-]*:/i.test(entry.target),
						)
						.map((entry) => [entry.id, host.resolvePath(owner, entry.target)]),
				);
			} catch {
				issues.push({
					code: 'DIAGRAM_PICTURE_RELATIONSHIPS_UNREADABLE',
					message: 'Picture relationships in the diagram data could not be read.',
				});
			}
		}
		// Reuse the already-parsed data document instead of re-parsing dataXml.
		Object.assign(
			layoutSource,
			captureDiagramPictures(data, dataRes.doc ?? layoutSource.dataXml!, pictureParts, drawing),
		);
	}
	return {
		layoutSource,
		...(generatedCache ? { generatedCache: true as const } : {}),
		relationshipIds,
		paths,
		...(drawingResolution ? { drawingRelId: drawingResolution.relId } : {}),
		...(drawingResolution?.ownerPart ? { drawingOwnerPart: drawingResolution.ownerPart } : {}),
		...(data ? { data } : {}),
		...(layout ? { layout } : {}),
		...(colors ? { colors } : {}),
		...(quickStyle ? { quickStyle } : {}),
		...(drawing ? { drawing } : {}),
		issues,
	};
}
