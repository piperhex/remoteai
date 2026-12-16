import type { Workbook, Worksheet } from './model';
import type { VbaWorksheetModule } from '../vba/worksheet-modules';
import type { VbaProjectModel } from '../vba/project';
import type { VbaDocumentModule } from '../vba/write';
import { sharedWeakMap } from '../opc/shared-state';
import { hasUntrustedVbaProject } from '../opc/vba-sign';

// The project's document modules survive a sheet deletion. Keep the original associations
// outside undo history so an undo can restore a binding but a new sheet cannot inherit one.
// A binary importer, edit session and host may each have a different bundle of this module.
const projectSheets = sharedWeakMap<Workbook, Map<number, string>>('xlsx.projectSheets.v1');
const projectNames = sharedWeakMap<Workbook, string>('xlsx.projectNames.v1');
const macroSheets = sharedWeakMap<Workbook, Set<string>>('xlsx.macroSheets.v1');
interface AddedSheet extends VbaWorksheetModule {
	readonly id: number;
}
interface SheetChanges {
	readonly allocated: Map<string, AddedSheet>;
	readonly reserved: Set<string>;
	attached: Set<string>;
	detachedEdits: boolean;
	detachedNames?: string[];
	editedOriginals?: string[];
	deletedLocally?: Map<number, string>;
}
const changes = sharedWeakMap<Workbook, SheetChanges>('xlsx.sheetModuleChanges.v1');

/** Compare the identities used by workbook.xml and the VBA project across async saves. */
export function worksheetBindingKey(book: Workbook): string {
	return JSON.stringify([
		book.codeName,
		...book.sheets.map((sheet) => [sheet.sheetId, sheet.codeName, sheet.carriedSheet]),
	]);
}

/** Preserve original module identities before applying remote edits to a workbook copy. */
export function copyProjectBindings(base: Workbook, copy: Workbook): void {
	if (base === copy) return;
	projectSheets.delete(copy);
	projectNames.delete(copy);
	macroSheets.delete(copy);
	changes.delete(copy);
	const bindings = projectSheets.get(base);
	if (!bindings) {
		if (!base.vba?.trusted && !base.vba?.macroSheets) return;
		rememberProjectSheets(base);
	}
	projectSheets.set(copy, new Map(projectSheets.get(base)));
	const name = projectNames.get(base);
	if (name) projectNames.set(copy, name);
	const paths = macroSheets.get(base);
	if (paths) macroSheets.set(copy, new Set(paths));
	const state = changes.get(base);
	if (state) changes.set(copy, structuredClone(state));
}

function tracking(book: Workbook): SheetChanges {
	let state = changes.get(book);
	if (!state) {
		state = {
			allocated: new Map(),
			reserved: new Set(),
			attached: new Set(),
			detachedEdits: false,
		};
		changes.set(book, state);
	}
	return state;
}

/** Concurrent inserts may assign the same numeric sheet id on two clients.
 * Only a sheet already identified by its local room key may carry its
 * editor-created module to a different id. Never move a loaded binding. */
export function moveAddedSheetBinding(book: Workbook, sheet: Worksheet, id: number): boolean {
	const key = sheet.codeName?.toLowerCase();
	const state = changes.get(book);
	if (!key || !state || sheet.partName || sheet.carriedSheet || projectSheets.get(book)?.has(id))
		return false;
	const added = state.allocated.get(key);
	if (!added || added.id !== sheet.sheetId || added.name !== sheet.codeName) return false;
	if (added.id === id) return true;
	for (const other of state.allocated.values()) if (other.id === id) return false;
	state.allocated.set(key, { ...added, id });
	return true;
}

/** Allocation order resolves duplicates of duplicates even after their tabs are moved. */
export function addedWorksheetModules(book: Workbook): VbaWorksheetModule[] {
	const state = changes.get(book);
	if (!state?.allocated.size) return [];
	const visible = new Map(book.sheets.map((sheet) => [sheet.sheetId, sheet.codeName]));
	return [...state.allocated.values()].filter((item) => visible.get(item.id) === item.name);
}

/** Include the source of a copy even when it was deleted before the project finished
 * opening. A parked source supplies code but never becomes part of the saved project. */
