// Legacy form controls (check box, option button, drop-down, list box, button, spin button, scroll
// bar, group box, label). The drawing part holds each control as an `mc:AlternateContent` anchor
// around a hidden shape; the sheet's `<controls>` link the shape id to a `formControlPr` part, and
// the legacy VML drawing holds the caption. The XML of every part is kept verbatim for saving.
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { EMU_PER_PIXEL, TWIPS_PER_POINT } from '../../units/constants';
import { NS, elements, first, parseXml, relAttr, type XmlElement } from '../../xml/index';
import { MAX_COL, MAX_ROW } from '../address';
import type { DrawingAnchor, DrawingObject, FormControlObject, Worksheet } from '../model';
import type { SourceIndex } from './package';
import {
	buttonAssignment,
	combineAssignment,
	formControlType,
	legacyFormControls,
} from './form-button';
import { att, boolAttr, selfContainedXml, xFirst } from './xml-util';
import { ACTIVEX_CONTENT, readActiveX } from './active-x';

/** Reads a drawing-level `mc:AlternateContent` anchor that holds a form control shape. */
export function readFormControlFrame(
	alternate: XmlElement,
	anchorOf: (anchor: XmlElement) => DrawingAnchor,
): FormControlObject | undefined {
	const choice = elements(alternate).find((node) => node.localName === 'Choice');
	const anchorEl = choice
		? elements(choice).find((node) => node.localName?.endsWith('Anchor'))
		: undefined;
	if (!anchorEl) return undefined;
	const shape = elements(anchorEl).find((node) => node.localName === 'sp');
	const nv = first(shape, 'nvSpPr', NS.xdr);
	const cNvPr = first(nv, 'cNvPr', NS.xdr);
	const spid = [...(cNvPr?.getElementsByTagName('*') ?? [])].find(
		(node) => node.localName === 'compatExt',
	);
	if (!spid) return undefined;
	const shapeId = Number(att(cNvPr, 'id'));
	if (!Number.isFinite(shapeId)) return undefined;
	const name = att(cNvPr, 'name');
	const assigned = att(shape, 'macro');
	return {
		kind: 'formControl',
		...(assigned ? { assignedMacro: buttonAssignment(assigned) } : {}),
		anchor: anchorOf(anchorEl),
		shapeId,
		controlType: 'other',
		...(name ? { name } : {}),
		sourceXml: selfContainedXml(alternate),
	};
}

const num = (value: string | undefined): number | undefined => {
	if (value === undefined || value === '') return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
};

function readProps(control: FormControlObject, xml: string): void {
	const props = parseXml(xml, { label: 'XLSX form control' }).documentElement;
	// Own type names only, so `objectType="constructor"` is an unknown type.
	const type = (att(props, 'objectType') ?? '').toLowerCase();
	control.controlType = formControlType(type);
	const link = att(props, 'fmlaLink');
	if (link) control.linkedCell = link;
	const range = att(props, 'fmlaRange');
	if (range) control.listRange = range;
	if (control.controlType === 'checkbox' || control.controlType === 'radio') {
		const checked = att(props, 'checked');
		control.checked =
			checked === 'Checked' ? 'checked' : checked === 'Mixed' ? 'mixed' : 'unchecked';
	}
	if (att(props, 'firstButton') === '1') control.firstButton = true;
	for (const [key, attribute] of [
		['selected', 'sel'],
		['value', 'val'],
		['min', 'min'],
		['max', 'max'],
		['step', 'inc'],
		['page', 'page'],
	] as const) {
		const value = num(att(props, attribute));
		if (value !== undefined) control[key] = value;
	}
	if (att(props, 'horiz') === '1') control.horizontal = true;
	const style = att(props, 'dropStyle');
	if (style) control.dropStyle = style;
}

const entities: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
};

function vmlShape(vml: string, shapeId: number): string | undefined {
	const start = vml.indexOf(`id="_x0000_s${shapeId}"`);
	if (start < 0) return undefined;
	const end = vml.indexOf('</v:shape>', start);
	return vml.slice(start, end < 0 ? undefined : end);
}

function vmlControlAnchor(shape: string): DrawingAnchor | undefined {
	const raw = /<([\w.-]+:)?Anchor\b[^>]*>([-,+\d\s]+)<\/\1Anchor\s*>/.exec(shape)?.[2];
	if (!raw) return undefined;
	return parseVmlAnchor(raw);
}

