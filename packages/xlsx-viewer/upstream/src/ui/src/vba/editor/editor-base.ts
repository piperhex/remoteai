import { type PropertyValues } from 'lit';
import {
	OfficeElement,
	confirmDialog,
	controlStyles,
	flag,
	modalActiveElement,
} from '../../controls';
import { isVbaModuleName } from '../macros-model';
import {
	vbaTranslator,
	vbaUiStrings,
	type VbaTranslate,
	type VbaUiStrings,
} from '../strings/index';
import type { VbaEditorModule, VbaEditorProject, VbaHighlighter } from '../types';
import type { OfficeUiVbaCodePane } from './code-pane';
import type { BottomTab } from './editor-bottom';
import { ImmediateLog } from './editor-immediate';
import {
	editorRegions,
	focusRegion,
	fromNestedModal,
	keepTabStop,
	regionOf,
	roveEditor,
	trapTab,
} from './editor-keys';
import { BOTTOM_SIZE, SIDE_SIZE } from './editor-view';
import css from './vba-editor.css?raw';

/** The editor's events and their details. */
export const VBA_EDITOR_EVENTS = {
	/** `{ module, source }` after each edit of a module's code (`source` is built when read). */
	sourceChange: 'office-vba-source-change',
	/** `{ kind: 'standard' | 'class' }` */
	insert: 'office-vba-module-insert',
	/** `{ module }`, after the user confirmed. */
	remove: 'office-vba-module-remove',
	/** `{ module, name }`, a valid name no other module (and not the project) has. */
	rename: 'office-vba-module-rename',
	/** `{ module, procedure }`: Run Sub (F5); `procedure` is the one the caret is in, or null. */
	run: 'office-vba-run',
	stepInto: 'office-vba-step-into',
	pause: 'office-vba-pause',
	reset: 'office-vba-reset',
	/** `{ text }`: a statement typed in the Immediate window (`?expr` prints), for the host to run. */
	immediate: 'office-vba-immediate',
	close: 'office-vba-editor-close',
} as const;

/**
 * The VBA editor's state and behaviour: its properties, the module on show, focus, the keyboard
 * (F5, F6, Tab kept inside when modal), Run, Remove and Rename. `OfficeUiVbaEditor` draws it.
 */
