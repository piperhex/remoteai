import { drawingMacro, type EditSession, type DrawingObject } from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { field, select } from './fields';
import { showDialog } from './frame';

/** Assigning a procedure never runs it. Preserve the original spelling until the user changes it. */
export function openButtonMacro(
	ctx: EditorContext,
	session: EditSession,
	sheet: number,
	index: number,
	button: DrawingObject,
) {
	const original = drawingMacro(button);
	if (original === undefined) return;
	const names = ctx.buttonMacros?.();
	if (!names) {
		ctx.toast(ctx.t('Enable macros in this workbook before assigning a macro.'), 'warning');
		return;
	}
	const choices: [string, string][] = [['', ctx.t('(None)')]];
	if (original && !names.includes(original)) choices.push([original, original]);
	for (const name of names) choices.push([name, name]);
	const list = select(ctx, choices, original, true);
	list.size = Math.min(12, Math.max(3, choices.length));
	return showDialog(ctx, {
		name: 'assign-macro',
		heading: 'Assign Macro',
		body: field(ctx, 'Macro name:', list),
		opened: () => list.focus(),
		submit: () => {
			if (list.value === original) return true;
			const live = ctx.buttonMacros?.();
			if (
				!live ||
				ctx.readOnly() ||
				ctx.collaborationActive?.() ||
				ctx.host.hasAttribute('disable-macros') ||
				drawingMacro(button) !== original ||
				ctx.session() !== session ||
				ctx.activeSheet() !== sheet ||
				session.workbook.sheets[sheet]?.drawings[index] !== button ||
				(list.value && (!names.includes(list.value) || !live.includes(list.value)))
			)
				throw new Error(ctx.t('The macro assigned to this drawing is unavailable.'));
			session.assignDrawingMacro(sheet, index, list.value || null);
			return true;
		},
	});
}
