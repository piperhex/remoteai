/**
 * The view models a macro session hands the shared elements: the Macros dialog's list and the VBA
 * editor's project, built from the project model and the session's state. Pure functions.
 */
import type { VbaHostProduct, VbaProjectModel } from 'ooxml-core/vba';
import type { BasicVbaProject, VbaRunDiagnostic } from 'ooxml-core/vba/run';
import type { VbaTranslate, VbaUiStringKey } from '../strings/index';
import type {
	VbaDiagnosticEntry,
	VbaEditorGroup,
	VbaEditorProject,
	VbaMacrosModel,
	VbaProcedureEntry,
} from '../types';

/** What the session allows right now, and why not. */
export interface VbaSessionAbility {
	/** Running is allowed: content was enabled (or the code is the user's own). */
	readonly canRun: boolean;
	/** Editing is allowed: a readable, unlocked project (or none yet), in an editable document. */
	readonly canEdit: boolean;
	/** Why running is not allowed, translated. */
	readonly runReason?: string;
	/** Why editing is not allowed, translated. */
	readonly editReason?: string;
}

const DOCUMENT_GROUP: Readonly<Record<VbaHostProduct, VbaUiStringKey>> = {
	excel: 'groupObjectsExcel',
	word: 'groupObjectsWord',
	powerpoint: 'groupObjectsPowerPoint',
	visio: 'groupObjectsVisio',
};

/** The Macros dialog's model. */
export function macrosModel(
	project: VbaProjectModel | BasicVbaProject | null,
	ability: VbaSessionAbility,
	documentName: string,
): VbaMacrosModel {
	const macros = (project?.macros() ?? []).map((macro) => ({
		name: macro.name,
		qualifiedName: macro.qualifiedName,
		module: macro.module,
		...(macro.description ? { description: macro.description } : {}),
		...(macro.shortcut ? { shortcut: macro.shortcut } : {}),
		...(project?.module(macro.module)?.readOnly ? { readOnly: true } : {}),
	}));
	return {
		macros,
		scopes: [{ id: 'document', label: documentName }],
		scope: 'document',
		canRun: ability.canRun,
		canDebug: !!project && !('locked' in project && project.locked),
		canEdit: ability.canEdit,
		hasOptions: !!project && 'host' in project,
		hasShortcuts: !!project && 'host' in project && project.host === 'excel',
		...(ability.runReason ? { disabledReason: ability.runReason } : {}),
		...(ability.editReason ? { editDisabledReason: ability.editReason } : {}),
	};
}

/** The lines of a module's header (the editor shows the code after it). */
export const headerLines = (header: string): number => header.match(/\r\n|\r|\n/g)?.length ?? 0;

/** The procedure box entries of a module. */
function proceduresOf(
	project: VbaProjectModel | BasicVbaProject,
	module: string,
): VbaProcedureEntry[] {
	return project.procedures(module).map((procedure) => ({
		name: procedure.name,
		line: procedure.line,
		kind: procedure.kind,
		...(procedure.autoExec?.kind === 'document-event' ? { object: procedure.autoExec.object } : {}),
	}));
}

/** Compile problems of the last load, by module, in the editor's line numbers. */
export type VbaDiagnosticsByModule = ReadonlyMap<string, readonly VbaDiagnosticEntry[]>;

/** Maps a load's diagnostics (lines counted in the whole source) to the editor's lines. */
export function editorDiagnostics(
	diagnostics: readonly VbaRunDiagnostic[],
	headerOf: (module: string) => number,
): VbaDiagnosticsByModule {
	const byModule = new Map<string, VbaDiagnosticEntry[]>();
	for (const item of diagnostics) {
		const line = item.line - headerOf(item.module);
		if (line < 1) continue;
		const list = byModule.get(item.module.toLowerCase()) ?? [];
		list.push({ message: item.message, line, column: item.column, severity: item.severity });
		byModule.set(item.module.toLowerCase(), list);
	}
	return byModule;
}

/** The editor's project. A locked project lists nothing; without the right to edit it is read-only. */
export function editorProject(
	project: VbaProjectModel | BasicVbaProject | null,
	product: VbaHostProduct,
	ability: VbaSessionAbility,
	documentName: string,
	t: VbaTranslate,
	diagnostics: VbaDiagnosticsByModule = new Map(),
): VbaEditorProject {
	const groups: VbaEditorGroup[] = [
		{ kind: 'document', label: t(DOCUMENT_GROUP[product]) },
		{ kind: 'form', label: t('groupForms') },
		{ kind: 'standard', label: t('groupModules') },
		{ kind: 'class', label: t('groupClassModules') },
	];
	if (!project)
		return {
			name: 'VBAProject',
			document: documentName,
			groups,
			modules: [],
			...(ability.canEdit ? {} : { readOnly: true, readOnlyReason: ability.editReason ?? '' }),
		};
	if ('locked' in project && project.locked)
		return { name: project.name, document: documentName, groups, modules: [], locked: true };
	return {
		name: project.name,
		document: documentName,
		groups,
		canDebug: true,
		modules: project.modules().map((module) => ({
			id: module.name,
			name: module.name,
			kind: module.kind,
			source: module.code,
			...(module.readOnly ? { readOnly: true } : {}),
			procedures: proceduresOf(project, module.name),
			diagnostics: diagnostics.get(module.name.toLowerCase()) ?? [],
		})),
		...(ability.canEdit ? {} : { readOnly: true, readOnlyReason: ability.editReason ?? '' }),
	};
}
