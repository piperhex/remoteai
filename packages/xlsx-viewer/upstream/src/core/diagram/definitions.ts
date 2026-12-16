// DOM parsers for the three definition parts of a diagram: colours (`dgm:colorsDef`), quick style
// (`dgm:styleDef`) and layout (`dgm:layoutDef`, header and root algorithm only).
import { buildXml, parseReadOnlyXml, type XmlDocument } from '../xml/index';
import { parseDrawingColorList } from '../drawingml/drawing-color';
import {
	NS,
	children,
	descendants,
	elements,
	first,
	stringAttribute,
	type XmlElement,
} from './dom';
import { resolveDiagramLayoutCategory } from './layout-category';
import { parseStyleReferences } from '../drawingml/style-references';

export { parseStyleReferences } from '../drawingml/style-references';
import type {
	DiagramColorList,
	DiagramColorStyleLabel,
	DiagramColorsDefinition,
	DiagramDefinitionHeader,
	DiagramLayoutSummary,
	DiagramQuickStyleDefinition,
	DiagramStyleLabel,
} from './types';

const rootOf = (source: string | XmlDocument): XmlElement =>
	(typeof source === 'string' ? parseReadOnlyXml(source, { label: 'DiagramML' }) : source)
		.documentElement;

/** `uniqueId`, `dgm:title`, `dgm:desc` and `dgm:catLst` shared by the definition parts. */
export function parseDefinitionHeader(root: XmlElement): DiagramDefinitionHeader {
	const header: DiagramDefinitionHeader = {
		uniqueId: stringAttribute(root, 'uniqueId') ?? '',
		categories: children(first(root, 'catLst', NS.dgm) ?? root, 'cat', NS.dgm).flatMap((cat) => {
			const type = stringAttribute(cat, 'type');
			const priority = Number.parseInt(cat.getAttribute('pri') ?? '', 10);
			return type ? [{ type, ...(Number.isFinite(priority) ? { priority } : {}) }] : [];
		}),
	};
	// An empty `val=""` title or description is the norm and carries no information.
	const title = stringAttribute(first(root, 'title', NS.dgm), 'val');
	const description = stringAttribute(first(root, 'desc', NS.dgm), 'val');
	if (title) header.title = title;
	if (description) header.description = description;
	return header;
}

function colorList(container: XmlElement | undefined): DiagramColorList {
	const method = stringAttribute(container, 'meth');
	return { ...(method ? { method } : {}), colors: parseDrawingColorList(container) };
}

/** Parses a colours definition part. */
export function parseDiagramColors(source: string | XmlDocument): DiagramColorsDefinition {
	const root = rootOf(source);
	const labels: DiagramColorStyleLabel[] = children(root, 'styleLbl', NS.dgm).map((label) => ({
		name: stringAttribute(label, 'name') ?? '',
		fill: colorList(first(label, 'fillClrLst', NS.dgm)),
		line: colorList(first(label, 'linClrLst', NS.dgm)),
		effect: colorList(first(label, 'effectClrLst', NS.dgm)),
		textLine: colorList(first(label, 'txLinClrLst', NS.dgm)),
		textFill: colorList(first(label, 'txFillClrLst', NS.dgm)),
		textEffect: colorList(first(label, 'txEffectClrLst', NS.dgm)),
	}));
	return { ...parseDefinitionHeader(root), labels };
}

const hasContent = (element: XmlElement | undefined): boolean =>
	Boolean(element && (element.attributes.length > 0 || elements(element).length > 0));

function spatialScene(scene: XmlElement | undefined): boolean {
	const camera = first(scene, 'camera', NS.a);
	if (camera && camera.getAttribute('prst') !== 'orthographicFront') return true;
	const rotation = first(camera, 'rot', NS.a);
	return Boolean(
		first(scene, 'backdrop', NS.a) ||
		(rotation &&
			['lat', 'lon', 'rev'].some((key) => Number(rotation.getAttribute(key) ?? 0) !== 0)),
	);
}

