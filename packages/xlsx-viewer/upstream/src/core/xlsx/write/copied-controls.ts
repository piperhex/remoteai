import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import { buildXml, NS, parseXml } from '../../xml/index';
import type { DrawingObject, Worksheet } from '../model';
import { isFormControl } from '../read/form-control';
import { relativeTarget } from './drawing';
import { movedControlsVml, removedControlIds } from './form-control-anchor';
import type { RelationshipSet } from './package-writer';
import type { SaveContext } from './sheet-parts';
import { stripNoteShapes, vmlAllocatorFor, vmlShapeIds } from './vml-ids';
import { sourceVmlPart } from './source-rel-ids';

const keys = ['controls', 'oleObjects'] as const;

/** Office can repeat a declaration in the compatibility fallback. A new
 * worksheet needs one new relationship per original id across both branches. */
function copyLinks(
	ctx: SaveContext,
	from: string,
	owner: string,
	rels: RelationshipSet,
	parts: Map<string, string>,
) {
	const { writer, source } = ctx;
	const ids = new Map<string, string>();
	return (id: string): string => {
		const known = ids.get(id);
		if (known) return known;
		const rel = source?.rels(from).get(id);
		if (!rel || !source) throw new Error(`Cannot copy missing object relationship ${id}.`);
		const path = source.target(from, rel);
		let next: string;
		if (rel.mode === 'External') {
			next = rels.add(rel.type, rel.target, true);
		} else {
			if (!path || !source.has(path)) throw new Error(`Cannot copy missing object ${rel.target}.`);
			let target = parts.get(path);
			if (!target) {
				const ext = /\.[a-z0-9]+$/i.exec(path)?.[0] ?? '.bin';
				if (rel.type === REL.image) target = path;
				else if (rel.type === REL.oleObject || rel.type === REL.package)
					target = writer.uniqueName((n) => `xl/embeddings/oleObject${n}${ext}`, ctx.reserved);
				else if (rel.type.endsWith('/control'))
					target = writer.uniqueName((n) => `xl/activeX/activeX${n}.xml`, ctx.reserved);
				else if (rel.type.endsWith('/ctrlProp'))
					target = writer.uniqueName((n) => `xl/ctrlProps/ctrlProp${n}.xml`, ctx.reserved);
				else throw new Error(`Cannot copy the object relationship ${rel.type}.`);
				writer.carry(path, target);
				parts.set(path, target);
			}
			next = rels.ensure(rel.type, relativeTarget(owner, target));
		}
		ids.set(id, next);
		return next;
	};
}

/** Control and OLE shape identities occur in the sheet, VML and DrawingML.
 * Remap them for this save only, including objects the editor cannot display. */
