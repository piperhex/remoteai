import { NS, children, first, relAttr } from '../../xml/index';
import type { FormControlObject } from '../model';
import type { FormControlType } from '../model-shapes';
import { isWorkbookTooLargeError, parseReadOnlyDataXml } from './limits';
import { NoteBoxes } from './note-box';

/** A local procedure or Module.Procedure. The [0] qualifier denotes this book.
 * Keep expressions, external links and conflicting representations inert. */
export function buttonAssignment(raw: string): string | null {
	const name = raw.trim().replace(/^\[0\]!/, '');
	return name.length <= 511 && /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?$/u.test(name)
		? name
		: null;
}

export function combineAssignment(
	previous: string | null | undefined,
	raw: string | null,
): string | null {
	const current = raw && buttonAssignment(raw);
	return previous === undefined || previous?.toLowerCase() === current?.toLowerCase()
		? current || null
		: null;
}

export const VML_CONTROL_TYPES = {
	checkbox: 'Checkbox',
	radio: 'Radio',
	dropdown: 'Drop',
	list: 'List',
	button: 'Button',
	spin: 'Spin',
	scroll: 'Scroll',
	groupBox: 'GBox',
	label: 'Label',
	edit: 'Edit',
} as const;

const types = new Map(
	Object.entries(VML_CONTROL_TYPES).map(
		([kind, name]) => [name.toLowerCase(), kind as FormControlType] as const,
	),
);

export const formControlType = (name: string): FormControlType =>
	types.get(name.toLowerCase()) ?? 'other';

export const VML_CONTROL_NUMBERS = [
	['selected', 'Sel'],
	['value', 'Val'],
	['min', 'Min'],
	['max', 'Max'],
	['step', 'Inc'],
	['page', 'Page'],
] as const;

interface LegacyControl {
	id: number;
	anchor: string;
	caption: string;
	assignment?: string | null;
	noPrint: boolean;
	state: Pick<
		FormControlObject,
		| 'controlType'
		| 'checked'
		| 'selected'
		| 'value'
		| 'min'
		| 'max'
		| 'step'
		| 'page'
		| 'firstButton'
		| 'horizontal'
		| 'linkedCell'
		| 'listRange'
	>;
}

function readState(data: Element, controlType: FormControlType): LegacyControl['state'] {
	const value = (name: string) => first(data, name, NS.xv)?.textContent?.trim();
	const on = (name: string) => /^(?:true|t|1|)$/i.test(value(name) ?? 'false');
	const state: LegacyControl['state'] = { controlType };
	const linkedCell = value('FmlaLink');
	const listRange = value('FmlaRange');
	if (linkedCell) state.linkedCell = linkedCell;
	if (listRange) state.listRange = listRange;
	if (controlType === 'checkbox' || controlType === 'radio') {
		const checked = value('Checked');
		state.checked = checked === '2' ? 'mixed' : checked === '1' ? 'checked' : 'unchecked';
	}
	if (on('FirstButton')) state.firstButton = true;
	if (on('Horiz')) state.horizontal = true;
	for (const [key, tag] of VML_CONTROL_NUMBERS) {
		const raw = value(tag);
		if (raw && /^-?\d{1,10}$/.test(raw)) state[key] = Number(raw);
	}
	return state;
}

/** Read actions only from the shape's own ClientData. Duplicate ids cannot bind a control. */
export function legacyFormControls(vml: string, maxElements?: number) {
	const controls = new Map<number, LegacyControl | null>();
	const pictures = new Map<number, { anchor: string; id: string; name: string }>();
	const notes = new NoteBoxes();
	let incomplete = false;
	try {
		const doc = parseReadOnlyDataXml(vml, 'XLSX form controls', maxElements);
		for (const shape of Array.from(doc.getElementsByTagNameNS(NS.v, 'shape'))) {
			const data = first(shape, 'ClientData', NS.xv);
			const name = data?.getAttribute('ObjectType');
			if (!data) continue;
			if (name === 'Note') {
				notes.read(shape, data);
				continue;
			}
			const controlType = formControlType(name ?? '');
			const spid = shape.getAttributeNS(NS.o, 'spid') || shape.getAttribute('id');
			const id = Number(/^_x0000_s(\d+)$/.exec(spid ?? '')?.[1]);
			if (
				name === 'Pict' &&
				Number.isSafeInteger(id) &&
				id > 0 &&
				!controls.has(id) &&
				children(shape, 'ClientData', NS.xv).length === 1
			) {
				const image = first(shape, 'imagedata', NS.v);
				const link = image?.getAttributeNS(NS.o, 'relid') || relAttr(image, 'id');
				controls.set(id, null);
				if (link)
					pictures.set(id, {
						anchor: first(data, 'Anchor', NS.xv)?.textContent ?? '',
						id: link,
						name: shape.getAttribute('id') ?? '',
					});
				else incomplete = true;
				continue;
			}
			if (
				controlType === 'other' ||
				!Number.isSafeInteger(id) ||
				id <= 0 ||
				controls.has(id) ||
				children(shape, 'ClientData', NS.xv).length !== 1
			) {
				incomplete = true;
				pictures.delete(id);
				controls.set(id, null);
				continue;
			}
			const control: LegacyControl = {
				id,
				state: readState(data, controlType),
				anchor: first(data, 'Anchor', NS.xv)?.textContent ?? '',
				caption: first(shape, 'textbox', NS.v)?.textContent?.trim() ?? '',
				noPrint: /^(false|0)$/i.test(first(data, 'PrintObject', NS.xv)?.textContent?.trim() ?? ''),
			};
			for (const formula of children(data, 'FmlaMacro', NS.xv))
				control.assignment = combineAssignment(control.assignment, formula.textContent ?? '');
			controls.set(id, control);
		}
	} catch (error) {
		if (isWorkbookTooLargeError(error)) throw error;
		// The source drawing stays in the package even when it cannot be displayed.
		pictures.clear();
		return { controls: [], notes, pictures, incomplete: true };
	}
	return {
		controls: Array.from(controls.values()).filter((entry): entry is LegacyControl => !!entry),
		notes,
		pictures,
		incomplete,
	};
}
