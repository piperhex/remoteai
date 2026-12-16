import type { FileRecovery } from '../files/file-recovery';
import type { CloudFileProvider, DocumentStorage } from 'ooxml-core/embedding';
/**
 * The editor's state and the `EditorContext` every UI module receives: the workbook and its edit
 * session, the active sheet and selection, the command and dialog registries, and the public
 * event plumbing. The element (component.ts) owns one EditorCore; the shell (editor-shell.ts)
 * builds the DOM around it.
 */
import {
	worksheetModulePlan,
	approximateMeasure,
	bindWorksheetModules,
	calculateOnOpen,
	type CalcExternalProviders,
	createEditSession,
	type EditSession,
	type FontView,
	type ImageProvider,
	cellError,
	needsCalculationOnOpen,
	prepareWorkbookFormulas,
	type Workbook,
	type WorkbookChange,
	type XlsxLoadLimits,
	type Worksheet,
	workbookFontFamily,
	workbookModulePlan,
} from 'ooxml-core/xlsx';
import {
	auditState,
	createCommandRegistry,
	editBridge,
	type CommandRegistry,
} from 'ooxml-core/xlsx/ui';
import type { EditorContext, GridController, SelectionModel } from 'ooxml-core/xlsx/ui';
import { createDialogRegistry, type DialogRegistry } from 'ooxml-core/xlsx/ui';
import { DirtyState } from 'ooxml-core/xlsx/ui';
import { emit, emitEvent } from './events';
import { DEFAULT_AUTHOR_NAME, DEFAULT_FILE_NAME } from './editor-attributes';
import {
	loadEditorStrings,
	normalizeEditorLocale,
	sheetBaseName,
	STRINGS,
	translator,
	type EditorLocale,
} from 'ooxml-core/xlsx/ui';
import {
	activeRef,
	createSelectionModel,
	initialSelection,
	selectionRef,
	SheetSelections,
} from 'ooxml-core/xlsx/ui';
import type { CalculationMode } from './backstage';
import type { SurfaceHostActions } from './surface-actions';
import { CalcPreparation } from './calc-preparation';
import { DEFAULT_OPEN_LIMITS } from './workbook-opener';
import { savedErrorRules } from './error-rules';
import { XlsxWebfonts } from './webfonts';
import { XlsxHostFonts } from './host-fonts';
import { collaborationFor, type XlsxCollaboration } from './collaboration';
import type { EditorThemeMode, XlsxTheme } from './theme';
import type { ExcelCustomization } from 'ooxml-core/xlsx/ui';
import { provideContextMenuHost } from './context-menu/host-api';
import { openWorkflow, workflowAvailable } from './host-open';
import { ProductVba } from '../vba/product';
import { canEditNow, commitPending } from './host-workflows';
import {
	EMPTY_EXCEL_CUSTOMIZATION,
	provideCustomization,
	resolveExcelCustomization,
	type ResolvedExcelCustomization,
} from './customization';

/** What the shell exposes back to the core (filled in when the element connects). */
export interface ShellHooks {
	render(): void;
	toast(message: string, kind?: 'info' | 'warning' | 'error'): void;
	relocalize(): void;
}

