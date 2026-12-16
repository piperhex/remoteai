// Keeps the cached state of the form controls (`formControlPr` `checked`, `sel`, `val`) in step
// with their linked cells, which are the source of truth in the editor. Parts whose state already
// matches stay byte-identical.
import type { FormControlObject, Workbook, Worksheet } from '../model';
import { controlStateIn } from '../layout/form-control-link';
import type { PackageWriter } from './package-writer';
import { buildXml, parseXml } from '../../xml/index';

/** Resolve VML-only controls from the same linked values the sheet displays. */
export function linkedVmlControls(
	workbook: Workbook,
	sheet: Worksheet,
	controls: FormControlObject[],
): FormControlObject[] {
	const index = workbook.sheets.findIndex((item) => item.sheetId === sheet.sheetId);
	return controls.map((control) => {
		if (!control.vmlOnly || control.activeX || control.controlType === 'button') return control;
		const { state, link } = controlStateIn(workbook, index, controls, control);
		if (!link) return control;
		const type = control.controlType;
		if (type === 'checkbox' || type === 'radio') {
			if (control.checked !== state.checked)
				return { ...control, edited: true, checked: state.checked };
		} else if (type === 'dropdown' || type === 'list') {
			if ((control.selected ?? 0) !== state.selected)
				return { ...control, edited: true, selected: state.selected };
		} else if (type === 'spin' || type === 'scroll') {
			if (control.value !== state.value) return { ...control, edited: true, value: state.value };
		}
		return control;
	});
}

/** Sets (or, with `null`, removes) one attribute of the root element of a small XML part. */
function setRootAttribute(xml: string, name: string, value: string | null): string {
	return xml.replace(/<formControlPr\b[^>]*?(\/?)>/, (tag, close: string) => {
		const pattern = new RegExp(`\\s${name}="[^"]*"`);
		const without = tag.replace(pattern, '');
		if (value === null) return without;
		const insert = ` ${name}="${value}"`;
		return without.replace(/(?<!\s)\s*\/?>$/, `${insert}${close}>`);
	});
}

function patchedPart(xml: string, wanted: Record<string, string | null>): string {
	let out = xml;
	for (const [name, value] of Object.entries(wanted)) {
		const current = new RegExp(`\\s${name}="([^"]*)"`).exec(out)?.[1] ?? null;
		if (current !== value) out = setRootAttribute(out, name, value);
	}
	return out;
}

export function refreshFormControlParts(
	writer: PackageWriter,
	workbook: Workbook,
	sheet: Worksheet,
	copiedParts?: ReadonlyMap<string, string>,
): void {
	const sheetIndex = workbook.sheets.findIndex((item) => item.sheetId === sheet.sheetId);
	const controls = sheet.drawings.filter(
		(object): object is FormControlObject => object.kind === 'formControl',
	);
	for (const control of controls) {
		const original = control.partName;
		const part = original && (copiedParts ? copiedParts.get(original) : original);
		const source = original ? writer.source?.text(original) : undefined;
		if (!part || !source || !writer.has(part)) continue;
		const { state, link } = controlStateIn(workbook, sheetIndex, controls, control);
		if (!link && !control.edited) continue;
		const wanted: Record<string, string | null> = {};
		if (link && (control.controlType === 'checkbox' || control.controlType === 'radio'))
			wanted.checked =
				state.checked === 'checked' ? 'Checked' : state.checked === 'mixed' ? 'Mixed' : null;
		else if (link && (control.controlType === 'dropdown' || control.controlType === 'list'))
			wanted.sel = String(state.selected);
		else if (link && (control.controlType === 'spin' || control.controlType === 'scroll'))
			wanted.val = String(state.value);
		let next = patchedPart(source, wanted);
		if (control.edited) {
			const doc = parseXml(next);
			if (control.linkedCell) doc.documentElement.setAttribute('fmlaLink', control.linkedCell);
			if (control.listRange) doc.documentElement.setAttribute('fmlaRange', control.listRange);
			next = buildXml(doc);
		}
		if (next !== source) writer.replace(part, next);
	}
}