export abstract class VbaEditorBase extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		project: { attribute: false },
		active: { type: String },
		highlighter: { attribute: false },
		running: flag,
		modal: flag,
		immediateDisabledReason: { type: String, attribute: 'immediate-disabled-reason' },
		note: { type: String },
		locale: { type: String },
		strings: { attribute: false },
		explorerOpen: { state: true },
		tab: { state: true },
		selected: { state: true },
		nameDraft: { state: true },
		nameError: { state: true },
		sideWidth: { state: true },
		bottomHeight: { state: true },
		bottomOpen: { state: true },
	};
	declare project: VbaEditorProject | null;
	declare active: string;
	declare highlighter: VbaHighlighter | null;
	declare running: boolean;
	declare modal: boolean;
	declare immediateDisabledReason: string;
	/** A one-line note the host shows under the toolbar (what macros cannot do here yet). */
	declare note: string;
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	declare explorerOpen: boolean;
	declare tab: BottomTab;
	declare selected: string;
	declare nameDraft: string | null;
	declare nameError: string;
	declare sideWidth: number;
	declare bottomHeight: number;
	declare bottomOpen: boolean;
	protected opened: string[] = [];
	protected returnFocus: HTMLElement | null = null;
	protected readonly immediateLog = new ImmediateLog(() => this.renderRoot);
	/** Undo and redo availability as last drawn: a keystroke redraws the editor only when it changes. */
	protected history = '';

	constructor() {
		super();
		this.project = null;
		this.active = '';
		this.highlighter = null;
		this.running = false;
		this.modal = false;
		this.immediateDisabledReason = '';
		this.note = '';
		this.locale = '';
		this.strings = null;
		this.explorerOpen = true;
		this.tab = 'immediate';
		this.selected = '';
		this.nameDraft = null;
		this.nameError = '';
		this.sideWidth = SIDE_SIZE.initial;
		this.bottomHeight = BOTTOM_SIZE.initial;
		this.bottomOpen = true;
		this.addEventListener('keydown', (event) => this.onKey(event));
	}

	protected get t(): VbaTranslate {
		return vbaTranslator(vbaUiStrings(this.locale, this.strings));
	}
	protected get modules(): readonly VbaEditorModule[] {
		return this.project && !this.project.locked ? this.project.modules : [];
	}
	protected module(id: string): VbaEditorModule | null {
		return this.modules.find((module) => module.id === id) ?? null;
	}
	protected get editable(): boolean {
		return !!this.project && !this.project.locked && !this.project.readOnly;
	}
	/** The code pane of the module on show. */
	get codePane(): OfficeUiVbaCodePane | null {
		return this.renderRoot.querySelector(
			`office-ui-vba-code-pane[data-module="${CSS.escape(this.active)}"]`,
		);
	}
	/** The Immediate window's lines, oldest first. */
	get immediateLines(): readonly string[] {
		return this.immediateLog.lines;
	}

	/** Add Debug.Print output; the window keeps the last `IMMEDIATE_LINES` (200) lines. */
	appendImmediate(text: string): void {
		this.immediateLog.append(text);
	}

	clearImmediate(): void {
		this.immediateLog.clear();
	}

	/** Show a module's code: at a 1-based line when given, else where it was (the top at first). */
	openModule(id: string, line?: number, column?: number): void {
		if (!this.module(id)) return;
		this.active = id;
		this.selected = id;
		if (line !== undefined) this.codePane?.reveal(line, column);
		else this.codePane?.focusCode();
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		const ids = new Set(this.modules.map((module) => module.id));
		// A module the project no longer has closes; with no project yet, the host's choice waits.
		if (this.active && this.project && !ids.has(this.active)) this.active = '';
		if (!this.active && changed.has('project'))
			this.active =
				this.modules.find((m) => m.kind !== 'document')?.id ?? this.modules[0]?.id ?? '';
		this.opened = this.opened.filter((id) => ids.has(id));
		if (this.active && !this.opened.includes(this.active))
			this.opened = [...this.opened, this.active];
		if (!this.selected || !ids.has(this.selected)) this.selected = this.active;
		if (changed.has('selected')) {
			this.nameDraft = null;
			this.nameError = '';
		}
		if (changed.has('modal') && this.modal) {
			const active = modalActiveElement(this.ownerDocument);
			this.returnFocus = active instanceof HTMLElement && !this.contains(active) ? active : null;
		}
	}

	protected override updated(changed: PropertyValues<this>): void {
		const tools = [...this.renderRoot.querySelectorAll<HTMLElement>('.toolbar .tool')];
		keepTabStop(
			tools,
			tools.find((tool) => tool.tabIndex === 0),
		);
		this.immediateLog.sync();
		const pane = this.codePane;
		this.history = `${!!pane?.canUndo}${!!pane?.canRedo}`;
		if (changed.has('modal') && this.modal) this.codePane?.focusCode();
		else if (changed.has('modal') && changed.get('modal')) this.restoreFocus();
	}

	override disconnectedCallback(): void {
		super.disconnectedCallback();
		if (this.modal) this.restoreFocus();
	}

	protected restoreFocus(): void {
		const target = this.returnFocus;
		this.returnFocus = null;
		if (target?.isConnected) target.focus();
	}

	protected run(): void {
		if (!this.active || this.running || this.project?.locked) return;
		const procedure = this.codePane?.currentProcedure?.name ?? null;
		this.fire(VBA_EDITOR_EVENTS.run, { module: this.active, procedure });
	}

	protected async confirmRemove(): Promise<void> {
		const module = this.module(this.selected);
		if (!module || module.readOnly || !this.editable || module.kind === 'document') return;
		const sure = await confirmDialog({
			title: this.t('removeTitle'),
			message: this.t('removeMessage', { module: module.name }),
			confirmLabel: this.t('removeConfirm'),
			cancelLabel: this.t('cancel'),
			tone: 'danger',
			host: this,
		});
		if (sure && this.editable && this.module(module.id) === module)
			this.fire(VBA_EDITOR_EVENTS.remove, { module: module.id });
	}

	protected commitName(): void {
		const module = this.module(this.selected);
		const name = (this.nameDraft ?? '').trim();
		if (
			!module ||
			!this.editable ||
			module.readOnly ||
			module.kind === 'document' ||
			this.nameDraft === null ||
			name === module.name
		)
			return;
		const taken = this.modules.some(
			(other) => other.id !== module.id && other.name.toLowerCase() === name.toLowerCase(),
		);
		const project = this.project?.name ?? '';
		if (project && name.toLowerCase() === project.toLowerCase())
			this.nameError = this.t('duplicateModuleName', { name });
		else if (!isVbaModuleName(name, project)) this.nameError = this.t('invalidModuleName');
		else if (taken) this.nameError = this.t('duplicateModuleName', { name });
		else {
			this.nameError = '';
			this.nameDraft = null;
			this.fire(VBA_EDITOR_EVENTS.rename, { module: module.id, name });
		}
	}

	protected onKey(event: KeyboardEvent): void {
		const root = this.renderRoot as ShadowRoot;
		const window = root.querySelector<HTMLElement>('.window');
		// A box opened over the editor (the Remove confirmation) handles its own keys.
		if (fromNestedModal(event, window)) return;
		if (this.debugShortcut(event)) return;
		if (
			event.key === 'F5' &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			!event.shiftKey
		) {
			event.preventDefault();
			event.stopPropagation();
			this.run();
		} else if (event.key === 'F6') {
			event.preventDefault();
			const regions = editorRegions(root, this.codePane);
			const at = regionOf(regions, modalActiveElement(this.ownerDocument));
			const step = event.shiftKey ? -1 : 1;
			focusRegion(regions[(at + step + regions.length) % regions.length]);
		} else if (roveEditor(root, event)) {
			return;
		} else if (this.modal && event.key === 'Escape' && !event.defaultPrevented) {
			event.preventDefault();
			this.fire(VBA_EDITOR_EVENTS.close, {});
		} else if (this.modal && window) trapTab(event, window);
	}

	protected debugShortcut(_event: KeyboardEvent): boolean {
		return false;
	}

	protected onCodeChange(event: Event): void {
		event.stopPropagation();
		const pane = event.target as OfficeUiVbaCodePane;
		const detail = (
			event as CustomEvent<{
				source: string;
				history?: import('./code-session').CodeHistoryStep;
			}>
		).detail;
		this.fire(VBA_EDITOR_EVENTS.sourceChange, {
			module: pane.dataset.module ?? '',
			...(detail.history && { history: detail.history }),
			get source() {
				return detail.source;
			},
		});
		// Typing redraws the code pane only; the toolbar follows when undo or redo changes.
		if (`${pane.canUndo}${pane.canRedo}` !== this.history) this.requestUpdate();
	}

	protected selectTab(tab: BottomTab): void {
		this.tab = tab;
		this.bottomOpen = true;
	}
}
