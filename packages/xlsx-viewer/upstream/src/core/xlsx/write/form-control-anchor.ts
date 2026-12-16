// A moved or resized form control keeps its position in three places, which Excel reads in turn:
// the drawing anchor of its shape (inside `mc:AlternateContent`, with the shape's `a:xfrm`), the
// `controlPr/anchor` of the sheet's `<control>` and the `x:Anchor` of its legacy VML shape. The
// save rewrites all three from the model's anchor; a control that was not moved stays as read.
import { NS, buildXml, children, first, parseXml, type XmlElement } from '../../xml/index';
import { anchorToPixelBox } from '../layout/anchors';
import { createGridMetrics } from '../layout/metrics';
import type { DrawingAnchor, FormControlObject, Worksheet } from '../model';
import { buttonAssignment, VML_CONTROL_NUMBERS } from '../read/form-button';

const EMU_PER_PIXEL = 9525;
type Marker = DrawingAnchor['from'];

const markerFields = (marker: Marker) =>
	[
		['col', marker.col],
		['colOff', Math.round(marker.colOffset)],
		['row', marker.row],
		['rowOff', Math.round(marker.rowOffset)],
	] as const;

/** Sets the cell markers of an anchor element (`xdr:from`, `xdr:to` children). */
function setMarker(parent: XmlElement | undefined, marker: Marker | undefined): void {
	if (!parent || !marker) return;
	for (const [name, value] of markerFields(marker)) {
		const node = first(parent, name, NS.xdr);
		if (node) node.textContent = String(value);
	}
}

/** The control's `mc:AlternateContent` with the anchor and shape frame moved to `anchor`. */
export function movedControlDrawingXml(
	sourceXml: string,
	anchor: DrawingAnchor,
	sheet: Worksheet,
): string {
	let doc: ReturnType<typeof parseXml>;
	try {
		doc = parseXml(sourceXml, { label: 'XLSX drawing' });
	} catch {
		return sourceXml;
	}
	const box = anchorToPixelBox(sheet, anchor, createGridMetrics(sheet, { zoom: 100 }));
	for (const name of ['twoCellAnchor', 'oneCellAnchor']) {
		for (const element of Array.from(doc.getElementsByTagNameNS(NS.xdr, name))) {
			setMarker(first(element, 'from', NS.xdr), anchor.from);
			setMarker(first(element, 'to', NS.xdr), anchor.to);
			const ext = first(element, 'ext', NS.xdr);
			if (ext) {
				ext.setAttribute('cx', String(Math.round(box.w * EMU_PER_PIXEL)));
				ext.setAttribute('cy', String(Math.round(box.h * EMU_PER_PIXEL)));
			}
		}
	}
	for (const xfrm of Array.from(doc.getElementsByTagNameNS(NS.a, 'xfrm'))) {
		const off = first(xfrm, 'off', NS.a);
		const ext = first(xfrm, 'ext', NS.a);
		off?.setAttribute('x', String(Math.round(box.x * EMU_PER_PIXEL)));
		off?.setAttribute('y', String(Math.round(box.y * EMU_PER_PIXEL)));
		ext?.setAttribute('cx', String(Math.round(box.w * EMU_PER_PIXEL)));
		ext?.setAttribute('cy', String(Math.round(box.h * EMU_PER_PIXEL)));
	}
	return buildXml(doc);
}

/** `<from>` or `<to>` with the marker's values, keeping the prefix the fragment uses. */
function markerXml(tag: string, inner: string, marker: Marker): string {
	const prefix = /<([\w.-]+:)?col\b/.exec(inner)?.[1] ?? 'xdr:';
	// Kept fragments declare their namespaces themselves: so does the rewritten marker.
	const declare = prefix ? ` xmlns:${prefix.slice(0, -1)}="${NS.xdr}"` : '';
	return `<${tag}${declare}>${markerFields(marker)
		.map(([name, value]) => `<${prefix}${name}>${value}</${prefix}${name}>`)
		.join('')}</${tag}>`;
}

const QNAME = /<([\w.-]+(?::[\w.-]+)?)/y;
const localName = (qname: string) => qname.slice(qname.indexOf(':') + 1);