export function parseVmlAnchor(raw: string): DrawingAnchor | undefined {
	const values = raw.split(',').map((value) => value.trim());
	if (values.length !== 8 || values.some((value) => !/^[+-]?\d+$/.test(value))) return undefined;
	const marker = ([col, x, row, y]: number[]): DrawingAnchor['from'] | undefined => {
		if (col === undefined || row === undefined || x === undefined || y === undefined) return;
		if (col < 0 || col > MAX_COL || row < 0 || row > MAX_ROW) return;
		const colOffset = x * EMU_PER_PIXEL;
		const rowOffset = y * EMU_PER_PIXEL;
		if (Number.isSafeInteger(colOffset) && Number.isSafeInteger(rowOffset))
			return { col, row, colOffset, rowOffset };
	};
	const coordinates = values.map(Number);
	const from = marker(coordinates.slice(0, 4));
	const to = marker(coordinates.slice(4));
	return from && to ? { from, to } : undefined;
}

/** The caption of the VML shape `_x0000_s<id>`: the text of its `v:textbox`. */
export function vmlCaption(vml: string, shapeId: number): string | undefined {
	const shape = vmlShape(vml, shapeId);
	const box = shape && vmlTextBox(shape);
	return box ? captionInBox(box) : undefined;
}

const vmlTextBox = (shape: string) => /<v:textbox[^>]*>([\s\S]*?)<\/v:textbox>/iu.exec(shape)?.[1];

function captionInBox(box: string): string | undefined {
	let stripped = box.replace(/<br\s*\/?>/gi, '\n');
	// Repeat until stable so removing one tag cannot assemble another from what remains.
	for (let prev = ''; prev !== stripped;) {
		prev = stripped;
		stripped = stripped.replace(/<[^>]*>/g, '');
	}
	const text = stripped
		.replace(/&(#x?[0-9a-f]+|\w+);/gi, (match, code: string) => {
			if (code.startsWith('#')) {
				const value =
					code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
				return Number.isFinite(value) ? String.fromCodePoint(value) : match;
			}
			// Own entity names only, so `&constructor;` stays as written.
			const key = code.toLowerCase();
			return (Object.hasOwn(entities, key) ? entities[key] : undefined) ?? match;
		})
		.replace(/\s+/g, ' ')
		.trim();
	return text || undefined;
}