export class EditorCore {
	readonly vba: ProductVba;
	vbaNotices?: HTMLElement;
	recovery?: FileRecovery;
	workbook: Workbook | undefined;
	session: EditSession | undefined;
	activeSheet = 0;
	/**
	 * Effective: the host's `readOnly`, a collaboration `viewer` role, or `capabilities.edit` off.
	 * Each lock is kept on its own, so lifting one never lifts another.
	 */
	readOnly = false;
	#hostReadOnly = false;
	#roleReadOnly = false;
	#fileReadOnly = false;
	#reportedHost = false;
	/** The host's `customization` object, as given, and its resolution. */
	customizationInput: ExcelCustomization | null = null;
	customization: ResolvedExcelCustomization = EMPTY_EXCEL_CUSTOMIZATION;
	locale: EditorLocale = 'en';
	authorName = DEFAULT_AUTHOR_NAME;
	fileName = DEFAULT_FILE_NAME;
	theme: EditorThemeMode = 'auto';
	showToolbar = true;
	showFormulaBar = true;
	/** Replace and Replace All check data validation (`validateReplace`); Excel's do not. */
	validateReplace = false;
	themeColors: Partial<XlsxTheme> = {};
	appliedThemeVars: string[] = [];
	hiddenActions: string[] = [];
	loadGeneration = 0;
	loading = false;
	savePassword: string | undefined;
	/** Retain the need for encryption, never the password used to open the file. */
	openedEncrypted = false;
	shell: ShellHooks | undefined;
	/** Host callbacks that stand in for dialogs when the editor mounts without application UI. */
	surfaceActions: SurfaceHostActions = {};
	/** Where File > Save and Open go instead of a download and the file picker (`storage`). */
	storage: DocumentStorage | undefined = undefined;
	/**
	 * The storage of the workbook opened from a cloud place (File > Open > OneDrive): Save and
	 * Save As go there instead of `storage`, until another workbook is shown.
	 */
	fileStorage: DocumentStorage | undefined = undefined;
	/** Cloud places File > Open offers next to "This device" (`fileProviders`). */
	fileProviders: readonly CloudFileProvider[] = [];
	imageProvider: ImageProvider | undefined;
	private readonly calculationProviders: CalcExternalProviders = {
		image: {
			resolve: (request) =>
				this.imageProvider ? this.imageProvider.resolve(request) : cellError('#BLOCKED!'),
			getImage: (source) => this.imageProvider?.getImage?.(source),
		},
	};
	/** The validation failure of the cell edit in progress; cleared once the draft changes or ends. */
	editError: { message: string; text: string } | null = null;
	readonly selection: SelectionModel = createSelectionModel();
	readonly commands: CommandRegistry;
	readonly dialogs: DialogRegistry;
	readonly dirty: DirtyState;
	readonly ctx: EditorContext;
	/** Co-editing over `ooxml-core/collab`; undo and redo go through it while shared. */
	readonly collab: XlsxCollaboration;
	/** Builds the formula graph in idle time after a workbook opens. */
	readonly calcPreparation: CalcPreparation;
	/** The `googleFonts` webfont fallback (off unless the host sets it). */
	readonly webfonts: XlsxWebfonts;
	limits: XlsxLoadLimits | undefined;
	/** The host's `fonts`: font files registered before a loaded workbook is first shown. */
	readonly hostFonts: XlsxHostFonts;
	private gridController: GridController | undefined;
	private readonly modelListeners = new Set<(change: unknown) => void>();
	private stopSession: (() => void) | undefined;
	private renderQueued = false;
	private lastSelection = '';
	private selectionSheet: Worksheet | undefined;
	private selectionAddress = '';
	private readonly sheetSelections = new SheetSelections();
	/** The worksheet object on screen, to notice sheets inserted, moved or deleted around it. */
	private shownSheet: Worksheet | undefined;
	private moduleSheets: Worksheet[] = [];

	/** Automatic or manual calculation: the workbook's own mode (`calcPr calcMode`). */
	get calculation(): CalculationMode {
		return this.workbook?.calcMode === 'manual' ? 'manual' : 'automatic';
	}