/** Replaces each closed `<name>...</name>` whose local name `accept`s, in one linear scan. */
function replaceElements(
	xml: string,
	accept: (local: string) => boolean,
	replace: (whole: string, qname: string, startTag: string, inner: string) => string,
): string {
	const unclosed = new Set<string>();
	let out = '';
	let copied = 0;
	let at = xml.indexOf('<');
	while (at >= 0) {
		QNAME.lastIndex = at;
		const qname = QNAME.exec(xml)?.[1];
		if (!qname || !accept(localName(qname))) {
			at = xml.indexOf('<', at + 1);
			continue;
		}
		const startEnd = xml.indexOf('>', at);
		if (startEnd < 0) break;
		const closeTag = `</${qname}>`;
		const close =
			xml[startEnd - 1] === '/' || unclosed.has(qname) ? -1 : xml.indexOf(closeTag, startEnd);
		if (close < 0) {
			if (xml[startEnd - 1] !== '/') unclosed.add(qname);
			at = xml.indexOf('<', startEnd);
			continue;
		}
		const end = close + closeTag.length;
		const inner = xml.slice(startEnd + 1, close);
		out +=
			xml.slice(copied, at) +
			replace(xml.slice(at, end), qname, xml.slice(at, startEnd + 1), inner);
		copied = end;
		at = xml.indexOf('<', end);
	}
	return out + xml.slice(copied);
}

/** Only remove declarations for objects the editor actually loaded, then deleted. */
export function removedControlIds(sheet: Worksheet): Set<number> {
	const original = new Set((sheet.preserved.get('source:controlIds') ?? []).map(Number));
	for (const object of sheet.drawings)
		if (object.kind === 'formControl') original.delete(object.shapeId);
	return original;
}

/** The same relationship may appear in both compatibility branches or be
 * shared with another control. Only retire links with no remaining owner. */
export function removedControlLinks(sheet: Worksheet): Set<string> {
	const deleted = new Set<string>();
	const removed = removedControlIds(sheet);
	if (!removed.size) return deleted;
	const retained = new Set<string>();
	for (const xml of sheet.preserved.get('controls') ?? []) {
		const doc = parseXml(xml);
		for (const node of Array.from(doc.getElementsByTagNameNS(NS.x, 'control'))) {
			const id = node.getAttributeNS(NS.r, 'id');
			if (!id) continue;
			if (removed.has(Number(node.getAttribute('shapeId')))) deleted.add(id);
			else retained.add(id);
		}
	}
	for (const id of retained) deleted.delete(id);
	return deleted;
}

function retainedControls(xml: string, removed: ReadonlySet<number>): string[] {
	const doc = parseXml(xml);
	const list = Array.from(doc.getElementsByTagNameNS(NS.x, 'control'));
	const deleted = list.filter((node) => removed.has(Number(node.getAttribute('shapeId'))));
	if (!deleted.length) return [xml];
	if (deleted.length === list.length) return [];
	for (const node of deleted) node.parentNode?.removeChild(node);
	return [buildXml(doc.documentElement)];
}

function assignment(control: FormControlObject): string | undefined {
	const name = control.assignedMacro;
	if (
		control.activeX ||
		control.controlType !== 'button' ||
		(name !== undefined && (!name || buttonAssignment(name) !== name))
	)
		throw new Error('The macro assigned to this button is unavailable.');
	return name && `[0]!${name}`;
}

export function changeMacro(node: XmlElement, control: FormControlObject): void {
	const name = assignment(control);
	if (name) node.setAttribute('macro', name);
	else node.removeAttribute('macro');
}

export function assignedButtonXml(xml: string, button: FormControlObject): string {
	const doc = parseXml(xml);
	let found = false;
	for (const shape of Array.from(doc.getElementsByTagNameNS(NS.xdr, 'sp'))) {
		const id = first(first(shape, 'nvSpPr', NS.xdr), 'cNvPr', NS.xdr)?.getAttribute('id');
		if (Number(id) !== button.shapeId) continue;
		changeMacro(shape, button);
		found = true;
	}
	if (!found) throw new Error('The macro assigned to this button is unavailable.');
	return buildXml(doc.documentElement);
}

