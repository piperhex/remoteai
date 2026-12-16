import {
	createVbaProjectModel,
	highlightVbaCode,
	preparePresentationProject,
	readVbaProject,
	saveVbaProject,
	splitVbaModuleSource,
	type ReadVbaProjectOptions,
	type SaveVbaProjectResult,
	type VbaHostProduct,
	type VbaDocumentModule,
	type VbaProjectModel,
	type VbaProjectRead,
	type BasicDocumentKind,
	type VbaWorksheetModule,
} from 'ooxml-core/vba';
import type {
	VbaOfficeHost,
	VbaRunResult,
	VbaWorkerChannel,
	VbaWorkbookEvent,
	VbaWorksheetEvent,
} from 'ooxml-core/vba/run';
import { alertDialog, confirmDialog } from '../../controls';
import {
	isVbaMacroName,
	registerVbaElements,
	VBA_EDITOR_EVENTS,
	VBA_MACROS_EVENTS,
	VBA_TRUST_EVENTS,
	vbaTranslator,
	vbaUiStrings,
	type OfficeUiVbaEditor,
	type OfficeUiVbaMacrosDialog,
	type OfficeUiVbaTrustBar,
	type VbaMacrosEventDetail,
} from '../index';
import { appendSub, removeSub } from './edits';
import { openActions, trustModelOf } from './policy';
import { VbaRunBridge } from './run';
import { BasicSelection, type BasicBytes } from './basic';
import {
	editorDiagnostics,
	editorProject,
	headerLines,
	macrosModel,
	type VbaDiagnosticsByModule,
	type VbaSessionAbility,
} from './views';

export interface VbaDocumentSessionOptions {
	readonly product: VbaHostProduct;
	readonly appName: string;
	readonly dialogs: HTMLElement | ShadowRoot;
	readonly notices: HTMLElement;
	readonly fileName: () => string;
	readonly locale: () => string;
	readonly readOnly: () => boolean;
	readonly onChange: () => void;
	readonly onNotice: (text: string) => void;
	readonly documentModules?: () => readonly VbaDocumentModule[];
	readonly worksheetModules?: () => readonly VbaWorksheetModule[];
	readonly onWorksheetModules?: (
		names: readonly string[],
		detached: boolean,
		missing?: readonly string[],
		editedOriginals?: readonly string[],
	) => void;
	/** Commit provisional document identities only after the first edit succeeded. */
	readonly onProjectCreated?: () => void;
	/** Stage host references before renaming. The returned commit runs only on success. */
	readonly prepareModuleRename?: (
		module: string,
		name: string,
		procedures: readonly string[],
	) => (() => void) | undefined;
	readonly startWorker?: () => VbaWorkerChannel | Promise<VbaWorkerChannel>;
	readonly officeHost?: (
		signal: AbortSignal,
		basic?: boolean,
	) => VbaOfficeHost | Promise<VbaOfficeHost>;
}

/** Owns VBA edits and consent for exactly one open document. */
export class VbaDocumentSession {
	readonly #runner: VbaRunBridge;
	readonly #events = new AbortController();
	#read: VbaProjectRead = { status: 'none' };
	#enabled = false;
	#basic: BasicSelection | undefined;
	#disposed = false;
	#busy = false;
	#idle: Promise<void> = Promise.resolve();
	#opening = false;
	#allowMacroSave = false;
	#worksheetError: string | undefined;
	#sheetActions: VbaWorksheetEvent[] = [];
	#revision = 0;
	#diagnostics: VbaDiagnosticsByModule = new Map();
	readonly #trustBars = new Map<HTMLElement, OfficeUiVbaTrustBar>();
	#macros?: OfficeUiVbaMacrosDialog;
	#editor?: OfficeUiVbaEditor;

