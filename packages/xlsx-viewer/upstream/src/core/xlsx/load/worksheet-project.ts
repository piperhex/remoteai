import {
	bindWorksheetModules,
	copyProjectBindings,
	hasDetachedVbaEdits,
	worksheetBindingKey,
	worksheetModulePlan,
} from '../document-modules';
import type { Workbook } from '../model';
import type { SaveXlsxOptions } from '../write/save';

/** A headless save has no live VBA editor. Only rebuild the loaded project if a
 * worksheet needs a new module, and never remove a project signature implicitly. */
export async function worksheetProjectOptions(
	book: Workbook,
): Promise<{ options: SaveXlsxOptions; bindings: Workbook }> {
	if (hasDetachedVbaEdits(book))
		throw new Error('Restore the worksheet with unsaved VBA changes before exporting.');
	const added = worksheetModulePlan(book);
	if (!added.length) return { options: {}, bindings: book };
	if (!book.vba?.trusted || book.vba.suspicious || book.vba.signed || !book.source)
		throw new Error('Adding worksheets would change a protected or unresolved VBA project.');
	const before = worksheetBindingKey(book);
	const source = book.source;
	const { readVbaProjectParts } = await import('../../vba/index');
	const read = await readVbaProjectParts(source.parts);
	if (
		read.status !== 'ok' ||
		read.project.locked ||
		read.project.host !== 'excel' ||
		read.project.signature.signed
	)
		throw new Error('The VBA project cannot accept a new worksheet module.');
	const { project } = read;
	project.syncWorksheetModules(added);
	const vbaProject = project.toBytes();
	if (
		book.source !== source ||
		hasDetachedVbaEdits(book) ||
		project.hasDetachedWorksheetEdits ||
		worksheetBindingKey(book) !== before ||
		JSON.stringify(worksheetModulePlan(book)) !== JSON.stringify(added)
	)
		throw new Error('The worksheets changed while preparing the VBA project.');
	// Only this output has these modules. A failed write or a subsequent ordinary
	// save still needs the editor's original binding and detached-edit state.
	const bindings = { ...book };
	copyProjectBindings(book, bindings);
	bindWorksheetModules(
		bindings,
		project.modules().map((m) => m.name),
		false,
	);
	return { options: { vbaProject }, bindings };
}