export function worksheetModulePlan(book: Workbook): VbaWorksheetModule[] {
	const state = changes.get(book);
	if (!state?.allocated.size) return [];
	const active = new Set(addedWorksheetModules(book).map((item) => item.name.toLowerCase()));
	const needed = new Set(active);
	for (const key of needed) {
		const source = state.allocated.get(key)?.copyFrom?.toLowerCase();
		if (source && state.allocated.has(source)) needed.add(source);
	}
	const plan: VbaWorksheetModule[] = [];
	for (const [key, sheet] of state.allocated) {
		if (!needed.has(key)) continue;
		plan.push(active.has(key) ? sheet : { ...sheet, parked: true });
	}
	return plan;
}

/** Acknowledge only after the VBA model accepted the whole edit. A disabled or locked
 * session cannot acknowledge a copy, so Save keeps the original document open. */
export function bindWorksheetModules(
	book: Workbook,
	modules: readonly string[],
	detachedEdits: boolean,
	detachedNames: readonly string[] = [],
	editedOriginals?: readonly string[],
): void {
	const state = tracking(book);
	state.attached = new Set(modules.map((name) => name.toLowerCase()));
	state.detachedEdits = detachedEdits;
	state.detachedNames = detachedEdits ? [...detachedNames] : [];
	if (editedOriginals) state.editedOriginals = [...editedOriginals];
	for (const name of state.attached) state.reserved.add(name);
}

/** Record only a deliberate local delete of an original worksheet. Absence
 * alone is not permission to attach an existing handler to another tab. */
export function noteWorksheetDeletion(book: Workbook, sheet: Worksheet): void {
	const key = sheet.codeName?.toLowerCase();
	if (!key || sheet.carriedSheet || projectSheets.get(book)?.get(sheet.sheetId) !== key) return;
	const state = tracking(book);
	(state.deletedLocally ??= new Map()).set(sheet.sheetId, key);
}

function missingOriginals(book: Workbook, state: SheetChanges): AddedSheet[] {
	if (!state.editedOriginals?.length) return [];
	const bindings = projectSheets.get(book);
	if (!bindings) return [];
	const edited = new Map(state.editedOriginals.map((name) => [name.toLowerCase(), name]));
	const current = new Map(
		book.sheets.map((sheet) => [sheet.sheetId, sheet.codeName?.toLowerCase()]),
	);
	const missing: AddedSheet[] = [];
	for (const [id, key] of bindings) {
		const name = edited.get(key);
		if (name && current.get(id) !== key) missing.push({ id, name });
	}
	return missing;
}

/** A stale id, repeated name or peer's sheet must never inherit a removed
 * worksheet's VBA handlers. Restore only a complete, unambiguous set. */
export function recoverableWorksheetModules(book: Workbook): readonly AddedSheet[] {
	const state = changes.get(book);
	if (!state || (state.detachedEdits && !state.detachedNames?.length)) return [];
	const originals = missingOriginals(book, state);
	if (!originals.length && !state.detachedNames?.length) return [];
	const ids = new Set(book.sheets.map((sheet) => sheet.sheetId));
	const names = new Set(book.sheets.map((sheet) => sheet.codeName?.toLowerCase()));
	names.add(book.codeName?.toLowerCase());
	const result: AddedSheet[] = [];
	for (const sheet of originals) {
		const key = sheet.name.toLowerCase();
		if (
			state.deletedLocally?.get(sheet.id) !== key ||
			!state.attached.has(key) ||
			state.allocated.has(key) ||
			names.has(key) ||
			ids.has(sheet.id)
		)
			return [];
		ids.add(sheet.id);
		names.add(key);
		result.push(sheet);
	}
	for (const name of state.detachedNames ?? []) {
		const key = name.toLowerCase();
		const sheet = state.allocated.get(key);
		if (
			!sheet ||
			sheet.name !== name ||
			ids.has(sheet.id) ||
			names.has(key) ||
			state.attached.has(key)
		)
			return [];
		ids.add(sheet.id);
		names.add(key);
		result.push({ ...sheet });
	}
	return result;
}