	constructor(readonly host: HTMLElement) {
		this.vba = new ProductVba(host, () =>
			host.shadowRoot && this.vbaNotices && this.workbook
				? {
						product: 'excel',
						appName: 'Microsoft Excel',
						dialogs: host.shadowRoot,
						notices: this.vbaNotices,
						fileName: () => this.fileName,
						locale: () => this.locale,
						readOnly: () => this.readOnly || !!this.collab.wanted,
						officeHost: async (signal, basic) =>
							(await import('./vba-host')).workbookVbaHost(this, signal, basic),
						documentModules: () =>
							this.workbook ? workbookModulePlan(this.workbook) : ['ThisWorkbook'],
						worksheetModules: () => (this.workbook ? worksheetModulePlan(this.workbook) : []),
						onWorksheetModules: (names, detached, missing, originals) => {
							if (this.workbook)
								bindWorksheetModules(this.workbook, names, detached, missing, originals);
						},
						onProjectCreated: () => {
							if (this.session) this.session.bindNewVbaProject();
							else if (this.workbook) workbookModulePlan(this.workbook, true);
						},
						prepareModuleRename: (module, name, procedures) =>
							this.session?.prepareButtonMacroRename(module, name, procedures),
						onChange: () => {
							this.dirty.set(true);
							this.requestRender();
							if (this.workbook) emit(host, 'workbook-change', { workbook: this.workbook });
						},
						onNotice: (message) => this.shell?.toast(message, 'warning'),
					}
				: null,
		);
		this.dirty = new DirtyState((dirty) => {
			emit(host, 'dirty-change', { dirty });
			this.requestRender();
		});
		const report = (what: string, error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			this.shell?.toast(
				this.ctx.t('{what} failed: {message}', {
					what: this.ctx.t(what),
					message: this.ctx.t(message),
				}),
				'error',
			);
			const failure = error instanceof Error ? error : new Error(message);
			emit(host, 'workbook-error', { error: failure, message });
		};
		this.commands = createCommandRegistry(() => this.ctx, {
			onError: (id, error) => report(this.commands.get(id)?.label ?? id, error),
			isHidden: (id) => this.isHidden(id),
		});
		this.dialogs = createDialogRegistry(
			() => this.ctx,
			(name, error) => report(name, error),
		);
		this.selection.onChange((selection) => {
			if (selection.sheet === this.activeSheet)
				this.sheetSelections.remember(this.shownSheet, selection);
			const detail = {
				sheet: selection.sheet,
				ref: selectionRef(selection),
				active: activeRef(selection),
			};
			const sheet = this.workbook?.sheets[selection.sheet];
			if (
				sheet &&
				sheet === this.selectionSheet &&
				!selection.drawing &&
				selection.sheet === this.activeSheet &&
				this.selectionAddress !== detail.ref
			)
				this.vba.worksheetEvent({ kind: 'SelectionChange', sheet, areas: selection.ranges });
			this.selectionSheet = sheet;
			this.selectionAddress = detail.ref;
			this.ctx.emit('selection-change', detail);
			this.requestRender();
		});
		this.ctx = this.createContext();
		auditState(this.ctx).rules = savedErrorRules();
		provideCustomization(this.ctx, () => this.customization);
		provideContextMenuHost(this.ctx, {
			handler: () => this.surfaceActions.onContextMenu,
			itemsHook: () => this.surfaceActions.onContextMenuItems,
			available: (name) => workflowAvailable(this, name),
			delegate: (name) => openWorkflow(this, name),
		});
		editBridge(this.ctx).onChange(() => {
			const draft = editBridge(this.ctx).state();
			if (this.editError && (!draft.editing || draft.text !== this.editError.text))
				this.editError = null;
			this.host.dispatchEvent(new CustomEvent('editor-state-change'));
		});
		this.collab = collaborationFor(this);
		this.calcPreparation = new CalcPreparation(host, () => !!this.gridController?.isEditing());
		this.webfonts = new XlsxWebfonts({
			host,
			workbook: () => this.workbook,
			remeasure: () => this.gridController?.remeasure?.(),
		});
		this.hostFonts = new XlsxHostFonts({ host, relayout: () => this.webfonts.schedule() });
	}

