import {
	createVbaModule,
	VBA_DOCUMENT_BASES,
	type VbaModule,
	type VbaProject,
} from '@christophervr/ole2/vba';
import { VbaModelError } from './errors';
import type { VbaModelLimits } from './limits';
import { checkVbaModuleName, vbaNameProblemMessage } from './names';
import {
	checkModuleSource,
	codecError,
	moduleNameScope,
	requireEditableSource,
} from './project-state';
import { splitVbaModuleSource } from './source';

/** Only worksheets created by the current editing session. Never infer a removal from
 * a missing name in the loaded package, which may have opaque sheet types. */
export interface VbaWorksheetModule {
	readonly name: string;
	readonly copyFrom?: string;
	/** A removed intermediate sheet in a chain of copies. Never emit its module. */
	readonly parked?: boolean;
}

function worksheetHeader(source: VbaModule) {
	const { attributes, header, code } = splitVbaModuleSource(source.source);
	const base = attributes.find((attr) => attr.name.toLowerCase() === 'vb_base');
	const names = attributes.filter((attr) => attr.name.toLowerCase() === 'vb_name');
	if (
		source.kind !== 'document' ||
		source.readOnly ||
		base?.value.toLowerCase() !== VBA_DOCUMENT_BASES.excelWorksheet.toLowerCase() ||
		names.length !== 1 ||
		names[0]!.value.toLowerCase() !== source.name.toLowerCase() ||
		attributes.filter((attr) => attr.name.toLowerCase() === 'vb_base').length !== 1
	)
		return undefined;
	return { header, code, base: base.value };
}

function duplicate(source: VbaModule, name: string, codePage: number): VbaModule {
	const parsed = worksheetHeader(source);
	if (!parsed)
		throw new VbaModelError('unsupported-module', 'This module cannot be copied as a worksheet.');
	const { header, code, base } = parsed;
	try {
		requireEditableSource(source, codePage);
	} catch (error) {
		throw codecError(error);
	}
	// Keep the exact header, procedure attributes, and code of the source. Give the copy a
	// new stream and identity. Explicit references in its code still mean the original sheet.
	const copy = createVbaModule({ kind: 'document', name, base });
	copy.source =
		header.replace(/^(\ufeff?[ \t]*Attribute[ \t]+VB_Name[ \t]*=[ \t]*)[^\r\n]*/im, `$1"${name}"`) +
		code;
	copy.private = source.private;
	copy.docString = source.docString;
	copy.helpContext = source.helpContext;
	if (source.documentTypeLibVersion !== undefined)
		copy.documentTypeLibVersion = source.documentTypeLibVersion;
	return copy;
}

/** Park new modules on undo. Redo restores their actual source, even if the original has
 * since been edited. Loaded modules never enter this set and cannot be removed here. */
export class WorksheetModules {
	readonly #created = new Map<string, VbaModule>();
	readonly #edited = new Set<VbaModule>();
	readonly #editedOriginals = new Set<string>();
	#active = new Set<VbaModule>();

	get changed(): boolean {
		return this.#active.size > 0;
	}

	/** Redo can bring these modules back. Keep their names out of the project explorer's
	 * insert and rename choices while their sheets are absent. */
	*parkedNames(): IterableIterator<string> {
		for (const module of this.#created.values()) if (!this.#active.has(module)) yield module.name;
	}

	edited(module: VbaModule): void {
		if (this.#active.has(module)) this.#edited.add(module);
		else if (module.kind === 'document' && worksheetHeader(module))
			this.#editedOriginals.add(module.name);
	}

	editedOriginals(): readonly string[] {
		return [...this.#editedOriginals];
	}

	get detachedEdits(): boolean {
		for (const module of this.#edited) if (!this.#active.has(module)) return true;
		return false;
	}

	detachedNames(): string[] {
		return [...this.#edited]
			.filter((module) => !this.#active.has(module))
			.map((module) => module.name);
	}

	sync(
		project: VbaProject,
		limits: VbaModelLimits,
		sheets: readonly VbaWorksheetModule[],
	): boolean {
		if (!sheets.length && !this.#active.size) return false;
		const original = project.modules.filter((module) => !this.#active.has(module));
		const pending = { ...project, modules: [...original] };
		const next = new Set<VbaModule>();
		const known = new Map(this.#created);
		const available = new Map(original.map((module) => [module.name.toLowerCase(), module]));
		let total = 0;
		for (const module of original) total += module.source.length;
		for (const module of known.values()) total += module.source.length;
		for (const { name, copyFrom, parked } of sheets) {
			const problem = checkVbaModuleName(name, moduleNameScope(pending, 'excel'));
			if (problem) throw new VbaModelError('invalid-name', vbaNameProblemMessage(problem));
			const key = name.toLowerCase();
			let module = known.get(key);
			if (!module) {
				if (original.length + known.size >= limits.maxModules)
					throw new VbaModelError('limit-exceeded', 'The worksheet module limit was reached.');
				if (copyFrom !== undefined) {
					const source = available.get(copyFrom.toLowerCase()) ?? known.get(copyFrom.toLowerCase());
					if (!source)
						throw new VbaModelError('unknown-module', 'The original worksheet module is missing.');
					module = duplicate(source, name, project.info.codePage);
				} else {
					module = createVbaModule({
						kind: 'document',
						name,
						base: VBA_DOCUMENT_BASES.excelWorksheet,
					});
				}
				total += module.source.length;
				if (total > limits.maxTotalChars)
					throw new VbaModelError(
						'limit-exceeded',
						'The worksheet modules exceed the project limit.',
					);
				known.set(key, module);
			}
			if (!this.#active.has(module)) checkModuleSource(pending, limits, module.source, undefined);
			pending.modules.push(module);
			if (!parked) next.add(module);
		}
		if (next.size === this.#active.size && [...next].every((module) => this.#active.has(module)))
			return false;
		if (
			pending.modules.length > limits.maxModules ||
			pending.modules.reduce((n, module) => n + module.source.length, 0) > limits.maxTotalChars
		)
			throw new VbaModelError('limit-exceeded', 'The worksheet modules exceed the project limit.');
		project.modules = [...original, ...next];
		this.#active = next;
		for (const [key, module] of known) this.#created.set(key, module);
		return true;
	}
}
