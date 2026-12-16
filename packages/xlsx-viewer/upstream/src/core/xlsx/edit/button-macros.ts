import type { FormControlObject, Workbook } from '../model';
import { buttonAssignment } from '../read/form-button';
import { drawingMacroRename } from './drawing-macros';
import type { History } from './history';

/** Stage the local references before changing the module. Only commit once the VBA
 * editor accepts the name. Bare names need no change, and external or conflicting
 * assignments stay opaque. Never infer a procedure from the text of a button. */
export function prepareButtonMacroRename(
	workbook: Workbook,
	history: History,
	module: string,
	newName: string,
	procedures: readonly string[],
): () => void {
	const qualified = new Map<string, string | null>();
	for (const procedure of procedures) {
		const key = `${module}.${procedure}`.toLowerCase();
		qualified.set(key, qualified.has(key) ? null : `${newName}.${procedure}`);
	}
	const changes = new Map<FormControlObject, string>();
	const drawings = drawingMacroRename(qualified);
	if (qualified.size) {
		const lists = new Set(workbook.sheets.map((sheet) => sheet.drawings));
		for (const sheet of history.storedSheetMetadata())
			if (sheet.drawings) lists.add(sheet.drawings);
		for (const list of lists) {
			const ids = new Set<number>();
			const duplicates = new Set<number>();
			for (const control of list) {
				if (control.kind !== 'formControl') {
					drawings.visit(control);
					continue;
				}
				if (ids.has(control.shapeId)) duplicates.add(control.shapeId);
				ids.add(control.shapeId);
			}
			for (const control of list) {
				if (
					control.kind !== 'formControl' ||
					control.controlType !== 'button' ||
					control.activeX ||
					!control.assignedMacro
				)
					continue;
				const next = qualified.get(control.assignedMacro.toLowerCase());
				if (!next) continue;
				if (duplicates.has(control.shapeId) || buttonAssignment(next) !== next)
					throw new Error('The macro assigned to this button is unavailable.');
				changes.set(control, next);
			}
		}
	}
	return () => {
		drawings.commit();
		for (const [control, name] of changes) {
			control.assignedMacro = name;
			control.assignmentEdited = true;
		}
	};
}