	private createContext(): EditorContext {
		const core = this;
		return {
			host: core.host,
			get root() {
				return core.host.shadowRoot!;
			},
			session: () => core.session,
			macroShortcut: (key) =>
				canEditNow(core) && !core.collab.wanted ? core.vba.macroShortcut(key) : undefined,
			buttonMacros: () =>
				canEditNow(core) && !core.collab.wanted ? core.vba.buttonMacros() : undefined,
			hasVbaEdits: () => core.vba.hasProjectChanges,
			runAssignedMacro: (name) => {
				const book = core.workbook;
				const sheet = core.activeSheet;
				if (!canEditNow(core) || core.collab.wanted || !commitPending(core)) return false;
				return (
					book === core.workbook &&
					sheet === core.activeSheet &&
					canEditNow(core) &&
					!core.collab.wanted &&
					core.vba.runAssignedMacro(name)
				);
			},
			workbook: () => core.workbook,
			activeSheet: () => core.activeSheet,
			setActiveSheet: (index) => core.setActiveSheet(index),
			selection: core.selection,
			readOnly: () => core.readOnly,
			t: translator(() => core.locale),
			commands: core.commands,
			dialogs: core.dialogs,
			grid: () => core.gridController,
			attachGrid: (grid) => {
				core.gridController = grid;
				core.requestRender();
			},
			onModelChange: (listener) => {
				core.modelListeners.add(listener);
				return () => {
					core.modelListeners.delete(listener);
				};
			},
			requestRender: () => core.requestRender(),
			toast: (message, kind) => core.shell?.toast(message, kind),
			emit: (type, detail) => {
				// The grid and the selection model may both report one move; announce it once.
				if (type === 'selection-change') {
					const key = JSON.stringify(detail);
					if (key === core.lastSelection) return true;
					core.lastSelection = key;
				}
				if (type === 'validation-error') {
					const message = (detail as { message?: unknown }).message;
					core.editError = {
						message: typeof message === 'string' ? message : '',
						text: editBridge(core.ctx).state().text,
					};
					core.requestRender();
				}
				return emitEvent(core.host, type, detail);
			},
			authorName: () => core.authorName,
			validateReplace: () => core.validateReplace,
			dataSources: () => core.customizationInput?.dataSources,
			locale: () => core.locale,
			collaborationActive: () => core.collab.active,
			history: () => core.collab.history() ?? core.session,
			isCollaborating: () => core.collab.busy,
			remoteSelections: () => core.collab.remoteSelections(),
			onRemoteSelectionsChange: (listener) => core.collab.onRemoteChange(listener),
		};
	}

	/** Debounced refresh of the ribbon, title bar and status bar. */
	requestRender(): void {
		if (this.renderQueued) return;
		this.renderQueued = true;
		queueMicrotask(() => {
			this.renderQueued = false;
			this.shell?.render();
			this.host.dispatchEvent(new CustomEvent('editor-state-change'));
		});
	}

	notifyModel(change: unknown): void {
		for (const listener of [...this.modelListeners]) {
			try {
				listener(change);
			} catch (error) {
				console.error(error);
			}
		}
		try {
			this.gridController?.invalidate();
		} catch {
			// A failing repaint must not break the edit that triggered it.
		}
		this.requestRender();
	}

