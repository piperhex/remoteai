import type JSZip from 'jszip';
import { deepEqual } from '../../opc/model-equality';
import { decodeXmlPartText } from '../../xml/decode';
import { NS, buildXml, children, elements, first, type XmlElement } from '../../xml/index';
import {
	drawingMacro,
	drawingMacroFrames,
	drawingMacroRename,
	drawingWithMacro,
} from '../edit/drawing-macros';
import type { DrawingObject, FormControlObject, Workbook } from '../model';
import { nonVisual } from '../read/drawing-frames';
import { buttonAssignment, formControlType } from '../read/form-button';
import { checkDataXml, parseDataXml } from '../read/limits';
import { changeMacro, movedControlsVml } from '../write/form-control-anchor';
import type { BinaryPackage } from './source';
import { withoutEdits } from './write-view';

interface Actions {
	buttons: Map<number, { before: string | undefined; after: FormControlObject }>;
	frames: Map<number, { before: string | null; after: string | null }>;
}

function refuse(): never {
	throw new Error('This macro assignment cannot be preserved in an Excel Binary Workbook copy.');
}

function frameId(frame: XmlElement): number {
	const id = Number(nonVisual(frame)?.getAttribute('id'));
	if (!Number.isSafeInteger(id) || id <= 0) refuse();
	return id;
}

/** Reproduce the editor's rename against a private copy. This also compares
 * every nested member and rejects simultaneous unsupported drawing changes. */
function rename(before: DrawingObject, after: DrawingObject, actions: Actions): void {
	if (
		(before.kind !== 'chart' && before.kind !== 'image' && before.kind !== 'unsupported') ||
		!before.sourceXml ||
		!('sourceXml' in after) ||
		!after.sourceXml
	)
		refuse();
	const read = (xml: string) =>
		drawingMacroFrames(parseDataXml(xml, 'Excel drawing').documentElement);
	const old = read(before.sourceXml);
	const next = read(after.sourceXml);
	if (old.length !== next.length) refuse();
	// A direct assignment may add or remove the attribute. Replay the same
	// edit to prove that the frame and the model have no other changes.
	if (old.length === 1 && drawingMacro(before) !== undefined) {
		const assigned = drawingMacro(after);
		if (assigned === undefined) refuse();
		if (deepEqual(drawingWithMacro(before, assigned || null), after)) {
			const id = frameId(old[0]!);
			if (actions.frames.has(id) || actions.buttons.has(id)) refuse();
			const from = old[0]!.getAttribute('macro');
			const to = next[0]!.getAttribute('macro');
			if (from !== to) actions.frames.set(id, { before: from, after: to });
			return;
		}
	}
	const names = new Map<string, string>();
	for (const [i, frame] of old.entries()) {
		const from = frame.getAttribute('macro');
		const to = next[i]!.getAttribute('macro');
		if (from === to) continue;
		if (!from || !to) refuse();
		const original = buttonAssignment(from)?.toLowerCase();
		const replacement = buttonAssignment(to);
		if (
			!original ||
			!replacement ||
			!original.includes('.') ||
			!replacement.includes('.') ||
			original.split('.')[1] !== replacement.toLowerCase().split('.')[1]
		)
			refuse();
		const id = frameId(frame);
		if (actions.frames.has(id) || actions.buttons.has(id)) refuse();
		names.set(original, replacement);
		actions.frames.set(id, { before: from, after: to });
	}
	if (!names.size) refuse();
	const expected = structuredClone(before);
	const edit = drawingMacroRename(names);
	edit.visit(expected);
	edit.commit();
	if (!deepEqual(expected, after)) refuse();
}

function collect(before: DrawingObject[], after: DrawingObject[]): Actions {
	if (before.length !== after.length) refuse();
	const actions: Actions = { buttons: new Map(), frames: new Map() };
	for (const [i, old] of before.entries()) {
		const current = after[i]!;
		if (deepEqual(old, current)) continue;
		if (old.kind !== 'formControl' || current.kind !== 'formControl') {
			rename(old, current, actions);
			continue;
		}
		const id = old.shapeId;
		if (
			!current.assignmentEdited ||
			old.controlType !== 'button' ||
			old.activeX ||
			old.assignedMacro === null ||
			current.assignedMacro === null ||
			actions.frames.has(id) ||
			actions.buttons.has(id) ||
			!deepEqual(old, withoutEdits(old, current, ['assignedMacro', 'assignmentEdited']))
		)
			refuse();
		if (current.assignedMacro !== old.assignedMacro)
			actions.buttons.set(id, { before: old.assignedMacro, after: structuredClone(current) });
	}
	return actions;
}