	constructor(private readonly options: VbaDocumentSessionOptions) {
		registerVbaElements(options.dialogs.ownerDocument.defaultView?.customElements);
		this.#runner = new VbaRunBridge({
			product: options.product,
			appName: options.appName,
			dialogHost: () => options.dialogs,
			locale: options.locale,
			debug: (text) => this.#editor?.appendImmediate(text),
			onPause: (data, signal) => {
				const editor = this.#editor;
				if (this.#disposed || !this.#enabled || this.#project?.locked || !editor?.isConnected)
					return 'stop';
				return editor.debug.hold(data, signal);
			},
			runForm: async (modal, run) => {
				const revision = this.#revision;
				if (this.#disposed || !this.#enabled) return;
				if (modal) {
					// A modal form continues the pending run and shares its limits.
					try {
						await run();
					} catch (error) {
						this.#notifyError(error);
					}
					return;
				}
				while (this.#busy && !this.#disposed && this.#revision === revision) await this.#idle;
				if (this.#revision === revision) await this.#execute(run);
			},
			...(options.startWorker ? { start: options.startWorker } : {}),
			...(options.officeHost ? { officeHost: options.officeHost } : {}),
		});
	}

	load(bytes: Uint8Array | ArrayBuffer, options?: ReadVbaProjectOptions): Promise<void> {
		return this.loadResult(() => readVbaProject(bytes, options));
	}

	async loadResult(readProject: () => Promise<VbaProjectRead>): Promise<void> {
		this.#editor?.debug.reset();
		this.#basic?.dispose();
		this.#basic = undefined;
		this.#opening = true;
		this.#enabled = false;
		this.#allowMacroSave = false;
		this.#worksheetError = undefined;
		this.#read = { status: 'none' };
		this.#clearTrust();
		this.#runner.dispose();
		const revision = ++this.#revision;
		try {
			const read = await readProject();
			if (this.#disposed || revision !== this.#revision) return;
			if (read.status === 'ok' && read.project.host !== this.options.product) {
				this.block();
				return;
			}
			this.#read = read;
			this.#showTrust();
		} finally {
			if (revision === this.#revision) {
				this.#opening = false;
				this.syncWorksheets();
				this.refresh();
			}
		}
	}

	get #project(): VbaProjectModel | null {
		return this.#read.status === 'ok' ? this.#read.project : null;
	}

	get #runnable() {
		return this.#basic?.project ?? this.#project;
	}

	/** ProductVba creates a fresh session for an imported OpenDocument. */
	bindBasic(kind: BasicDocumentKind, source: BasicBytes) {
		if (this.#disposed || this.#opening || this.#read.status !== 'none' || this.#basic) return;
		const expected = kind === 'spreadsheet' ? 'excel' : kind === 'text' ? 'word' : 'powerpoint';
		if (this.options.product !== expected) return this.block();
		this.#basic = new BasicSelection(kind, source);
	}

	async chooseBasicCopy() {
		if (this.#disposed || this.#busy) return false;
		if (this.#basic?.kind !== 'spreadsheet') return;
		const locale = this.options.locale();
		return this.#basic.copy(this.options.dialogs, locale, vbaUiStrings(locale), (text) =>
			this.options.onNotice(text),
		);
	}

	async chooseBasic(command: 'macros' | 'editor') {
		const basic = this.#basic;
		if (!basic || this.#busy || this.#disposed) return;
		const locale = this.options.locale();
		await basic.open(
			this.options.dialogs,
			locale,
			vbaUiStrings(locale),
			(text) => this.options.onNotice(text),
			(project) => {
				if (this.#basic !== basic || this.#busy || this.#disposed) return;
				const current = basic.project;
				if (
					!current ||
					current.modules().length !== project.modules().length ||
					project.modules().some((m) => current.module(m.name)?.library !== m.library)
				) {
					this.#runner.dispose();
					this.#editor?.debug.reset();
					this.#enabled = false;
					this.#revision++;
					this.#clearTrust();
					this.#diagnostics = new Map();
					basic.project = project;
					this.#showTrust();
				}
				if (command === 'editor') this.openEditor(project.modules()[0]?.name);
				else this.openMacros();
			},
		);
	}

	get hasProjectChanges(): boolean {
		return this.#project?.changed === true;
	}

	get editRevision(): number | undefined {
		return this.#opening ? undefined : this.#revision;
	}

	/** A changed sheet list invalidates the Worker's document objects. Never compile or run
	 * against an ambiguous binding. A refused edit can be undone without losing the project. */
	syncWorksheets(rebind = false): void {
		const project = this.#project;
		if (
			!project ||
			project.host !== 'excel' ||
			this.#disposed ||
			this.#opening ||
			!this.options.worksheetModules
		)
			return;
		if (project.locked) {
			if (rebind) this.#resetSheetObjects();
			return;
		}
		let reload = rebind || !!this.#worksheetError;
		try {
			const sheets = this.options.worksheetModules();
			reload = project.syncWorksheetModules(sheets) || reload;
			this.#worksheetError = undefined;
			this.options.onWorksheetModules?.(
				project.modules().map((module) => module.name),
				project.hasDetachedWorksheetEdits,
				project.detachedWorksheetNames(),
				project.editedOriginalWorksheetNames(),
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const report = message !== this.#worksheetError;
			this.#worksheetError = message;
			this.options.onWorksheetModules?.([], true);
			if (report) this.#notifyError(error);
			reload = true;
		}
		if (reload && !this.#disposed) this.#resetSheetObjects();
	}

	#resetSheetObjects(): void {
		this.#sheetActions = [];
		this.#revision++;
		this.#runner.dispose();
		this.#diagnostics = new Map();
		this.#clearTrust();
		this.#showTrust();
		this.refresh();
	}

	/** Only the document data survives detachment. Consent and the runner never do. */
	get editedProject(): VbaProjectModel | undefined {
		const project = this.#project;
		return project?.changed ? project : undefined;
	}

	/** The format loader rejected the project's package relationships. */
	block(): void {
		this.#enabled = false;
		this.#basic?.dispose();
		this.#basic = undefined;
		this.#runner.dispose();
		this.#read = { status: 'untrusted', suspicion: [], message: this.#t('projectUntrusted') };
		this.#showTrust();
		this.refresh();
	}

	get #t() {
		return vbaTranslator(vbaUiStrings(this.options.locale()));
	}

	get #ability(): VbaSessionAbility {
		const project = this.#project;
		if (this.#basic)
			return {
				canEdit: false,
				editReason: this.#t('basicReadOnly'),
				canRun: !!this.#basic.project && this.#enabled && !this.#busy,
				...(!this.#enabled ? { runReason: this.#t('enableToRun') } : {}),
			};
		const denied =
			this.#read.status === 'untrusted'
				? this.#t('projectUntrusted')
				: this.#read.status === 'unreadable'
					? this.#t('projectUnreadable')
					: null;
		return {
			canRun: !!project && this.#enabled && !this.#busy && !this.#worksheetError,
			canEdit:
				!denied &&
				!this.#worksheetError &&
				!project?.locked &&
				!this.options.readOnly() &&
				!this.#busy &&
				!this.#opening,
			...(this.#worksheetError
				? { runReason: this.#worksheetError, editReason: this.#worksheetError }
				: !this.#enabled
					? { runReason: denied ?? this.#t(project ? 'enableToRun' : 'macrosDisabled') }
					: {}),
			...(project?.locked
				? { editReason: this.#t('projectLocked') }
				: denied
					? { editReason: denied }
					: {}),
		};
	}

	#clearTrust(): void {
		for (const bar of this.#trustBars.values()) bar.remove();
		this.#trustBars.clear();
	}

	#showTrust(): void {
		this.#showTrustIn(this.options.notices);
		if (this.#editor?.isConnected) this.#showTrustIn(this.#editor);
		if (this.#macros?.open) this.#showTrustIn(this.#macros);
	}

	#showTrustIn(host: HTMLElement): OfficeUiVbaTrustBar | undefined {
		if (this.#enabled) return;
		const selection = this.#basic?.project;
		const model = selection
			? {
					kind: 'disabled' as const,
					autoExec: [],
					message: this.#t('basicTrust', {
						modules: selection
							.modules()
							.map((m) => m.library + '.' + m.name)
							.join(', '),
					}),
				}
			: trustModelOf(this.#read, this.options.product, this.#t);
		if (!model) return;
		const bar = this.#trustBars.get(host) ?? this.#createTrustBar(host);
		this.#trustBars.set(host, bar);
		bar.model = model;
		bar.locale = this.options.locale();
		if (bar.parentElement !== host) host.append(bar);
		return bar;
	}

	#createTrustBar(host: HTMLElement): OfficeUiVbaTrustBar {
		const bar = this.options.notices.ownerDocument.createElement(
			'office-ui-vba-trust-bar',
		) as OfficeUiVbaTrustBar;
		if (host !== this.options.notices) bar.slot = 'macro-trust';
		const signal = this.#events.signal;
		const restoreFocus = () => {
			if (host === this.#editor) this.#editor.codePane?.focusCode();
			if (host === this.#macros) this.#macros.focusName();
		};
		bar.addEventListener(
			VBA_TRUST_EVENTS.enable,
			() => {
				const project = this.#project;
				if (
					(!project && !this.#basic?.project) ||
					this.#enabled ||
					this.#disposed ||
					!bar.isConnected ||
					this.#trustBars.get(host) !== bar ||
					(host === this.#macros && !this.#macros.open)
				)
					return;
				const revision = this.#revision;
				this.#enabled = true;
				this.#clearTrust();
				this.refresh();
				restoreFocus();
				if (!project) return;
				const actions = openActions(this.options.product, project);
				if (!actions.length) return;
				void this.#execute(async () => {
					for (const action of actions) {
						if (this.#disposed || revision !== this.#revision) return;
						const result =
							action.kind === 'event'
								? await this.#runner.fireEvent(action.module, action.event)
								: await this.#runner.run(action.name);
						if (!result.ok) return result;
					}
				});
			},
			{ signal },
		);
		bar.addEventListener(
			VBA_TRUST_EVENTS.dismiss,
			() => {
				bar.remove();
				restoreFocus();
			},
			{ signal },
		);
		return bar;
	}

	openMacros(): void {
		if (this.#disposed) return;
		this.#macros ??= this.#createMacros();
		this.refresh();
		if (!this.#macros.isConnected) this.options.dialogs.append(this.#macros);
		this.#macros.open = true;
		this.#showTrustIn(this.#macros);
	}

	#createMacros(): OfficeUiVbaMacrosDialog {
		const dialog = this.options.dialogs.ownerDocument.createElement(
			'office-ui-vba-macros-dialog',
		) as OfficeUiVbaMacrosDialog;
		const signal = this.#events.signal;
		const detail = (event: Event) => (event as CustomEvent<VbaMacrosEventDetail>).detail;
		dialog.addEventListener(
			VBA_MACROS_EVENTS.run,
			(event) => {
				const macro = detail(event).macro;
				if (!macro) return;
				if (this.#editor?.isConnected && this.#editor.debug.breakpoints.length)
					this.#runFromEditor(macro.qualifiedName, false);
				else void this.#execute(() => this.#runner.run(macro.qualifiedName));
			},
			{ signal },
		);
		dialog.addEventListener(
			VBA_MACROS_EVENTS.stepInto,
			(event) => {
				const entry = this.#runnable
					?.macros()
					.find((m) => m.qualifiedName === detail(event).macro?.qualifiedName);
				if (!entry || !this.#ability.canRun || this.#project?.locked) return;
				this.openEditor(entry.module);
				this.#runFromEditor(entry.qualifiedName, true);
			},
			{ signal },
		);
		dialog.addEventListener(
			VBA_MACROS_EVENTS.edit,
			(event) => {
				const macro = detail(event).macro;
				if (!macro) return;
				const entry = this.#project
					?.macros()
					.find((item) => item.qualifiedName === macro.qualifiedName);
				if (entry)
					this.openEditor(entry.module, this.#procedureLine(entry.module, entry.procedure));
			},
			{ signal },
		);
		dialog.addEventListener(
			VBA_MACROS_EVENTS.create,
			(event) => {
				const name = detail(event).name;
				if (!isVbaMacroName(name)) return;
				this.#edit((project) => {
					const module =
						project.modules().find((item) => item.kind === 'standard' && !item.readOnly) ??
						project.addModule('standard');
					if (
						project
							.procedures(module.name)
							.some((item) => item.name.toLowerCase() === name.toLowerCase())
					)
						return;
					const added = appendSub(module.code, name);
					project.setModuleCode(module.name, added.code);
					this.openEditor(module.name, added.line);
				});
			},
			{ signal },
		);
		dialog.addEventListener(
			VBA_MACROS_EVENTS.optionsChange,
			(event) => {
				const { macro, description, shortcut } = detail(event);
				if (
					!macro ||
					!this.#project ||
					typeof description !== 'string' ||
					typeof shortcut !== 'string'
				)
					return;
				if (description === (macro.description ?? '') && shortcut === (macro.shortcut ?? ''))
					return;
				this.#edit((project) =>
					project.setMacroOptions(macro.qualifiedName, {
						description,
						...(project.host === 'excel' && { shortcut }),
					}),
				);
			},
			{ signal },
		);
		dialog.addEventListener(
			VBA_MACROS_EVENTS.delete,
			(event) => {
				const macro = detail(event).macro;
				const entry = this.#project
					?.macros()
					.find((item) => item.qualifiedName === macro?.qualifiedName);
				if (!entry) return;
				const procedures = this.#project
					?.procedures(entry.module)
					.filter((item) => item.name.toLowerCase() === entry.procedure.toLowerCase());
				const sub = procedures?.[0];
				const module = this.#project?.module(entry.module);
				if (!module || !sub?.isMacro || procedures?.length !== 1) return;
				const code = removeSub(module.code, sub.line, sub.endLine);
				if (code === module.code) {
					this.options.onNotice(this.#t('cannotDeleteMacro'));
					return;
				}
				this.#edit((project) => project.setModuleCode(module.name, code));
			},
			{ signal },
		);
		return dialog;
	}

	#procedureLine(module: string, name: string): number | undefined {
		return this.#project?.procedures(module).find((item) => item.name === name)?.line;
	}

	openEditor(module?: string, line?: number): void {
		if (this.#disposed) return;
		this.#editor ??= this.#createEditor();
		this.refresh();
		if (!this.#editor.isConnected) this.options.dialogs.append(this.#editor);
		this.#showTrustIn(this.#editor);
		if (module) this.#editor.openModule(module, line);
	}

	#createEditor(): OfficeUiVbaEditor {
		const editor = this.options.dialogs.ownerDocument.createElement(
			'office-ui-vba-editor',
		) as OfficeUiVbaEditor;
		editor.modal = true;
		editor.highlighter = highlightVbaCode;
		const signal = this.#events.signal;
		const on = <T>(type: string, fn: (detail: T) => void): void => {
			editor.addEventListener(type, (event) => fn((event as CustomEvent<T>).detail), { signal });
		};
		on<{
			module: string;
			source: string;
			history?: import('../editor/code-session').CodeHistoryStep;
		}>(VBA_EDITOR_EVENTS.sourceChange, ({ module, source, history }) =>
			this.#edit((project) => project.setModuleCode(module, source, history)),
		);
		on<{ kind: 'standard' | 'class' }>(VBA_EDITOR_EVENTS.insert, ({ kind }) =>
			this.#edit((project) => this.openEditor(project.addModule(kind).name)),
		);
		on<{ module: string }>(VBA_EDITOR_EVENTS.remove, ({ module }) =>
			this.#edit((project) => project.removeModule(module)),
		);
		on<{ module: string; name: string }>(VBA_EDITOR_EVENTS.rename, ({ module, name }) =>
			this.#edit((project) => {
				if (module === name) return;
				const commit = this.options.prepareModuleRename?.(
					module,
					name,
					project
						.macros()
						.filter((macro) => macro.module.toLowerCase() === module.toLowerCase())
						.map((macro) => macro.procedure),
				);
				project.renameModule(module, name);
				commit?.();
				this.openEditor(name);
			}),
		);
		type Entry = { module: string; procedure: string | null };
		const run = ({ module, procedure }: Entry, step: boolean) => {
			if (!this.#enabled && this.#runnable) {
				this.#showTrustIn(editor)?.focusConsent();
				return;
			}
			if (procedure) this.#runFromEditor(`${module}.${procedure}`, step);
			else this.openMacros();
		};
		on<Entry>(VBA_EDITOR_EVENTS.run, (entry) => run(entry, false));
		on<Entry>(VBA_EDITOR_EVENTS.stepInto, (entry) => run(entry, true));
		on(VBA_EDITOR_EVENTS.pause, () => this.#runner.pause());
		on<{ text: string }>(
			VBA_EDITOR_EVENTS.immediate,
			({ text }) => void this.#execute(() => this.#runner.immediate(text)),
		);
		on(VBA_EDITOR_EVENTS.reset, () => {
			if (this.#busy) this.#runner.cancel();
			else if (this.#enabled)
				void this.#runner.reset().catch((error: unknown) => this.#notifyError(error));
		});
		on(VBA_EDITOR_EVENTS.close, () => {
			if (editor.debug.running) this.#runner.cancel();
			editor.remove();
		});
		return editor;
	}

	#runFromEditor(name: string, breakOnEntry: boolean) {
		const editor = this.#editor;
		if (!editor?.isConnected || this.#project?.locked || !this.#ability.canRun) return;
		void this.#execute(async () => {
			const project = this.#runnable;
			if (!project || !editor.isConnected || !this.#enabled || this.#project?.locked) return;
			const headers = new Map(
				project
					.runnableModules()
					.map((m) => [m.name.toLowerCase(), headerLines(splitVbaModuleSource(m.source).header)]),
			);
			const settings = editor.debug.start(headers, breakOnEntry);
			try {
				return await this.#runner.run(name, settings);
			} finally {
				editor.debug.end();
			}
		});
	}

	#edit(change: (project: VbaProjectModel) => void): void {
		if (!this.#ability.canEdit || this.#disposed) return;
		try {
			const previous = this.#project;
			const modules = previous ? undefined : this.options.documentModules?.();
			const project =
				previous ??
				createVbaProjectModel(this.options.product, modules ? { documentModules: modules } : {});
			this.#read = { status: 'ok', project };
			try {
				change(project);
			} catch (error) {
				if (!previous) this.#read = { status: 'none' };
				throw error;
			}
			this.#diagnostics = new Map();
			this.#revision++;
			this.#runner.dispose();
			if (!previous) this.options.onProjectCreated?.();
			this.syncWorksheets();
			this.#showTrust();
			this.options.onChange();
		} catch (error) {
			this.#notifyError(error);
		} finally {
			this.refresh();
		}
	}

	/** Disabled, unassigned and ambiguous shortcuts leave the grid command untouched. */
	macroShortcut(key: string): string | undefined {
		const project = this.#project;
		if (
			!key ||
			project?.host !== 'excel' ||
			!this.#enabled ||
			this.#worksheetError ||
			this.#disposed ||
			this.#busy ||
			this.#opening ||
			this.options.readOnly()
		)
			return undefined;
		const matches = project.macros().filter((macro) => macro.shortcut === key);
		return matches.length === 1 ? matches[0]?.qualifiedName : undefined;
	}

	/** Only offer procedures the open Excel session can resolve without ambiguity. */
	buttonMacros(): readonly string[] | undefined {
		const project = this.#project;
		if (
			!project ||
			project.host !== 'excel' ||
			!this.#ability.canRun ||
			this.#disposed ||
			this.#opening ||
			this.options.readOnly()
		)
			return undefined;
		const names = new Map<string, string | null>();
		for (const macro of project.macros()) {
			const key = macro.qualifiedName.toLowerCase();
			names.set(key, names.has(key) ? null : macro.qualifiedName);
		}
		return [...names.values()].filter((name): name is string => name !== null);
	}

	/** Resolve only macros listed by this project. Never evaluate an assignment as code. */
	runAssignedMacro(name: string): boolean {
		const project = this.#project;
		if (
			!project ||
			this.#disposed ||
			this.#opening ||
			this.#busy ||
			this.#worksheetError ||
			this.options.readOnly()
		)
			return false;
		if (!this.#enabled) {
			this.#showTrust();
			this.options.onNotice(this.#t('enableToRun'));
			return true;
		}
		const target = name.toLowerCase();
		const matches = project
			.macros()
			.filter(
				(macro) =>
					macro.name.toLowerCase() === target || macro.qualifiedName.toLowerCase() === target,
			);
		const [macro] = matches;
		if (!macro || matches.length !== 1) return false;
		void this.#execute(() => this.#runner.run(macro.qualifiedName));
		return true;
	}

	get workbookEventsEnabled(): boolean {
		return (
			this.#project?.host === 'excel' &&
			this.#enabled &&
			!this.#disposed &&
			!this.#opening &&
			!this.#worksheetError &&
			!this.options.readOnly()
		);
	}

	/** Wait for a pending cell commit and its change handlers before saving or closing.
	 * A command belongs only to the project that was active when it started. */
	async workbookEvent(action: VbaWorkbookEvent): Promise<boolean> {
		const project = this.#project;
		if (!project || !this.workbookEventsEnabled) return true;
		const revision = this.#revision;
		while (this.#busy && !this.#disposed && revision === this.#revision) await this.#idle;
		if (!this.workbookEventsEnabled || revision !== this.#revision || !this.#ability.canRun)
			return false;
		const name = 'workbook_' + action.kind.toLowerCase();
		if (
			!project.autoExecProcedures().some(({ procedure }) => procedure.name.toLowerCase() === name)
		)
			return true;
		let proceed = false;
		await this.#execute(async () => {
			const result = await this.#runner.workbookEvent(action);
			const cancel = result?.args.at(-1);
			proceed =
				!result ||
				(result.ok && (action.kind === 'AfterSave' || (cancel?.t === 'boolean' && !cancel.v)));
			return result;
		});
		return proceed && !this.#disposed && revision === this.#revision;
	}

	/** Keep consecutive edits in order while the worker loads. Drop work from a prior
	 * document or a disabled project and never feed a macro's own writes back to it. */
	worksheetEvent(action: VbaWorksheetEvent): void {
		if (
			this.#basic ||
			this.options.product !== 'excel' ||
			!this.#enabled ||
			this.#disposed ||
			this.#opening ||
			this.#worksheetError ||
			this.options.readOnly() ||
			!this.#runner.acceptsWorksheetEvent(this.#revision, action.kind) ||
			('areas' in action && (!action.areas.length || action.areas.length > 256))
		)
			return;
		if (this.#sheetActions.length >= 64) return;
		this.#sheetActions.push(action);
		this.#drainSheetActions();
	}

	#drainSheetActions(): void {
		if (!this.#sheetActions.length || this.#busy) return;
		if (!this.#ability.canRun || this.#disposed || this.options.readOnly()) {
			this.#sheetActions = [];
			return;
		}
		const revision = this.#revision;
		void this.#execute(async () => {
			while (this.#sheetActions.length && !this.#disposed && revision === this.#revision) {
				if (this.options.readOnly()) break;
				const result = await this.#runner.worksheetEvent(this.#sheetActions.shift()!);
				if (result && !result.ok) return result;
			}
		});
	}

	async #execute(work: () => Promise<VbaRunResult | undefined>): Promise<void> {
		const project = this.#runnable;
		if (!project || !this.#ability.canRun || this.#disposed) return;
		const revision = this.#revision;
		this.#busy = true;
		let finish!: () => void;
		this.#idle = new Promise<void>((resolve) => {
			finish = resolve;
		});
		this.refresh();
		try {
			const loaded = await this.#runner.load(project, revision);
			if (this.#disposed || this.#revision !== revision) return;
			if (loaded) {
				const headers = new Map(
					project
						.runnableModules()
						.map((module) => [
							module.name.toLowerCase(),
							headerLines(splitVbaModuleSource(module.source).header),
						]),
				);
				this.#diagnostics = editorDiagnostics(
					loaded.diagnostics,
					(name) => headers.get(name.toLowerCase()) ?? 0,
				);
			}
			const result = await work();
			if (this.#disposed || revision !== this.#revision) return;
			if (result && !result.ok) this.#sheetActions = [];
			if (result && !result.ok && result.status !== 'cancel' && !this.#disposed) {
				const error = result.error;
				const description = error?.description ?? result.message ?? result.status;
				const message =
					result.status === 'compile'
						? this.#t('compileError', { description })
						: error
							? this.#t('runtimeError', { number: error.number, description })
							: this.#t('runStopped', { message: description });
				await alertDialog({ host: this.options.dialogs, title: this.#t('errorTitle'), message });
			}
		} catch (error) {
			this.#sheetActions = [];
			if (revision === this.#revision) this.#notifyError(error);
		} finally {
			this.#busy = false;
			finish();
			this.refresh();
			if (revision === this.#revision) this.#drainSheetActions();
			else this.#sheetActions = [];
		}
	}

	#notifyError(error: unknown): void {
		if (!this.#disposed)
			this.options.onNotice(
				this.#t('editFailed', { message: error instanceof Error ? error.message : String(error) }),
			);
	}

	refresh(): void {
		const ability = this.#ability;
		const fileName = this.options.fileName();
		if (this.#macros) {
			this.#macros.locale = this.options.locale();
			this.#macros.model = macrosModel(this.#runnable, ability, fileName);
		}
		if (this.#editor) {
			this.#editor.locale = this.options.locale();
			this.#editor.project = editorProject(
				this.#runnable,
				this.options.product,
				ability,
				fileName,
				this.#t,
				this.#diagnostics,
			);
			this.#editor.running = this.#busy;
			this.#editor.note = this.#basic
				? this.#t('basicReadOnly')
				: this.options.officeHost
					? ''
					: this.#t('sessionNote');
			this.#editor.immediateDisabledReason = ability.runReason ?? '';
		}
	}

	async save(
		bytes: Uint8Array,
		options?: ReadVbaProjectOptions,
		recovery = false,
	): Promise<SaveVbaProjectResult> {
		const project = this.#project;
		const unchanged = { bytes, changed: false, notices: [] };
		if (this.#worksheetError) throw new Error(this.#worksheetError);
		if (!project?.changed || this.#disposed) return unchanged;
		const revision = this.#revision;
		const saved = await saveVbaProject(bytes, project, options);
		if (this.#disposed || revision !== this.#revision)
			throw new Error('The VBA project changed while saving.');
		const extension = saved.extension;
		const formatChanged = saved.notices.some(({ code }) => code === 'made-macro-enabled');
		if (!recovery && extension && formatChanged)
			await this.#confirmMacroFormat(extension, revision);
		for (const notice of saved.notices) {
			if (!recovery && notice.code === 'signatures-removed')
				this.options.onNotice(this.#t('noticeSignaturesRemoved'));
		}
		return saved;
	}

	/** The core presentation writer applies this project before any encryption. */
	async preparePresentationSave(macroEnabled: boolean, recovery: boolean, extension = 'pptm') {
		return (await this.preparePresentationEdit(macroEnabled, recovery, extension))?.vbaProject;
	}

	async preparePresentationEdit(macroEnabled: boolean, recovery: boolean, extension = 'pptm') {
		const project = this.#project;
		if (!project?.changed || this.#disposed) return undefined;
		const revision = this.#revision;
		if (!macroEnabled && !recovery) await this.#confirmMacroFormat(extension, revision);
		if (!recovery && project.signaturesWillBeRemoved)
			this.options.onNotice(this.#t('noticeSignaturesRemoved'));
		return preparePresentationProject(project);
	}

	async #confirmMacroFormat(extension: string, revision: number): Promise<void> {
		if (!this.#allowMacroSave) {
			const keep = await confirmDialog({
				host: this.options.dialogs.ownerDocument,
				signal: this.#events.signal,
				title: this.#t('saveMacrosTitle'),
				message: this.#t('saveMacrosMessage', { extension }),
				confirmLabel: this.#t('yes'),
				cancelLabel: this.#t('cancel'),
			});
			if (this.#disposed || revision !== this.#revision)
				throw new Error('The VBA project changed while saving.');
			if (!keep) throw new DOMException(this.#t('saveCancelled'), 'AbortError');
			this.#allowMacroSave = true;
		}
	}

	macroSecurity(): void {
		this.#showTrust();
		void alertDialog({
			host: this.options.dialogs,
			title: this.#t('securityTitle'),
			message: this.#t('securityOn'),
		});
	}

	dispose(): void {
		this.#disposed = true;
		this.#basic?.dispose();
		this.#basic = undefined;
		this.#sheetActions = [];
		this.#events.abort();
		this.#runner.dispose();
		this.#clearTrust();
		this.#macros?.remove();
		this.#editor?.debug.reset();
		this.#editor?.remove();
	}
}