	/**
	 * Replaces the workbook (load, new, template, property), with a fresh edit session. The
	 * calculation the workbook asks for on open runs first, unless the caller already ran it
	 * (`calculate` false: a file opened through the workbook worker).
	 */
	setWorkbook(
		workbook: Workbook | undefined,
		{ calculate = true }: { calculate?: boolean } = {},
	): boolean {
		this.vba.document();
		this.loading = false;
		this.recovery?.reset();
		// The room is bound to the old edit session: leave it, and rejoin below only when the host
		// asked for sharing declaratively (the `collaboration` property).
		if (this.collab.suspend() && !this.collab.wanted)
			this.shell?.toast(this.ctx.t('Sharing stopped because another workbook was opened.'));
		this.savePassword = undefined;
		this.openedEncrypted = false;
		this.fileStorage = undefined;
		this.setFileReadOnly(false);
		this.stopSession?.();
		this.stopSession = undefined;
		this.workbook = workbook;
		const pending =
			workbook && calculate && needsCalculationOnOpen(workbook)
				? prepareWorkbookFormulas(workbook)
				: undefined;
		let calculationStopped = false;
		if (workbook && calculate && !pending)
			calculationStopped = this.calculateInitialWorkbook(workbook);
		this.session = workbook ? this.createSession(workbook) : undefined;
		this.stopSession = this.session?.onChange((change) => this.onSessionChange(change));
		this.calcPreparation.start(pending ? undefined : this.session);
		if (pending && workbook) {
			const session = this.session;
			void pending.then(() => {
				if (this.workbook !== workbook || this.session !== session) return;
				if (this.dirty.dirty && session) session.calculateNow({ full: true });
				else this.calculateInitialWorkbook(workbook);
				this.calcPreparation.start(session);
				this.notifyModel({ kind: 'load' });
			});
		}
		const sheets = workbook?.sheets.length ?? 0;
		const preferred = workbook?.activeSheet ?? 0;
		this.activeSheet = Math.min(Math.max(0, preferred), Math.max(0, sheets - 1));
		if (workbook?.sheets[this.activeSheet]?.state !== 'visible') {
			const visible = workbook?.sheets.findIndex((sheet) => sheet.state === 'visible') ?? -1;
			if (visible >= 0) this.activeSheet = visible;
		}
		this.lastSelection = '';
		this.selectionSheet = undefined;
		this.shownSheet = workbook?.sheets[this.activeSheet];
		this.moduleSheets = workbook?.sheets.slice() ?? [];
		const descriptor = workbook?.vba;
		if (descriptor?.hasProject || descriptor?.suspicious) {
			const parts = workbook?.source?.parts;
			this.vba.document(
				{
					suspicious: !parts || !descriptor.trusted || descriptor.suspicious,
					read: async () => {
						const { readVbaProjectParts } = await import('ooxml-core/vba');
						const read = parts && (await readVbaProjectParts(parts));
						if (read && read.status !== 'none') return read;
						return {
							status: 'untrusted',
							suspicion: descriptor.suspicion,
							message: 'The workbook VBA project cannot be resolved.',
						};
					},
				},
				true,
			);
		}
		this.selection.set(initialSelection(this.activeSheet, workbook));
		// Restoring the same A1 selection as the previous workbook is silent.
		this.selectionSheet = this.shownSheet;
		this.selectionAddress = selectionRef(this.selection.get());
		this.dirty.set(false);
		this.notifyModel({ kind: 'load' });
		this.webfonts.shown(workbook);
		this.collab.resume();
		return calculationStopped;
	}

	/** Calculates a freshly opened workbook; true when the time or work limit stopped it. */
	private calculateInitialWorkbook(workbook: Workbook): boolean {
		try {
			const result = calculateOnOpen(
				workbook,
				this.imageProvider
					? {
							providers: this.calculationProviders,
							timeLimitMs: DEFAULT_OPEN_LIMITS.pageMs,
							workCap: DEFAULT_OPEN_LIMITS.pageWorkCap,
						}
					: {},
			);
			return result.stopped !== undefined;
		} catch (error) {
			console.error(error);
			return false;
		}
	}

	private createSession(workbook: Workbook): EditSession | undefined {
		try {
			return createEditSession(workbook, {
				defaultSheetBase: sheetBaseName(this.ctx.t),
				autoRowHeight: true,
				calcOptions: { providers: this.calculationProviders },
				measureText: (text, font) => this.measureText(text, font),
			});
		} catch (error) {
			// A model the session cannot drive (for example a partial object) is shown read-only.
			console.warn('xlsx-editor: the workbook could not be opened for editing', error);
			return undefined;
		}
	}