const A_XMLNS = ` xmlns:a="${NS.a}"`;
const escapeAttribute = (value: string) =>
	value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');

/** A `dgm:scene3d` / `dgm:sp3d` re-expressed as the DrawingML element a shape carries. */
function drawingml3dXml(element: XmlElement, name: 'scene3d' | 'sp3d'): string {
	const attributes = Array.from(element.attributes)
		.filter((attribute) => !attribute.name.startsWith('xmlns'))
		.map((attribute) => ` ${attribute.name}="${escapeAttribute(attribute.value)}"`)
		.join('');
	const inner = elements(element)
		.map((child) => buildXml(child).split(A_XMLNS).join(''))
		.join('');
	return `<a:${name}${attributes}>${inner}</a:${name}>`;
}

/** The front view with the three-point rig, which Office leaves out of a cached shape. */
function defaultScene(scene: XmlElement): boolean {
	const camera = first(scene, 'camera', NS.a);
	const rig = first(scene, 'lightRig', NS.a);
	return (
		elements(scene).length === 2 &&
		camera?.getAttribute('prst') === 'orthographicFront' &&
		elements(camera).length === 0 &&
		rig?.getAttribute('rig') === 'threePt' &&
		(rig.getAttribute('dir') ?? 't') === 't' &&
		elements(rig).length === 0
	);
}

function label3d(
	label: XmlElement,
): Pick<DiagramStyleLabel, 'scene3dXml' | 'shape3dXml' | 'text3dXml'> {
	const scene = first(label, 'scene3d', NS.dgm);
	const shape = first(label, 'sp3d', NS.dgm);
	const textProperties = first(label, 'txPr', NS.dgm);
	const text = (textProperties ? elements(textProperties) : [])
		.filter((child) => child.namespaceURI === NS.a && ['scene3d', 'sp3d'].includes(child.localName))
		.map((child) => buildXml(child).split(A_XMLNS).join(''))
		.join('');
	return {
		...(scene && !defaultScene(scene) ? { scene3dXml: drawingml3dXml(scene, 'scene3d') } : {}),
		...(shape && hasContent(shape) ? { shape3dXml: drawingml3dXml(shape, 'sp3d') } : {}),
		...(text ? { text3dXml: text } : {}),
	};
}

/** Parses a quick style definition part. */
export function parseDiagramQuickStyle(source: string | XmlDocument): DiagramQuickStyleDefinition {
	const root = rootOf(source);
	const labels: DiagramStyleLabel[] = children(root, 'styleLbl', NS.dgm).map((label) => ({
		name: stringAttribute(label, 'name') ?? '',
		...parseStyleReferences(first(label, 'style', NS.dgm)),
		hasScene3d: Boolean(first(label, 'scene3d', NS.dgm)),
		hasShape3d: hasContent(first(label, 'sp3d', NS.dgm)),
		...label3d(label),
		requires3d:
			hasContent(first(label, 'sp3d', NS.dgm)) ||
			spatialScene(first(label, 'scene3d', NS.dgm)) ||
			spatialScene(first(root, 'scene3d', NS.dgm)) ||
			hasContent(first(first(label, 'txPr', NS.dgm), 'sp3d', NS.a)),
	}));
	return {
		...parseDefinitionHeader(root),
		labels,
		has3d: labels.some((label) => label.hasShape3d),
	};
}

/** Parses the header, family and root algorithm of a layout definition part. */
export function parseDiagramLayoutSummary(source: string | XmlDocument): DiagramLayoutSummary {
	const root = rootOf(source);
	const header = parseDefinitionHeader(root);
	const family = resolveDiagramLayoutCategory(
		header.uniqueId,
		header.categories.map((category) => category.type),
	);
	const rootNode = first(root, 'layoutNode', NS.dgm);
	const rootAlgorithm = stringAttribute(first(rootNode, 'alg', NS.dgm), 'type');
	return {
		...header,
		...(family ? { family } : {}),
		...(rootAlgorithm ? { rootAlgorithm } : {}),
		layoutNodeCount: descendants(root, 'layoutNode').length,
	};
}