function captionFontInBox(box: string): FormControlObject['captionFont'] {
	const attrs = /<font\b([^>]*)>/iu.exec(box)?.[1];
	if (!attrs) return undefined;
	const family = /\bface\s*=\s*(['"])(.*?)\1/iu.exec(attrs)?.[2];
	const sizeTwips = num(/\bsize\s*=\s*(['"])(.*?)\1/iu.exec(attrs)?.[2]);
	const sizePt = sizeTwips !== undefined && sizeTwips > 0 ? sizeTwips / TWIPS_PER_POINT : undefined;
	return family || sizePt ? { ...(family && { family }), ...(sizePt && { sizePt }) } : undefined;
}

/**
 * Completes the form controls found in the drawing with the type and state of their
 * `formControlPr` part and their VML caption. A control the sheet does not list stays `other`.
 */
export function attachFormControls(
	source: SourceIndex,
	sheetPart: string,
	root: XmlElement,
	sheet: Worksheet,
	legacyDrawing: XmlElement | undefined,
	maxElements?: number,
): void {
	const controls = sheet.drawings.filter(
		(object): object is FormControlObject => object.kind === 'formControl',
	);
	if (!controls.length && !legacyDrawing) return;
	const rels = source.rels(sheetPart);
	const parts = new Map<number, string>();
	const previews = new Map<number, string>();
	const keepOffPaper = new Set<number>();
	const assignments = new Map<number, string | null>();
	const names = new Map<number, string>();
	for (const control of Array.from(root.getElementsByTagNameNS(NS.x, 'control'))) {
		const shapeId = Number(att(control, 'shapeId'));
		const name = att(control, 'name');
		if (name) names.set(shapeId, name);
		const rel = rels.get(relAttr(control, 'id') ?? '');
		const target = rel ? source.target(sheetPart, rel) : undefined;
		if (target) parts.set(shapeId, target);
		const props = xFirst(control, 'controlPr');
		const macro = att(props, 'macro');
		if (macro) assignments.set(shapeId, combineAssignment(assignments.get(shapeId), macro));
		// An ActiveX control's picture: what Excel shows while the control is not running.
		const previewRel = rels.get(relAttr(props, 'id') ?? '');
		const preview =
			previewRel?.type === RELATIONSHIP_TYPES.image && source.target(sheetPart, previewRel);
		if (preview) previews.set(shapeId, preview);
		if (boolAttr(props, 'print') === false) keepOffPaper.add(shapeId);
	}
	const vmlRel = legacyDrawing ? rels.get(relAttr(legacyDrawing, 'id') ?? '') : undefined;
	const vmlPart = vmlRel ? source.target(sheetPart, vmlRel) : undefined;
	const vml = vmlPart ? source.text(vmlPart) : undefined;
	const byId = new Map(controls.map((control) => [control.shapeId, control]));
	const originalIds = controls.map((control) => String(control.shapeId));
	const legacy = vml ? legacyFormControls(vml, maxElements) : undefined;
	legacy?.notes.attach(sheet.comments);
	for (const [shapeId, picture] of legacy?.pictures ?? []) {
		const part = parts.get(shapeId);
		if (!part || !vmlPart) continue;
		const link = source.rels(vmlPart).get(picture.id);
		const preview =
			previews.get(shapeId) ||
			(link?.type === RELATIONSHIP_TYPES.image && source.target(vmlPart, link));
		if (preview) previews.set(shapeId, preview);
		if (byId.has(shapeId) || source.contentType(part)?.toLowerCase() !== ACTIVEX_CONTENT) continue;
		const data = readActiveX(source.text(part) ?? '');
		const anchor = parseVmlAnchor(picture.anchor);
		if (!data || !anchor) continue;
		const name = names.get(shapeId);
		sheet.drawings.push({
			kind: 'formControl',
			controlType: 'other',
			...data.control,
			shapeId,
			anchor,
			vmlOnly: true,
			sourceXml: '',
			...(name ? { name } : {}),
			...(preview ? { preview: { partName: preview } } : {}),
		});
		originalIds.push(String(shapeId));
	}
	for (const button of legacy?.controls ?? []) {
		const { id, assignment } = button;
		if (assignment !== undefined)
			assignments.set(id, combineAssignment(assignments.get(id), assignment));
		if (byId.has(id) || parts.has(id)) continue;
		const anchor = parseVmlAnchor(button.anchor);
		if (!anchor) continue;
		const assignedMacro = assignments.get(id);
		sheet.drawings.push({
			kind: 'formControl',
			...button.state,
			shapeId: id,
			anchor,
			sourceXml: '',
			vmlOnly: true,
			caption: button.caption,
			...(assignedMacro !== undefined ? { assignedMacro } : {}),
			...(button.noPrint ? { printObject: false } : {}),
		});
		originalIds.push(String(id));
	}
	if (originalIds.length) sheet.preserved.set('source:controlIds', originalIds);
	for (const control of controls) {
		const part = parts.get(control.shapeId);
		const xml = part ? source.text(part) : undefined;
		const activeX = xml ? readActiveX(xml) : undefined;
		if (activeX !== undefined) {
			// The control part is the ActiveX persistence, kept verbatim; nothing here runs it.
			Object.assign(control, activeX.control);
			const preview = previews.get(control.shapeId);
			if (preview) control.preview = { partName: preview };
		} else if (part && xml) {
			control.partName = part;
			try {
				readProps(control, xml);
			} catch {
				control.controlType = 'other';
			}
		}
		const shape = vml ? vmlShape(vml, control.shapeId) : undefined;
		if (control.controlType === 'button' && !control.activeX) {
			const assignment = assignments.get(control.shapeId);
			if (assignment !== undefined)
				control.assignedMacro = combineAssignment(control.assignedMacro, assignment);
		} else delete control.assignedMacro;
		const box = shape && vmlTextBox(shape);
		const caption = box && captionInBox(box);
		if (caption) control.caption = caption;
		const captionFont = box && captionFontInBox(box);
		if (captionFont) control.captionFont = captionFont;
		const legacyAnchor = shape && vmlControlAnchor(shape);
		if (legacyAnchor) control.legacyAnchor = legacyAnchor;
		if (
			keepOffPaper.has(control.shapeId) ||
			(shape && /<x:PrintObject\b[^>]*>\s*(?:false|0)\s*<\/x:PrintObject\s*>/i.test(shape))
		)
			control.printObject = false;
	}
}

export const isFormControl = (object: DrawingObject): object is FormControlObject =>
	object.kind === 'formControl';
