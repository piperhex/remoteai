/**
 * `VbaProjectModel`: one VBA project read from a package (or created for one), its modules,
 * references, protection and signatures, the procedures and macros of its code, and the edits the
 * VBA editor makes (add, rename, remove a module; replace a module's code), checked against VBA's
 * naming rules and the model's limits. `toBytes` writes the project back as `vbaProject.bin`:
 * unchanged, the bytes as read; changed, with a version-independent `_VBA_PROJECT` so Office
 * compiles the source again.
 *
 * A locked project (locked for viewing or password protected) shows no module and takes no edit;
 * its macros are still listed and its source still runs, as in Office.
 */
import {
	createVbaModule,
	removeVbaModule,
	renameVbaModule,
	readVbaUserForm,
	writeVbaProject,
	type VbaModule as CodecModule,
	type VbaProject as CodecProject,
} from '@christophervr/ole2/vba';
import { VbaModelError } from './errors';
import { requireDesignerRename, requireProjectContents } from './project-preservation';
import {
	ProcedureHistory,
	VbaProcedureAttributes,
	type ExcelMacroOptions,
	type ProcedureEdit,
} from './excel-options';
import type { VbaModelLimits } from './limits';
import { listVbaProcedures, macrosOf, type VbaMacroInfo, type VbaProcedureInfo } from './macros';
import {
	checkVbaModuleName,
	nextVbaModuleName,
	vbaNameProblemMessage,
	type VbaNameProblem,
} from './names';
import {
	MODULE_KIND,
	checkModuleSource,
	codecError,
	matchesProjectSource,
	moduleNameScope,
	provideProjectModel,
	recordStandardModule,
	referenceInfo,
	sourceModuleRenames,
	type VbaProjectState,
} from './project-state';
import {
	joinVbaModuleSource,
	namesVbaModule,
	normalizeVbaCode,
	splitVbaModuleSource,
} from './source';
import { WorksheetModules, type VbaWorksheetModule } from './worksheet-modules';
import type {
	VbaHostProduct,
	VbaModuleInfo,
	VbaProtectionInfo,
	VbaReadDiagnostic,
	VbaReferenceInfo,
	VbaRunnableModule,
	VbaSignatureInfo,
	VbaUserFormDesign,
} from './types';

/** What the model remembers of a module's source between edits. */
interface Parsed {
	readonly source: string;
	readonly info: VbaModuleInfo;
	readonly attributes: VbaProcedureAttributes;
	procedures?: VbaProcedureInfo[];
}

export class VbaProjectModel {
	static {
		provideProjectModel((state) => new VbaProjectModel(state));
	}

	/** The application the project belongs to. */
	readonly host: VbaHostProduct;
	/** The signatures the package relates; a changed project is saved without them. */
	readonly signature: VbaSignatureInfo;
	readonly #project: CodecProject;
	readonly #limits: VbaModelLimits;
	readonly #parsed = new Map<CodecModule, Parsed>();
	readonly #history = new WeakMap<CodecModule, ProcedureHistory>();
	readonly #worksheets = new WorksheetModules();
	#changed: boolean;
	#editRevision = 0;

	/** Changes on every successful edit, even if the project was already dirty. */
	get editRevision(): number {
		return this.#editRevision;
	}

	private constructor(state: VbaProjectState) {
		this.#project = state.project;
		this.host = state.host;
		this.signature = state.signature;
		this.#limits = state.limits;
		this.#changed = state.created;
	}

	/** The project's name (`VBAProject`, `Project` in Word). */
	get name(): string {
		return this.#project.info.name;
	}

	/** The code page module source is stored in (1252 for Western European). */
	get codePage(): number {
		return this.#project.info.codePage;
	}

	/** Locked for viewing or password protected: no module is shown and no edit is taken. */
	get locked(): boolean {
		return this.#project.protection.locked;
	}

	get protection(): VbaProtectionInfo {
		const { locked, passwordProtected, visible } = this.#project.protection;
		return {
			locked,
			...(passwordProtected === undefined ? {} : { passwordProtected }),
			...(visible === undefined ? {} : { visible }),
		};
	}

	/** True once an edit changed the project (or it was created): a save must write it. */
	get changed(): boolean {
		return this.#changed || this.#worksheets.changed;
	}

	/** A save of the change drops the project's signatures (Office cannot re-sign it here). */
	get signaturesWillBeRemoved(): boolean {
		return this.changed && this.signature.signed;
	}

	/** Synchronise sheets added by the editor, retaining the originals and undoable source. */
	syncWorksheetModules(sheets: readonly VbaWorksheetModule[]): boolean {
		this.#editable();
		if (this.host !== 'excel')
			throw new VbaModelError('unsupported-module', 'Worksheet modules require an Excel project.');
		const changed = this.#worksheets.sync(this.#project, this.#limits, sheets);
		if (changed) this.#editRevision++;
		return changed;
	}