export function rememberProjectSheets(book: Workbook): void {
	if (projectSheets.has(book)) return;
	if (book.codeName) projectNames.set(book, book.codeName.toLowerCase());
	const bindings = new Map<number, string>();
	for (const sheet of book.sheets) {
		// Some Excel producers omit code names, even on a workbook with a
		// project. Distinguish those from new, unbound collaborative sheets.
		bindings.set(sheet.sheetId, sheet.codeName?.toLowerCase() ?? '');
	}
	projectSheets.set(book, bindings);
	if (book.vba?.macroSheets && !macroSheets.has(book)) {
		const paths = new Set<string>();
		for (const sheet of book.sheets) {
			if (sheet.carriedSheet === 'macro' && sheet.partName) paths.add(sheet.partName);
		}
		macroSheets.set(book, paths);
	}
}

/** A removed sheet with new, unsaved module edits only exists in undo history. A
 * recovery file cannot carry those edits, so retain the last snapshot that could. */
export function hasDetachedVbaEdits(book: Workbook): boolean {
	const state = changes.get(book);
	return !!state && (state.detachedEdits || missingOriginals(book, state).length > 0);
}

/** Snapshot before any lazy imports and keep the guard through packaging and encryption. */
export async function withWorkbookBindings(
	book: Workbook,
	write: () => Promise<Uint8Array>,
	project?: VbaProjectModel,
): Promise<Uint8Array> {
	if (hasDetachedVbaEdits(book))
		throw new Error('Restore the worksheet with unsaved VBA changes before exporting.');
	const before = worksheetBindingKey(book);
	const source = book.source;
	const revision = project?.editRevision;
	const bytes = await write();
	if (project?.editRevision !== revision)
		throw new Error('The VBA project changed while writing the Excel package.');
	if (source !== book.source || before !== worksheetBindingKey(book) || hasDetachedVbaEdits(book))
		throw new Error('The worksheet bindings changed while writing the Excel package.');
	return bytes;
}

/** Replacing the original would leave an existing VBA document module without its sheet. */
export function hasDetachedSheetModule(book: Workbook): boolean {
	const workbookName = projectNames.get(book);
	if (workbookName && workbookName !== book.codeName?.toLowerCase()) return true;
	const state = changes.get(book);
	if (state) {
		if (state.detachedEdits) return true;
		const added = new Set(addedWorksheetModules(book).map((item) => item.name.toLowerCase()));
		// Writing a new sheet module strips an existing project signature. A
		// separate recovery copy is safe, but the signed source must survive.
		if (added.size && book.vba?.signed) return true;
		for (const key of state.allocated.keys())
			if (added.has(key) !== state.attached.has(key)) return true;
	}
	const paths = macroSheets.get(book);
	if (paths) {
		if (!paths.size) return true;
		const current = new Set(
			book.sheets.filter((s) => s.carriedSheet === 'macro').map((s) => s.partName),
		);
		for (const path of paths) if (!current.has(path)) return true;
	}
	const bindings = projectSheets.get(book);
	if (!bindings) return false;
	const hasProject = !!book.vba?.trusted || !!state;
	if (hasProject && (book.codeName?.toLowerCase() ?? '') !== (workbookName ?? '')) return true;
	const current = new Map<number, string>();
	const seen = new Set<string>();
	if (book.codeName) seen.add(book.codeName.toLowerCase());
	for (const sheet of book.sheets) {
		if (current.has(sheet.sheetId)) return true;
		if (hasProject && !sheet.carriedSheet && !bindings.has(sheet.sheetId)) {
			const added = state?.allocated.get(sheet.codeName?.toLowerCase() ?? '');
			if (!added || added.id !== sheet.sheetId) return true;
		}
		const name = sheet.codeName?.toLowerCase() ?? '';
		if (name && seen.has(name)) return true;
		if (name) seen.add(name);
		current.set(sheet.sheetId, name);
	}
	for (const [id, name] of bindings) {
		if ((name || hasProject) && current.get(id) !== name) return true;
	}
	return false;
}

/** Shared by the editor, the suite and automation before replacing a workbook. */
export function requiresMacroCopy(workbook: Workbook | undefined): boolean {
	const vba = workbook?.vba;
	return (
		!!workbook?.requiresMacroCopy ||
		(!!workbook && hasDetachedSheetModule(workbook)) ||
		hasUntrustedVbaProject(vba) ||
		!!vba?.suspicious ||
		(!!vba?.macroSheets && !vba.macroEnabled)
	);
}