function patchButtons(xml: string, { buttons }: Actions, max: number): string {
	const doc = parseDataXml(xml, 'Excel legacy controls', max);
	const found = new Set<number>();
	for (const shape of Array.from(doc.getElementsByTagNameNS(NS.v, 'shape'))) {
		const spid = shape.getAttributeNS(NS.o, 'spid') || shape.getAttribute('id');
		const id = Number(/^_x0000_s(\d+)$/.exec(spid ?? '')?.[1]);
		const edit = buttons.get(id);
		if (!edit) continue;
		const data = children(shape, 'ClientData', NS.xv);
		const control = data[0];
		if (
			!control ||
			data.length !== 1 ||
			found.has(id) ||
			formControlType(control.getAttribute('ObjectType') ?? '') !== 'button'
		)
			refuse();
		const macros = children(control, 'FmlaMacro', NS.xv);
		if (
			macros.length > 1 ||
			(macros.length ? buttonAssignment(macros[0]!.textContent ?? '') : undefined) !== edit.before
		)
			refuse();
		found.add(id);
	}
	if (found.size !== buttons.size) refuse();
	return movedControlsVml(
		xml,
		[...buttons.values()].map((item) => item.after),
	);
}

/** The binary sheet names an XML drawing. Patch only its original frames.
 * A VML button may also have a hidden DrawingML control in AlternateContent. */
function patchFrames(xml: string, { buttons, frames }: Actions, max: number): string {
	const doc = parseDataXml(xml, 'Excel drawing', max);
	const root = doc.documentElement;
	if (root.namespaceURI !== NS.xdr || root.localName !== 'wsDr') refuse();
	const expected = new Set<number>();
	for (const node of Array.from(doc.getElementsByTagNameNS(NS.xdr, 'cNvPr'))) {
		const id = Number(node.getAttribute('id'));
		if (!frames.has(id) && !buttons.has(id)) continue;
		if (expected.has(id)) refuse();
		expected.add(id);
	}
	for (const id of frames.keys()) if (!expected.has(id)) refuse();
	if (!expected.size) return xml;
	for (const anchor of elements(root)) {
		if (anchor.localName === 'AlternateContent') {
			for (const shape of Array.from(anchor.getElementsByTagNameNS(NS.xdr, 'sp'))) {
				const nv = first(first(shape, 'nvSpPr', NS.xdr), 'cNvPr', NS.xdr);
				const id = Number(nv?.getAttribute('id'));
				const button = buttons.get(id);
				if (!button) continue;
				const prior = shape.getAttribute('macro');
				if (
					!nv ||
					!expected.delete(id) ||
					!Array.from(nv.getElementsByTagName('*')).some(
						(node) => node.localName === 'compatExt',
					) ||
					(prior && buttonAssignment(prior) !== button.before)
				)
					refuse();
				changeMacro(shape, button.after);
			}
			continue;
		}
		for (const frame of drawingMacroFrames(anchor)) {
			const id = Number(nonVisual(frame)?.getAttribute('id'));
			const change = frames.get(id);
			if (!change) continue;
			if (!expected.delete(id) || frame.getAttribute('macro') !== change.before) refuse();
			if (change.after) frame.setAttribute('macro', change.after);
			else frame.removeAttribute('macro');
		}
	}
	if (expected.size) refuse();
	return buildXml(doc);
}

/** Remove only handled changes from the disposable binary comparison model.
 * Each XML part still goes through the package ownership and size checks. */
export function binaryActions(base: Workbook, comparable: Workbook, source: BinaryPackage) {
	const jobs = new Map<string, (xml: string) => string>();
	const max = source.limits.maxXmlElements;
	function schedule(path: string | undefined, patch: (xml: string) => string) {
		if (!path || jobs.has(path)) refuse();
		jobs.set(path, patch);
	}
	for (const [index, sheet] of comparable.sheets.entries()) {
		const old = base.sheets[index]!.drawings;
		if (!old.length && !sheet.drawings.length) continue;
		const actions = collect(old, sheet.drawings);
		sheet.drawings = old;
		if (!actions.frames.size && !actions.buttons.size) continue;
		if (!base.vba?.trusted || base.vba.suspicious) refuse();
		const paths = source.actions?.get(index);
		if (actions.buttons.size) schedule(paths?.vml, (xml) => patchButtons(xml, actions, max));
		if (actions.frames.size || paths?.drawing)
			schedule(paths?.drawing, (xml) => patchFrames(xml, actions, max));
	}
	async function apply(zip: JSZip, changed: Map<string, Uint8Array>) {
		for (const [path, patch] of jobs) {
			const bytes = await zip.file(path)?.async('uint8array');
			if (!bytes || changed.has(path)) refuse();
			const original = decodeXmlPartText(bytes, true);
			const next = patch(original);
			if (next === original) continue;
			checkDataXml(next, path, max);
			changed.set(path, new TextEncoder().encode(next));
		}
	}
	return { changed: jobs.size > 0, apply };
}