/** Keep worksheet control properties in sync with the drawing and VML shape. */
export function movedControlsFragments(
	fragments: readonly string[],
	controls: readonly FormControlObject[],
	removed?: ReadonlySet<number>,
): string[] {
	if (removed?.size) fragments = fragments.flatMap((xml) => retainedControls(xml, removed));
	const assigned = new Map(controls.filter((c) => c.assignmentEdited).map((c) => [c.shapeId, c]));
	if (assigned.size)
		fragments = fragments.map((xml) => {
			const doc = parseXml(xml);
			let changed = false;
			for (const node of Array.from(doc.getElementsByTagNameNS(NS.x, 'control'))) {
				const button = assigned.get(Number(node.getAttribute('shapeId')));
				const properties = first(node, 'controlPr', NS.x);
				if (!button || !properties) continue;
				changeMacro(properties, button);
				changed = true;
			}
			return changed ? buildXml(doc.documentElement) : xml;
		});
	const moved = controls.filter((control) => control.moved);
	if (!moved.length) return [...fragments];
	return fragments.map((fragment) =>
		replaceElements(
			fragment,
			(local) => local === 'control',
			(control, _qname, startTag) => {
				const id = /\bshapeId="(\d+)"/.exec(startTag)?.[1];
				const anchor = id && moved.find((item) => item.shapeId === Number(id))?.anchor;
				if (!anchor) return control;
				return replaceElements(
					control,
					(local) => local === 'from' || local === 'to',
					(whole, tag, _start, inner) => {
						const marker = localName(tag) === 'from' ? anchor.from : anchor.to;
						return marker ? markerXml(tag, inner, marker) : whole;
					},
				);
			},
		),
	);
}

/** Typed VML properties shared by generated and edited controls. */
export function controlValues(control: FormControlObject): Map<string, string> {
	const values = new Map<string, string>();
	if (control.linkedCell) values.set('FmlaLink', control.linkedCell);
	if (control.listRange) values.set('FmlaRange', control.listRange);
	if (control.checked)
		values.set(
			'Checked',
			control.checked === 'mixed' ? '2' : control.checked === 'checked' ? '1' : '0',
		);
	if (control.firstButton) values.set('FirstButton', '1');
	if (control.horizontal) values.set('Horiz', '1');
	for (const [key, name] of VML_CONTROL_NUMBERS) {
		const value = control[key];
		if (value !== undefined && Number.isFinite(value)) values.set(name, String(Math.trunc(value)));
	}
	return values;
}

/** The legacy VML drawing with each moved control's `x:Anchor` (cells and pixel offsets) updated. */
export function movedControlsVml(
	vml: string,
	controls: readonly FormControlObject[],
	removed: ReadonlySet<number> = new Set(),
): string {
	const moved = new Map(
		controls.filter((c) => c.moved || c.edited || c.assignmentEdited).map((c) => [c.shapeId, c]),
	);
	if (!moved.size && !removed.size) return vml;
	const doc = parseXml(vml, { label: 'XLSX legacy drawing' });
	let changed = false;
	for (const shape of Array.from(doc.getElementsByTagNameNS(NS.v, 'shape'))) {
		const spid = shape.getAttributeNS(NS.o, 'spid') || shape.getAttribute('id');
		const id = Number(/^_x0000_s(\d+)$/.exec(spid ?? '')?.[1]);
		if (removed.has(id)) {
			shape.parentNode?.removeChild(shape);
			changed = true;
			continue;
		}
		const control = moved.get(id);
		const data = first(shape, 'ClientData', NS.xv);
		if (!control || !data) continue;
		const values = new Map<string, string>();
		if (control.assignmentEdited) {
			const macro = assignment(control);
			for (const old of children(data, 'FmlaMacro', NS.xv)) data.removeChild(old);
			if (macro) values.set('FmlaMacro', macro);
			changed = true;
		}
		if (control.moved && control.anchor.to)
			values.set('Anchor', `\n    ${vmlAnchorText(control.anchor)}`);
		if (control.edited) {
			for (const [key, value] of controlValues(control)) {
				if (
					key === 'FmlaLink' ||
					key === 'FmlaRange' ||
					(control.vmlOnly && (key === 'Checked' || key === 'Sel' || key === 'Val'))
				)
					values.set(key, value);
			}
		}
		for (const [key, value] of values) {
			let node = first(data, key, NS.xv);
			if (node?.textContent === value) continue;
			if (!node) {
				node = doc.createElementNS(NS.xv, data.prefix ? `${data.prefix}:${key}` : key);
				data.appendChild(node);
			}
			node.textContent = value;
			changed = true;
		}
	}
	return changed ? buildXml(doc) : vml;
}

export function vmlAnchorText({ from, to }: DrawingAnchor): string {
	if (!to) throw new Error('A form button needs a two-cell anchor.');
	const px = (emu: number) => Math.round(emu / EMU_PER_PIXEL);
	return [
		from.col,
		px(from.colOffset),
		from.row,
		px(from.rowOffset),
		to.col,
		px(to.colOffset),
		to.row,
		px(to.rowOffset),
	].join(', ');
}