function allocate(taken: Set<string>, id: number, prefix = 'Sheet'): string {
	let n = Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff ? id : 1;
	while (taken.has(`${prefix}${n}`.toLowerCase())) n++;
	taken.add(`${prefix}${n}`.toLowerCase());
	return `${prefix}${n}`;
}

function reservedNames(book: Workbook): Set<string> {
	const names = new Set(projectSheets.get(book)?.values());
	const state = changes.get(book);
	if (state) {
		for (const name of state.reserved) names.add(name);
		for (const name of state.allocated.keys()) names.add(name);
	}
	if (book.codeName) names.add(book.codeName.toLowerCase());
	for (const sheet of book.sheets) {
		if (sheet.codeName) names.add(sheet.codeName.toLowerCase());
	}
	return names;
}

/** Document modules are ordered workbook first. Allocate only missing names and use stable
 * sheet ids so a tab move never changes an existing module's identity. */
function planModules(book: Workbook, assign: boolean, charts: boolean): VbaDocumentModule[] {
	const names = reservedNames(book);
	let workbookName = book.codeName;
	if (!workbookName) {
		workbookName = 'ThisWorkbook';
		let suffix = 1;
		while (names.has(workbookName.toLowerCase())) workbookName = `ThisWorkbook${suffix++}`;
		if (assign) book.codeName = workbookName;
	}
	const sheetNames: VbaDocumentModule[] = [];
	for (const sheet of book.sheets) {
		const chart = sheet.carriedKind === 'chart';
		if (sheet.carriedSheet && !(chart && charts)) continue;
		const name = sheet.codeName || allocate(names, sheet.sheetId, chart ? 'Chart' : 'Sheet');
		if (assign) sheet.codeName = name;
		sheetNames.push(chart ? { name, kind: 'chart' } : name);
	}
	if (assign) {
		changes.delete(book);
		// An XLM-only workbook can already have tracked unnamed sheets. Its
		// first VBA project binds to the sheet list as it exists now.
		projectSheets.delete(book);
		rememberProjectSheets(book);
	}
	return [workbookName, ...sheetNames];
}

/** Each chart sheet uses its own Chart base, never the Worksheet base. */
export function workbookModulePlan(book: Workbook, assign = false): VbaDocumentModule[] {
	return planModules(book, assign, true);
}

/** Legacy name-only callers expect worksheet bases for every entry after the workbook. */
export function workbookDocumentModules(book: Workbook, assign = false): string[] {
	return planModules(book, assign, false).filter(
		(entry): entry is string => typeof entry === 'string',
	);
}

/** Commit a newly created project to the current sheets and their older undo states.
 * A sheet that was already deleted gets a separate blank module only if restored. */
export function bindNewProject(book: Workbook, snapshots: Iterable<Partial<Worksheet>>): void {
	workbookModulePlan(book, true);
	const names = new Map(book.sheets.map((sheet) => [sheet.sheetId, sheet.codeName]));
	const state = tracking(book);
	const reserved = reservedNames(book);
	for (const sheet of snapshots) {
		const id = sheet.sheetId;
		if (id === undefined || (sheet.carriedSheet && sheet.carriedKind !== 'chart')) continue;
		if (sheet.carriedKind === 'chart' && !names.has(id)) continue;
		let name = names.get(id);
		if (!names.has(id)) {
			name = allocate(reserved, id);
			state.allocated.set(name.toLowerCase(), { id, name });
			names.set(id, name);
		}
		if (name) sheet.codeName = name;
	}
}

/** A newly inserted or duplicated worksheet must not claim another sheet's module. */
export function assignNewCodeName(book: Workbook, sheet: Worksheet, original?: Worksheet): void {
	if (!sheet.codeName && !book.codeName && !book.vba?.trusted) return;
	const name = allocate(reservedNames(book), sheet.sheetId);
	sheet.codeName = name;
	if (!projectSheets.has(book) || (!book.vba?.trusted && !changes.has(book))) return;
	tracking(book).allocated.set(name.toLowerCase(), {
		id: sheet.sheetId,
		name,
		...(original?.codeName ? { copyFrom: original.codeName } : {}),
	});
}
