import { NS, buildXml, elements, parseXml, type XmlElement } from '../../xml/index';
import type { DrawingObject } from '../model';
import type { ShapeNode } from '../model-shapes';
import { buttonAssignment } from '../read/form-button';

const frames = new Set(['sp', 'cxnSp', 'pic', 'graphicFrame', 'grpSp']);
const anchors = new Set(['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor']);

const unavailable = 'The macro assigned to this drawing is unavailable.';

/** Serialize only a local procedure identifier. A formula or external path
 * can survive in imported XML but is never generated or executed here. */
export function drawingMacroValue(name: string): string {
	if (!name || buttonAssignment(name) !== name) throw new Error(unavailable);
	return `[0]!${name}`;
}

export function hasOtherAction(frame: XmlElement) {
	return (
		!!frame.getElementsByTagNameNS(NS.a, 'hlinkClick').length ||
		Array.from(frame.getElementsByTagName('*')).some((child) => child.localName === 'compatExt')
	);
}

export function directFrame(xml: string, tag: string) {
	const root = parseXml(xml, { label: 'Excel macro assignment' }).documentElement;
	const members = drawingMacroFrames(root);
	const frame = members[0];
	if (!frame || members.length !== 1 || frame.localName !== tag || hasOtherAction(frame))
		return undefined;
	return { root, frame };
}

const assignments = new WeakMap<
	DrawingObject,
	{ xml: string; tag: string; name: string | undefined }
>();

/** The local name, an empty string for an unassigned target, or undefined
 * for an unsupported or ambiguous target. No lookup based on captions. */
export function drawingMacro(drawing: DrawingObject): string | undefined {
	if (drawing.kind === 'formControl')
		return drawing.controlType === 'button' && !drawing.activeX && drawing.assignedMacro !== null
			? (drawing.assignedMacro ?? '')
			: undefined;
	if (drawing.kind !== 'image' && drawing.kind !== 'chart' && drawing.kind !== 'unsupported')
		return undefined;
	const shape = drawing.kind === 'unsupported' ? drawing.shape : undefined;
	if (
		drawing.kind === 'unsupported' &&
		(!shape || shape.equationParagraphs || (shape.kind !== 'shape' && shape.kind !== 'connector'))
	)
		return undefined;
	const xml = drawing.sourceXml ?? shape?.sourceShapeXml;
	if (!xml) {
		const name = drawing.kind === 'unsupported' ? shape?.localMacro : drawing.localMacro;
		return name === undefined ? '' : (buttonAssignment(name) ?? undefined);
	}
	const tag =
		drawing.kind === 'chart'
			? 'graphicFrame'
			: drawing.kind === 'image'
				? 'pic'
				: shape?.kind === 'connector'
					? 'cxnSp'
					: 'sp';
	const cached = assignments.get(drawing);
	if (cached?.xml === xml && cached.tag === tag) return cached.name;
	const target = directFrame(xml, tag);
	const raw = target?.frame.getAttribute('macro');
	const name = !target ? undefined : raw ? (buttonAssignment(raw) ?? undefined) : '';
	assignments.set(drawing, { xml, tag, name });
	return name;
}

/** Change one non-control frame only. The caller owns history and protection. */
export function drawingWithMacro(drawing: DrawingObject, name: string | null): DrawingObject {
	if (
		drawingMacro(drawing) === undefined ||
		(drawing.kind !== 'image' && drawing.kind !== 'chart' && drawing.kind !== 'unsupported')
	)
		throw new Error(unavailable);
	const value = name === null ? undefined : drawingMacroValue(name);
	const patch = (xml: string) => {
		const entry = assignments.get(drawing);
		const target = entry && directFrame(xml, entry.tag);
		if (!target) throw new Error(unavailable);
		if (value) target.frame.setAttribute('macro', value);
		else target.frame.removeAttribute('macro');
		return buildXml(target.root);
	};
	if (drawing.sourceXml) return { ...drawing, sourceXml: patch(drawing.sourceXml) };
	if (drawing.kind === 'unsupported') {
		if (!drawing.shape) throw new Error(unavailable);
		const shape = { ...drawing.shape };
		if (shape.sourceShapeXml) shape.sourceShapeXml = patch(shape.sourceShapeXml);
		else if (name) shape.localMacro = name;
		else delete shape.localMacro;
		return { ...drawing, shape };
	}
	const next = { ...drawing };
	if (name) next.localMacro = name;
	else delete next.localMacro;
	return next;
}

/** Walk only actual DrawingML members. Extension payloads, alternate branches
 * and embedded documents can belong to another application or project. */
export function drawingMacroFrames(root: XmlElement): XmlElement[] {
	const result: XmlElement[] = [];
	const pending = [root];
	for (const node of pending) {
		if (node.namespaceURI !== NS.xdr) continue;
		if (frames.has(node.localName)) result.push(node);
		if (node.localName === 'grpSp' || (node === root && anchors.has(node.localName)))
			for (const child of elements(node)) pending.push(child);
	}
	return result;
}

/** The outer group XML is used on an ordinary save. Its members' XML is
 * used independently after Group, Ungroup or Regroup, including after undo. */
export function drawingMacroRename(qualified: ReadonlyMap<string, string | null>) {
	const cache = new Map<string, string>();
	const pending: (() => void)[] = [];
	function local(item: { localMacro?: string }) {
		const next = item.localMacro && qualified.get(item.localMacro.toLowerCase());
		if (!next) return;
		drawingMacroValue(next);
		pending.push(() => {
			item.localMacro = next;
		});
	}
	function rewrite(xml: string): string {
		if (!xml.includes('macro')) return xml;
		const prior = cache.get(xml);
		if (prior !== undefined) return prior;
		const root = parseXml(xml, { label: 'Excel macro assignment' }).documentElement;
		let changed = false;
		for (const frame of drawingMacroFrames(root)) {
			const raw = frame.getAttribute('macro');
			if (!raw) continue;
			const name = buttonAssignment(raw);
			const next = name && qualified.get(name.toLowerCase());
			if (!next) continue;
			if (buttonAssignment(next) !== next) throw new Error(unavailable);
			frame.setAttribute('macro', raw.trim().startsWith('[0]!') ? `[0]!${next}` : next);
			changed = true;
		}
		const result = changed ? buildXml(root) : xml;
		cache.set(xml, result);
		return result;
	}
	function visitShape(node: ShapeNode): void {
		local(node);
		if (node.sourceShapeXml) {
			const next = rewrite(node.sourceShapeXml);
			if (next !== node.sourceShapeXml)
				pending.push(() => {
					node.sourceShapeXml = next;
				});
		}
		if (node.member) visit(node.member);
		for (const child of node.children ?? []) visitShape(child);
	}
	function visit(drawing: DrawingObject): void {
		if (drawing.kind !== 'image' && drawing.kind !== 'chart' && drawing.kind !== 'unsupported')
			return;
		if (drawing.kind !== 'unsupported') local(drawing);
		if (drawing.sourceXml) {
			const next = rewrite(drawing.sourceXml);
			if (next !== drawing.sourceXml)
				pending.push(() => {
					drawing.sourceXml = next;
				});
		}
		if (drawing.kind === 'unsupported' && drawing.shape) visitShape(drawing.shape);
	}
	return {
		visit,
		commit: () => {
			for (const apply of pending) apply();
		},
	};
}