	private onSessionChange(change: WorkbookChange): void {
		if (change.viewOnly) {
			this.notifyModel(change);
			return;
		}
		const workbook = this.workbook;
		// VBA can rename a tab or change its visibility mid-procedure. Rebinding
		// the same objects here would terminate the running procedure.
		if (
			workbook &&
			(change.kind === 'remote' ||
				change.kind === 'undo' ||
				change.kind === 'redo' ||
				((change.kind === 'sheets' || change.structural) &&
					(this.moduleSheets.length !== workbook.sheets.length ||
						this.moduleSheets.some((sheet, i) => sheet !== workbook.sheets[i]))))
		) {
			this.moduleSheets = workbook.sheets.slice();
			this.vba.syncWorksheets();
		}
		if (workbook) this.followShownSheet(workbook);
		if (workbook && !change.external && !change.deferredCalculation) {
			if (change.kind === 'batch') {
				for (const target of change.batchCells ?? []) {
					const sheet = workbook.sheets[target.sheet];
					if (sheet) this.vba.worksheetEvent({ kind: 'Change', sheet, areas: target.ranges });
				}
			} else if (change.kind === 'cells' && change.sheet !== undefined && change.ranges?.length) {
				const sheet = workbook.sheets[change.sheet];
				if (sheet) this.vba.worksheetEvent({ kind: 'Change', sheet, areas: change.ranges });
			}
		}
		this.dirty.set(true);
		if (workbook) emit(this.host, 'workbook-change', { workbook });
		this.notifyModel(change);
		if (workbook) this.webfonts.refresh(workbook);
	}

	setActiveSheet(index: number, force = false): void {
		const sheet = this.workbook?.sheets[index];
		if (!sheet || (index === this.activeSheet && !force)) return;
		if (this.gridController?.isEditing() && !this.gridController.commitEdit()) return;
		const previous = this.shownSheet;
		this.activeSheet = index;
		if (this.workbook) this.workbook.activeSheet = index;
		this.shownSheet = sheet;
		this.selection.set(this.sheetSelections.restore(index, this.workbook));
		if (previous !== sheet) {
			if (previous) this.vba.worksheetEvent({ kind: 'Deactivate', sheet: previous });
			this.vba.worksheetEvent({ kind: 'Activate', sheet });
		}
		emit(this.host, 'sheet-change', { index, name: sheet.name });
		this.notifyModel({ kind: 'sheet', sheet: index });
	}

	/**
	 * After an edit that inserted, moved or deleted sheets: keep showing the same worksheet at its
	 * new index, or, when it was deleted, switch to the nearest visible sheet (always announcing
	 * `sheet-change` and restoring that sheet's selection, even when the index is unchanged).
	 */
	private followShownSheet(workbook: Workbook): void {
		const shown = this.shownSheet;
		if (workbook.sheets[this.activeSheet] === shown && shown) return;
		const moved = shown ? workbook.sheets.indexOf(shown) : -1;
		if (moved >= 0 && shown) {
			this.activeSheet = moved;
			workbook.activeSheet = moved;
			this.selection.set({ ...this.selection.get(), sheet: moved });
			emit(this.host, 'sheet-change', { index: moved, name: shown.name });
			return;
		}
		const sheets = workbook.sheets;
		const from = Math.min(this.activeSheet, Math.max(0, sheets.length - 1));
		const after = sheets.findIndex((sheet, i) => i >= from && sheet.state === 'visible');
		const any = sheets.findIndex((sheet) => sheet.state === 'visible');
		const next = after >= 0 ? after : any >= 0 ? any : 0;
		if (sheets[next]) this.setActiveSheet(next, true);
		else this.shownSheet = undefined;
	}

	/** Text width for the core's automatic row heights, from the grid's canvas measurer. */
	private measureText(text: string, font: FontView): number {
		const grid = this.gridController;
		if (!grid) return approximateMeasure(text, font);
		const css = `${font.italic ? 'italic ' : ''}${font.bold ? 'bold ' : ''}${font.sizePx}px ${workbookFontFamily(font.family)}`;
		return grid.measureText(text, css);
	}

	/** Iterative calculation as the workbook stores it (`calcPr iterate`); undefined when off. */
	get iteration(): { count: number; delta: number } | undefined {
		const iterate = this.workbook?.iterate;
		return iterate ? { count: iterate.count, delta: iterate.delta } : undefined;
	}

