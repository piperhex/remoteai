// Reads the cached drawing part of a diagram (`dsp:drawing`): the shape tree the producing
// application last laid out, as a renderer-neutral model in EMU. Generalises
// `parseSmartArtDrawingShapes`/`parseDrawingShape` of the pptx runtime without its theme and
// presentation dependencies (colours stay unresolved; see `resolveDrawingColor`).
import { parseReadOnlyXml, type XmlDocument } from '../xml/index';
import { readDrawingShapeTree } from '../drawingml/shape-tree';
import { NS, first } from './dom';
import { readDiagramShape3d } from './scene-3d';
import type { DiagramDrawing, DiagramIssue } from './types';

export { readDrawingShapeTree } from '../drawingml/shape-tree';

/** Parses a drawing part. Malformed XML throws; unsupported content is reported in `issues`. */
export function parseDiagramDrawing(source: string | XmlDocument, part?: string): DiagramDrawing {
	const root = (
		typeof source === 'string' ? parseReadOnlyXml(source, { label: 'DiagramML' }) : source
	).documentElement;
	const issues: DiagramIssue[] = [];
	const tree = root.localName === 'spTree' ? root : first(root, 'spTree', NS.dsp);
	const shapes = tree
		? readDrawingShapeTree(tree, NS.dsp, issues, { shape3d: readDiagramShape3d })
		: [];
	if (!tree)
		issues.push({ code: 'DIAGRAM_DRAWING_EMPTY', message: 'The drawing part has no dsp:spTree.' });
	const withPart = part ? issues.map((issue) => ({ ...issue, part })) : issues;
	return { shapes, issues: withPart };
}

/** Whether the shapes of a drawing include any with 3D scene or shape definitions. */
export const drawingHas3d = (drawing: DiagramDrawing): boolean =>
	drawing.shapes.some((shape) => shape.has3d);