export function copiedControls(
	ctx: SaveContext,
	sheet: Worksheet,
	owner: string,
	rels: RelationshipSet,
	index: number,
) {
	const from =
		sheet.preserved.get('source:copiedSheet')?.[0] ??
		sheet.preserved.get('source:copiedControls')?.[0];
	const { source } = ctx;
	if (!from || !source || sheet.partName) return;
	const controls = sheet.drawings.filter(isFormControl);
	const sourceVml = sourceVmlPart(source, from);
	const vml = sourceVml && source.text(sourceVml);
	if (
		!vml &&
		controls.every((item) => item.vmlOnly) &&
		!keys.some((key) => sheet.preserved.has(key))
	)
		return;
	const removed = removedControlIds(sheet);
	const kept = vml ? stripNoteShapes(vml) : undefined;
	const shapes = new Set(controls.map((item) => item.shapeId));
	if (shapes.size !== controls.length) throw new Error(`Duplicate control ids on "${sheet.name}".`);
	if (kept?.kept) for (const id of vmlShapeIds(kept.xml)) if (!removed.has(id)) shapes.add(id);
	const parts = new Map<string, string>();
	const link = copyLinks(ctx, from, owner, rels, parts);
	const preserved = new Map(sheet.preserved);
	const documents = keys.map((key) => ({
		key,
		docs: (preserved.get(key) ?? []).map((xml) => parseXml(xml)),
	}));
	for (const { docs } of documents) {
		for (const doc of docs) {
			for (const node of Array.from(doc.getElementsByTagName('*'))) {
				if (
					node.namespaceURI !== NS.x ||
					(node.localName !== 'control' && node.localName !== 'oleObject')
				)
					continue;
				const id = Number(node.getAttribute('shapeId'));
				if (node.localName === 'control' && removed.has(id)) node.parentNode?.removeChild(node);
				else if (Number.isSafeInteger(id) && id > 0) shapes.add(id);
			}
		}
	}
	const { blocks, ids } = vmlAllocatorFor(ctx, source).allocate(shapes.size, index + 1);
	const rename = new Map([...shapes].map((id, i) => [id, ids[i]!] as const));
	for (const { key, docs } of documents) {
		const fragments: string[] = [];
		for (const doc of docs) {
			if (key === 'controls' && !doc.getElementsByTagNameNS(NS.x, 'control').length) continue;
			for (const node of Array.from(doc.getElementsByTagName('*'))) {
				const id = rename.get(Number(node.getAttribute('shapeId')));
				if (id) node.setAttribute('shapeId', String(id));
				for (const attr of Array.from(node.attributes)) {
					if (attr.namespaceURI === NS.r) node.setAttributeNS(NS.r, attr.name, link(attr.value));
				}
			}
			fragments.push(buildXml(doc.documentElement));
		}
		if (fragments.length) preserved.set(key, fragments);
		else preserved.delete(key);
	}
	preserved.delete('source:controlIds');
	const drawings = sheet.drawings.map((object) => remapFrame(object, rename));
	const drawingSheet = { ...sheet, drawings, preserved };
	let base: string | undefined;
	if (kept?.kept) {
		const xml = movedControlsVml(kept.xml, [], removed);
		const doc = parseXml(xml);
		doc.getElementsByTagNameNS(NS.o, 'idmap')[0]?.setAttribute('data', blocks.join(','));
		for (const node of Array.from(doc.getElementsByTagNameNS(NS.v, '*'))) {
			const spid = node.getAttributeNS(NS.o, 'spid') || node.getAttribute('id');
			const next = rename.get(Number(/^_x0000_s(\d+)$/.exec(spid ?? '')?.[1]));
			if (!next) continue;
			const id = `_x0000_s${next}`;
			if (node.hasAttributeNS(NS.o, 'spid')) node.setAttributeNS(NS.o, 'o:spid', id);
			if (node.getAttribute('id') === spid) node.setAttribute('id', id);
		}
		if (stripNoteShapes(xml).kept)
			base = movedControlsVml(buildXml(doc.documentElement), drawings.filter(isFormControl));
	}
	return { drawingSheet, parts, base };
}

function remapFrame(object: DrawingObject, rename: ReadonlyMap<number, number>): DrawingObject {
	if (object.kind !== 'formControl' && object.kind !== 'unsupported' && object.kind !== 'image')
		return object;
	const next =
		object.kind === 'formControl' ? { ...object, shapeId: rename.get(object.shapeId)! } : object;
	if (!next.sourceXml || !rename.size) return next;
	const doc = parseXml(next.sourceXml);
	let changed = false;
	for (const node of Array.from(doc.getElementsByTagName('*'))) {
		if (node.localName === 'cNvPr' && node.namespaceURI === NS.xdr) {
			const id = rename.get(Number(node.getAttribute('id')));
			if (!id) continue;
			node.setAttribute('id', String(id));
		} else if (node.localName === 'compatExt') {
			const id = rename.get(Number(/^_x0000_s(\d+)$/.exec(node.getAttribute('spid') ?? '')?.[1]));
			if (!id) continue;
			node.setAttribute('spid', `_x0000_s${id}`);
		} else continue;
		changed = true;
	}
	return changed ? { ...next, sourceXml: buildXml(doc.documentElement) } : next;
}
