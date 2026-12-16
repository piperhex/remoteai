import type { ZipLimits } from '../../opc/zip-limits';
import type { BasicModuleSelection } from '../basic-library';
import type { BasicDocumentKind } from '../basic-source';
import type { VbaProcedureInfo, VbaMacroInfo } from '../macros';
import type { VbaModuleInfo } from '../types';
import { basicVbaModule, detectedBasicModule, plainBasicModule } from './basic-module';
import type { VbaRunModule } from './protocol';
import type { VbaRunProgram } from './runner';
import { VbaProtocolError } from './wire';

export interface BasicVbaModuleInfo extends VbaModuleInfo {
	readonly library: string;
	readonly dialect: 'basic' | 'vba';
	readonly kind: 'standard';
	readonly readOnly: true;
}

/** Selected modules only. Original source for display, adapted source for
 * execution. No editor mutation, save, event registration or trust state. */
export interface BasicVbaProject {
	readonly name: string;
	readonly projectName?: string;
	modules(): readonly BasicVbaModuleInfo[];
	module(name: string): BasicVbaModuleInfo | undefined;
	procedures(name: string): readonly VbaProcedureInfo[];
	macros(): readonly VbaMacroInfo[];
	runnableModules(): readonly VbaRunModule[];
}

/** Read local library and module names without inflating any module source. */
export async function listOpenDocumentBasicModules(
	input: Uint8Array | ArrayBuffer,
	kind: BasicDocumentKind,
	limits: ZipLimits = {},
): Promise<readonly Required<BasicModuleSelection>[]> {
	const { listBasicLibraries } = await import('../basic-library');
	const { openBasicPackage } = await import('../basic-source');
	const { zip, type } = await openBasicPackage(input, kind, limits);
	return listBasicLibraries(zip, type);
}

type SelectedModule = BasicModuleSelection & { readonly dialect?: 'basic' };

async function selectedModules(
	input: Uint8Array | ArrayBuffer,
	kind: BasicDocumentKind,
	selection: readonly SelectedModule[],
	limits: ZipLimits,
	infer: boolean,
) {
	const { groupBasicModules, readBasicLibraries } = await import('../basic-library');
	const { openBasicPackage } = await import('../basic-source');
	const groups = groupBasicModules(selection);
	const plain = new Set<string>();
	for (const entry of selection) {
		if (entry.dialect === 'basic') plain.add(entry.name);
		else if (entry.dialect !== undefined) throw new VbaProtocolError('Unknown Basic dialect.');
	}

	const names = new Set<string>();
	for (const [library, modules] of groups) {
		if (library.length > 255)
			throw new VbaProtocolError('Expected a Basic library name of at most 255 characters.');
		for (const name of modules) {
			if (name.length > 255 || names.has(name.toLowerCase()))
				throw new VbaProtocolError('Expected unique Basic module names of at most 255 characters.');
			names.add(name.toLowerCase());
		}
	}
	const { zip, type } = await openBasicPackage(input, kind, limits);
	const libraries = await readBasicLibraries(zip, type, groups);
	const modules: (VbaRunModule & { readonly basicLibrary: string })[] = [];
	const original = new Map<string, string>();
	for (const [basicLibrary, sources] of libraries)
		for (const [name, source] of sources) {
			const adapt = infer
				? detectedBasicModule
				: plain.has(name)
					? plainBasicModule
					: basicVbaModule;
			modules.push(Object.freeze({ ...adapt(name, source), basicLibrary }));
			if (infer) original.set(name, source);
		}
	const library = libraries.keys().next().value;
	return {
		original,
		modules: Object.freeze(modules),
		...(library && libraries.size === 1 ? { projectName: library } : {}),
	};
}

/**
 * Prepare selected VBA-compatible or explicitly marked plain Basic modules from an unsigned OpenDocument.
 * Libraries share one project namespace. Calls may use Library.Module.Procedure.
 * Does not grant trust, load a Worker, follow event bindings or execute code.
 */
export async function readBasicVbaProject(
	input: Uint8Array | ArrayBuffer,
	kind: BasicDocumentKind,
	selection: readonly SelectedModule[],
	limits: ZipLimits = {},
): Promise<Pick<VbaRunProgram, 'modules' | 'projectName'>> {
	const { modules, projectName } = await selectedModules(input, kind, selection, limits, false);
	return projectName ? { modules, projectName } : { modules };
}

/** Infer the dialect only for selected sources, then enumerate procedures
 * through the same bounded language front end as the VBA project model.
 * Does not instantiate an interpreter or start a Worker. */
export async function inspectBasicVbaProject(
	input: Uint8Array | ArrayBuffer,
	kind: BasicDocumentKind,
	selection: readonly BasicModuleSelection[],
	limits: ZipLimits = {},
): Promise<BasicVbaProject> {
	const { modules, projectName, original } = await selectedModules(
		input,
		kind,
		selection,
		limits,
		true,
	);
	const { listVbaProcedures, macrosOf } = await import('../macros');
	const host = kind === 'spreadsheet' ? 'excel' : kind === 'text' ? 'word' : 'powerpoint';
	const procedures = new Map<string, readonly VbaProcedureInfo[]>();
	const macros: VbaMacroInfo[] = [];
	const infos = modules.map((module): BasicVbaModuleInfo => {
		const { name } = module;
		const entries = listVbaProcedures(
			module.source,
			{ name, kind: 'standard', basic: module.dialect === 'basic' },
			host,
		);
		for (const entry of entries) {
			if (entry.autoExec) Object.freeze(entry.autoExec);
			Object.freeze(entry);
		}
		procedures.set(name.toLowerCase(), Object.freeze(entries));
		for (const macro of macrosOf(name, entries)) macros.push(Object.freeze(macro));
		return Object.freeze({
			name,
			library: module.basicLibrary,
			dialect: module.dialect ?? 'vba',
			kind: 'standard',
			code: original.get(name)!,
			attributes: Object.freeze([]),
			readOnly: true,
		});
	});
	Object.freeze(macros);
	Object.freeze(infos);
	return Object.freeze({
		name: projectName ?? 'Basic',
		...(projectName ? { projectName } : {}),
		modules: () => infos,
		module: (name: string) => infos.find((info) => info.name.toLowerCase() === name.toLowerCase()),
		procedures: (name: string) => procedures.get(name.toLowerCase()) ?? [],
		macros: () => macros,
		runnableModules: () => modules,
	});
}