	get hasDetachedWorksheetEdits(): boolean {
		return this.#worksheets.detachedEdits;
	}

	/** The names are sufficient for a host to reattach the original modules.
	 * Never recreate a module from just the code shown in the editor. */
	detachedWorksheetNames(): readonly string[] {
		return this.#worksheets.detachedNames();
	}

	/** Original modules stay in the project even when a tab is deleted. The workbook
	 * owns the mapping from these worksheet-only identities to stable sheet IDs. */
	editedOriginalWorksheetNames(): readonly string[] {
		return this.host === 'excel' ? this.#worksheets.editedOriginals() : [];
	}

	references(): readonly VbaReferenceInfo[] {
		return this.#project.references.map(referenceInfo);
	}

	/** Irregularities the codec met while reading (empty for a created project). */
	diagnostics(): readonly VbaReadDiagnostic[] {
		return (this.#project.report?.diagnostics ?? []).map((message) => ({ message }));
	}

	/** The modules in project order; none for a locked project. */
	modules(): readonly VbaModuleInfo[] {
		return this.locked ? [] : this.#project.modules.map((module) => this.#parse(module).info);
	}

	/** The module named `name` (any case); undefined when there is none or the project is locked. */
	module(name: string): VbaModuleInfo | undefined {
		if (this.locked) return undefined;
		const module = this.#find(name);
		return module && this.#parse(module).info;
	}

	/** An inert snapshot of a supported Office form. A locked project,
	 * incomplete storage or unsupported control yields no design. */
	userForm(name: string): VbaUserFormDesign | undefined {
		return readVbaUserForm(this.#project, name);
	}

	/** The procedures of one module's code, for the code pane's procedure box. */
	procedures(name: string): readonly VbaProcedureInfo[] {
		if (this.locked) return [];
		const module = this.#find(name);
		return module ? this.#procedures(module) : [];
	}

	/** Local callback names in the package's project, mapped to the same
	 * procedure after a module rename. Ribbon callbacks may take parameters. */
	qualifiedProcedureRenames(current: Uint8Array): ReadonlyMap<string, string> {
		const changes = new Map<string, string>();
		if (this.locked) return changes;
		for (const [before, after] of sourceModuleRenames(this, current)) {
			const seen = new Set<string>();
			for (const proc of this.procedures(after)) {
				const key = `${before}.${proc.name}`.toLowerCase();
				if (
					!seen.has(key) &&
					proc.scope === 'Public' &&
					(proc.kind === 'Sub' || proc.kind === 'Function')
				)
					changes.set(key, `${after}.${proc.name}`);
				else changes.delete(key);
				seen.add(key);
			}
		}
		return changes;
	}

	/** What the host's Macros dialog lists, locked projects included (as in Office). */
	macros(): readonly VbaMacroInfo[] {
		return this.#project.modules.flatMap((module) => {
			const { attributes } = this.#parse(module);
			return macrosOf(module.name, this.#procedures(module), (line) => {
				const options = attributes.optionsAt(line);
				if (this.host === 'excel') return options;
				return options.description ? { description: options.description } : {};
			});
		});
	}

	/** Edit one unambiguous macro. Shortcut attributes are specific to Excel. */
	setMacroOptions(qualifiedName: string, options: ExcelMacroOptions): void {
		this.#editable();
		const key = qualifiedName.toLowerCase();
		const macros = this.macros();
		const matches = macros.filter((macro) => macro.qualifiedName.toLowerCase() === key);
		const entry = matches[0];
		if (matches.length !== 1 || !entry)
			throw new VbaModelError('invalid-argument', 'Select one macro to edit.');
		if (this.host !== 'excel' && options.shortcut !== undefined)
			throw new VbaModelError('invalid-argument', 'Only Excel macros can store a shortcut here.');
		const module = this.#writable(entry.module);
		if ((options.description?.length ?? 0) > this.#limits.maxModuleChars)
			throw new VbaModelError('limit-exceeded', 'The description exceeds the module limit.');
		if (
			options.shortcut &&
			options.shortcut !== entry.shortcut &&
			macros.some((other) => other.shortcut === options.shortcut)
		)
			throw new VbaModelError('invalid-argument', 'Another macro already uses this shortcut.');
		const sub = this.#procedures(module).find((p) => p.isMacro && p.name === entry.procedure)!;
		const { header, code } = splitVbaModuleSource(module.source);
		const body = this.#parse(module).attributes.withOptions(code, sub.line, sub.name, options);
		this.#replace(module, joinVbaModuleSource(header, body));
	}

	/** The procedures that would run without a click once macros are enabled (the trust bar). */
	autoExecProcedures(): readonly { module: string; procedure: VbaProcedureInfo }[] {
		return this.#project.modules.flatMap((module) =>
			this.#procedures(module)
				.filter((procedure) => procedure.autoExec)
				.map((procedure) => ({ module: module.name, procedure })),
		);
	}

	/** Compile the visible code with its module header, keeping editor line numbers aligned. */
	runnableModules(): readonly VbaRunnableModule[] {
		return this.#project.modules.map((module) => ({
			name: module.name,
			kind: MODULE_KIND[module.kind],
			source: joinVbaModuleSource(
				splitVbaModuleSource(module.source).header,
				this.#parse(module).info.code,
			),
		}));
	}

	/** The first problem with `name` as a new name of a module (`except` being renamed). */
	checkModuleName(name: string, except?: string): VbaNameProblem | undefined {
		return checkVbaModuleName(name, this.#nameScope(except));
	}

	/** Adds a standard or class module (named `Module1`, `Class1`, ... unless `name` is given). */
	addModule(
		kind: 'standard' | 'class',
		options: { name?: string; code?: string } = {},
	): VbaModuleInfo {
		this.#editable();
		if (kind !== 'standard' && kind !== 'class')
			throw new VbaModelError(
				'unsupported-module',
				'Only standard and class modules can be added here; forms and document modules cannot.',
			);
		if (this.#project.modules.length >= this.#limits.maxModules)
			throw new VbaModelError(
				'limit-exceeded',
				`A project holds at most ${this.#limits.maxModules} modules.`,
			);
		const scope = this.#nameScope();
		const name = options.name ?? nextVbaModuleName(kind === 'standard' ? 'Module' : 'Class', scope);
		this.#checkName(name);
		const code = options.code ?? '';
		this.#checkCode(code);
		const module = createVbaModule({
			kind: kind === 'standard' ? 'procedural' : 'class',
			name,
			code,
		});
		this.#checkSource(module.source, undefined);
		this.#project.modules.push(module);
		if (module.kind === 'procedural') recordStandardModule(this, undefined, module.name);
		this.#changed = true;
		this.#editRevision++;
		return this.#parse(module).info;
	}

	/** Renames a standard, class or form module. */
	renameModule(name: string, newName: string): VbaModuleInfo {
		this.#editable();
		const module = this.#writable(name);
		if (module.kind === 'document')
			throw new VbaModelError(
				'unsupported-module',
				'A document module takes its name from its sheet or document, so it is not renamed here.',
			);
		if (module.name === newName) return this.#parse(module).info;
		this.#checkName(newName, module.name);
		// The codec renames a designer's storage and workspace entry too. Stage the metadata
		// separately so a code-page or size rejection never leaves half a rename in memory.
		const pending = {
			...this.#project,
			modules: this.#project.modules.map((item) => (item === module ? { ...item } : item)),
			workspace: [...this.#project.workspace],
			preserved: this.#project.preserved.map((entry) => ({ ...entry, path: [...entry.path] })),
		};
		let renamed: CodecModule;
		try {
			renamed = renameVbaModule(pending, module.name, newName);
			if (module.kind === 'designer')
				requireDesignerRename(this.#project, pending, module, renamed);
		} catch (error) {
			throw codecError(error);
		}
		this.#checkSource(renamed.source, module);
		this.#project.modules = pending.modules;
		this.#project.workspace = pending.workspace;
		this.#project.preserved = pending.preserved;
		if (module.kind === 'procedural') recordStandardModule(this, module.name, renamed.name);
		const history = this.#history.get(module);
		if (history) this.#history.set(renamed, history);
		this.#parsed.delete(module);
		this.#changed = true;
		this.#editRevision++;
		return this.#parse(renamed).info;
	}

	/** Removes a standard, class or form module (a form with its designer storage). */
	removeModule(name: string): void {
		this.#editable();
		const module = this.#writable(name);
		if (module.kind === 'document')
			throw new VbaModelError('unsupported-module', 'A document module cannot be removed.');
		try {
			removeVbaModule(this.#project, module.name);
		} catch (error) {
			throw codecError(error);
		}
		if (module.kind === 'procedural') recordStandardModule(this, module.name);
		this.#parsed.delete(module);
		this.#changed = true;
		this.#editRevision++;
	}

	/** Replaces the code of a module (the header attributes are kept). */
	setModuleCode(name: string, code: string, edit?: ProcedureEdit): VbaModuleInfo {
		this.#editable();
		const module = this.#writable(name);
		this.#checkCode(code);
		const parsed = this.#parse(module);
		const normalized = normalizeVbaCode(code);
		if (normalized === normalizeVbaCode(parsed.info.code)) return parsed.info;
		const history = this.#history.get(module) ?? new ProcedureHistory();
		this.#history.set(module, history);
		const body = parsed.attributes.withCode(normalized, this.#limits.maxModuleChars, history, edit);
		return this.#replace(
			module,
			joinVbaModuleSource(splitVbaModuleSource(module.source).header, body),
		);
	}

	#replace(module: CodecModule, source: string): VbaModuleInfo {
		if (source === module.source) return this.#parse(module).info;
		this.#checkSource(source, module);
		module.source = source;
		if (this.host === 'excel') this.#worksheets.edited(module);
		this.#parsed.delete(module);
		this.#changed = true;
		this.#editRevision++;
		return this.#parse(module).info;
	}

	/** A binary workbook copy keeps the original document modules and host bindings.
	 * No new projects, parked edits or invalidated signature can be represented here. */
	binaryWorkbookReplacement(current: Uint8Array): Uint8Array {
		return this.binaryProjectReplacement('excel', current);
	}

	/** A converted package must still be bound to this binary source. */
	binaryProjectReplacement(host: 'word' | 'excel', current: Uint8Array): Uint8Array {
		if (
			this.host !== host ||
			this.locked ||
			this.signature.signed ||
			this.#worksheets.changed ||
			this.hasDetachedWorksheetEdits ||
			!matchesProjectSource(this, current)
		)
			throw new VbaModelError(
				'invalid-argument',
				'The binary Office file cannot accept this VBA project.',
			);
		return this.changed ? this.toBytes() : new Uint8Array(current);
	}

	/** The project as `vbaProject.bin` bytes. */
	toBytes(): Uint8Array {
		if (this.hasDetachedWorksheetEdits)
			throw new VbaModelError(
				'unsupported-module',
				'Restore the worksheet with unsaved VBA changes before exporting.',
			);
		try {
			const bytes = writeVbaProject(this.#project);
			if (this.changed) requireProjectContents(this.#project, bytes, this.#limits);
			return bytes;
		} catch (error) {
			throw codecError(error);
		}
	}

	#find(name: string): CodecModule | undefined {
		const key = name.toLowerCase();
		return this.#project.modules.find((module) => module.name.toLowerCase() === key);
	}

	#writable(name: string): CodecModule {
		const module = this.#find(name);
		if (!module) throw new VbaModelError('unknown-module', `There is no module named ${name}.`);
		if (module.readOnly)
			throw new VbaModelError('read-only-module', `The module ${module.name} is read-only.`);
		return module;
	}

	#parse(module: CodecModule): Parsed {
		const cached = this.#parsed.get(module);
		if (cached && cached.source === module.source) return cached;
		const { attributes, code } = splitVbaModuleSource(module.source);
		const hidden = new VbaProcedureAttributes(code);
		const parsed: Parsed = {
			source: module.source,
			attributes: hidden,
			info: {
				name: module.name,
				kind: MODULE_KIND[module.kind],
				code: hidden.code,
				attributes,
				readOnly: module.readOnly,
			},
		};
		this.#parsed.set(module, parsed);
		return parsed;
	}

	#procedures(module: CodecModule): VbaProcedureInfo[] {
		const parsed = this.#parse(module);
		parsed.procedures ??= listVbaProcedures(parsed.info.code, parsed.info, this.host);
		return parsed.procedures;
	}

	#editable(): void {
		if (this.locked)
			throw new VbaModelError('locked', 'The VBA project is locked, so it cannot be changed.');
	}

	#nameScope(except?: string) {
		const scope = moduleNameScope(this.#project, this.host, except);
		return { ...scope, modules: [...(scope.modules ?? []), ...this.#worksheets.parkedNames()] };
	}

	#checkName(name: string, except?: string): void {
		const problem = this.checkModuleName(name, except);
		if (problem) throw new VbaModelError('invalid-name', vbaNameProblemMessage(problem));
	}

	#checkCode(code: unknown): asserts code is string {
		if (typeof code !== 'string')
			throw new VbaModelError('invalid-argument', 'Module code must be text.');
		if (code.length > this.#limits.maxModuleChars)
			throw new VbaModelError(
				'limit-exceeded',
				`A module holds at most ${this.#limits.maxModuleChars} characters.`,
			);
		if (namesVbaModule(code))
			throw new VbaModelError(
				'invalid-code',
				'Code cannot set the module name (Attribute VB_Name); rename the module instead.',
			);
	}

	#checkSource(source: string, replacing: CodecModule | undefined): void {
		checkModuleSource(this.#project, this.#limits, source, replacing);
	}
}