	/**
	 * Turns iterative calculation on (with its maximum iterations and maximum change) or off
	 * (`undefined`) and recalculates, so circular references settle or are reported again. The core
	 * session has no undoable setter for this yet, so it is not an undo step; it marks the workbook
	 * as changed so it is saved.
	 */
	setIterativeCalculation(next: { count: number; delta: number } | undefined): void {
		const workbook = this.workbook;
		if (!workbook || this.readOnly) return;
		const clean = next
			? {
					count: Math.min(32767, Math.max(1, Math.round(Number(next.count)) || 100)),
					delta:
						Number.isFinite(Number(next.delta)) && Number(next.delta) >= 0
							? Number(next.delta)
							: 0.001,
				}
			: undefined;
		const current = workbook.iterate;
		if (clean?.count === current?.count && clean?.delta === current?.delta) return;
		if (clean) workbook.iterate = clean;
		else delete workbook.iterate;
		this.session?.calculateNow();
		this.dirty.set(true);
		this.notifyModel({ kind: 'calculation' });
	}

	/** Switches automatic or manual calculation on the live session (one undo step, saved). */
	setCalculation(mode: CalculationMode): void {
		if (mode === this.calculation) return;
		this.session?.setCalcMode(mode === 'manual' ? 'manual' : 'auto');
	}

	setLocale(value: string): void {
		const next = normalizeEditorLocale(value);
		if (next === this.locale) return;
		this.locale = next;
		this.relocalize();
		if (next === 'en' || STRINGS[next] !== STRINGS.en) return;
		void loadEditorStrings(next).then(
			() => {
				if (this.locale === next) this.relocalize();
			},
			() => {},
		);
	}

	private relocalize(): void {
		this.shell?.relocalize();
		this.notifyModel({ kind: 'locale' });
	}

	/** True for a command the host hid: `hiddenActions`, or a disabled capability's. */
	isHidden(id: string): boolean {
		return (
			this.hiddenActions.includes(id) ||
			this.customization.commands.has(id) ||
			this.customization.hiddenHelp.has(id)
		);
	}

	/** Replaces the customisation; false when it is the same object. */
	setCustomization(value: ExcelCustomization | null): boolean {
		if (value === this.customizationInput) return false;
		this.customizationInput = value;
		this.customization = resolveExcelCustomization(value);
		// `capabilities.edit` is a lock of its own: the host's switch is left as it was.
		this.#applyReadOnly();
		this.requestRender();
		return true;
	}

	/** The host's switch, as the host set it (the `read-only` attribute reflects it). */
	get hostReadOnly(): boolean {
		return this.#hostReadOnly;
	}

	/** The host's switch. Turning it off never lifts a `viewer` role or `capabilities.edit`. */
	setReadOnly(readOnly: boolean): boolean {
		this.#hostReadOnly = readOnly;
		return this.#applyReadOnly();
	}

	/** Set while the open file is read-only (a cloud file the user cannot edit); the stricter wins. */
	setFileReadOnly(locked: boolean): boolean {
		this.#fileReadOnly = locked;
		return this.#applyReadOnly();
	}

	/** Set by sharing while the role is `viewer`; independent of the host's switch. */
	setRoleReadOnly(locked: boolean): boolean {
		this.#roleReadOnly = locked;
		return this.#applyReadOnly();
	}

	#applyReadOnly(): boolean {
		const readOnly =
			this.#hostReadOnly || this.#roleReadOnly || this.#fileReadOnly || !this.customization.canEdit;
		const changed = readOnly !== this.readOnly;
		// A host change under a role lock leaves the effective value alone but is still reported,
		// so a controlled parent only ever mirrors `hostReadOnly`.
		if (!changed && this.#hostReadOnly === this.#reportedHost) return false;
		this.#reportedHost = this.#hostReadOnly;
		this.readOnly = readOnly;
		if (changed) {
			if (readOnly && this.gridController?.isEditing()) this.gridController.cancelEdit();
			this.notifyModel({ kind: 'readonly', readOnly });
		}
		emit(this.host, 'readonly-change', {
			readOnly,
			locked: this.#roleReadOnly,
			hostReadOnly: this.#hostReadOnly,
		});
		return changed;
	}
}
