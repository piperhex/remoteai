import { html, type PropertyValues } from 'lit';
import { OfficeElement, controlStyles, definer, flag } from '../../controls';
import {
	vbaTranslator,
	vbaUiStrings,
	type VbaTranslate,
	type VbaUiStrings,
} from '../strings/index';
import type { VbaDiagnosticEntry, VbaHighlighter, VbaProcedureEntry } from '../types';
import { renderCodeBar } from './code-bar';
import { closedFind, refind, renderFind, type CodeFindState } from './code-find';
import { CodeFindController } from './code-find-actions';
import { CodeKeys } from './code-keys';
import { CodeMeasure } from './code-measure';
import {
	hasLongLine,
	renderLines,
	visibleWindow,
	LINE_HEIGHT,
	type CodeWindow,
	type ColumnWindow,
} from './code-lines';
import css from './code-pane.css?raw';
import { WindowHighlighter } from './code-segments';
import {
	CodeSession,
	VBA_CODE_CHANGE_EVENT,
	type CodeHistoryStep,
	type VbaCodePaneMetrics,
} from './code-session';
import { offsetOf, positionOf, procedureAt } from './code-text';
import { renderCodeView } from './code-view';

export { VBA_CODE_CHANGE_EVENT, type VbaCodePaneMetrics } from './code-session';

/**
 * `<office-ui-vba-code-pane>`: one module's code window. A `<textarea>` holds the text (so typing,
 * selection, IME, clipboard and screen readers are the browser's own) under an overlay that draws
 * only the visible lines: line numbers, the host highlighter's tokens, squiggles under
 * `diagnostics` and find matches. An edit updates only the lines it touches, so a keystroke costs
 * the same in a 5,000-line module as in a 60-line one; a very long line is drawn plain, around the
 * visible columns. `value` is the source (its line endings are kept); a host write replaces it,
 * clears undo and puts the caret at the top. The Object and Procedure boxes go to an object's or a
 * procedure's code. Tab and Shift+Tab indent; Escape then Tab leaves the code. Ctrl+Z and Ctrl+Y
 * undo and redo, Ctrl+F finds and Ctrl+H replaces within the module, F3 finds again. Emits
 * `office-vba-code-change` `{ source }` after each edit (`source` is built when read).
 */
export class OfficeUiVbaCodePane extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		readOnly: { attribute: 'read-only', ...flag },
		label: { type: String },
		highlighter: { attribute: false },
		diagnostics: { attribute: false },
		debugLines: { attribute: false },
		procedures: { attribute: false },
		locale: { type: String },
		strings: { attribute: false },
		find: { state: true },
	};
	declare readOnly: boolean;
	declare label: string;
	declare highlighter: VbaHighlighter | null;
	declare diagnostics: readonly VbaDiagnosticEntry[];
	declare debugLines: import('./code-lines').CodeDebugLines | null;
	declare procedures: readonly VbaProcedureEntry[];
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	declare find: CodeFindState;

	private readonly session = new CodeSession(this);
	private readonly tokens = new WindowHighlighter();
	private readonly keys = new CodeKeys(this);
	private readonly finder = new CodeFindController(this);
	private window: CodeWindow = { from: 0, to: 0 };
	private columns: ColumnWindow = { from: 0, to: 0, width: 8 };
	private readonly measure = new CodeMeasure(this);
	private selection: readonly [number, number] = [0, 0];
	private readonly last: VbaCodePaneMetrics = { inputMs: 0, highlightMs: 0, highlightLines: 0 };

	constructor() {
		super();
		this.readOnly = false;
		this.label = '';
		this.highlighter = null;
		this.diagnostics = [];
		this.debugLines = null;
		this.procedures = [];
		this.locale = '';
		this.strings = null;
		this.find = closedFind;
	}

	/** The module's source, with the line endings it was given. */
	get value(): string {
		return this.buffer.value;
	}
	set value(source: string) {
		if (!this.buffer.load(source)) return;
		this.session.reset();
		this.selection = [0, 0];
		const area = this.area;
		if (area) {
			// A new text opens at the top, as a module does in the editor.
			area.value = this.buffer.text;
			area.setSelectionRange(0, 0);
			area.scrollTop = 0;
			area.scrollLeft = 0;
		}
		if (this.find.open) this.find = refind(this.find, this.buffer.text, 0);
		this.requestUpdate();
	}

	get metrics(): VbaCodePaneMetrics {
		return { ...this.last };
	}
	get canUndo(): boolean {
		return this.session.history.canUndo;
	}
	get canRedo(): boolean {
		return this.session.history.canRedo;
	}
	private get buffer() {
		return this.session.buffer;
	}
	/** 1-based caret line and column. */
	get caret(): { line: number; column: number } {
		return positionOf(this.buffer.starts, this.area?.selectionStart ?? this.selection[0]);
	}
	/** The procedure the caret is in, or null in the declarations. */
	get currentProcedure(): VbaProcedureEntry | null {
		return procedureAt(this.procedures, this.caret.line);
	}

	get t(): VbaTranslate {
		return vbaTranslator(vbaUiStrings(this.locale, this.strings));
	}
	get area(): HTMLTextAreaElement | null {
		return this.renderRoot.querySelector('textarea');
	}
	/** The text as the textarea holds it (`\n` line ends). */
	get code(): string {
		return this.buffer.text;
	}
	/** Where each line of `code` starts. */
	get offsets(): readonly number[] {
		return this.buffer.starts;
	}

	focusCode(): void {
		this.area?.focus();
	}

	/** Put the caret at a 1-based line and column, scroll it into view and focus the code. */
	reveal(line: number, column = 1, length = 0): void {
		const area = this.area;
		if (!area) return;
		const at = offsetOf(this.buffer.starts, this.buffer.text, line, column);
		const end = Math.min(at + Math.max(0, length), this.buffer.text.length);
		area.focus();
		area.setSelectionRange(at, end);
		this.selection = [at, end];
		this.scrollToLine(Math.max(0, Math.trunc(line) - 1));
		this.session.history.seal();
		this.requestUpdate();
	}

	private scrollToLine(index: number): void {
		const area = this.area;
		if (!area) return;
		const top = index * LINE_HEIGHT;
		const height = area.clientHeight || LINE_HEIGHT * 20;
		if (top < area.scrollTop || top + LINE_HEIGHT > area.scrollTop + height)
			area.scrollTop = Math.max(0, top - Math.floor(height / 3));
		this.onScroll();
	}

	/** Replace `start`..`end` with `insert` as one undo step and select `select` after it. */
	replace(start: number, end: number, insert: string, select?: readonly [number, number]): void {
		this.session.replace(start, end, insert, select);
	}
	undo(): void {
		this.session.undo();
	}
	redo(): void {
		this.session.redo();
	}

	/** After every edit: note the selection, redraw and tell the host. */
	changed(history?: CodeHistoryStep): void {
		const began = performance.now();
		const area = this.area;
		this.selection = [area?.selectionStart ?? 0, area?.selectionEnd ?? 0];
		// Either write renders at once (updates are synchronous); one is enough.
		if (this.find.open) this.find = refind(this.find, this.buffer.text, this.selection[0]);
		else this.requestUpdate();
		this.last.inputMs = performance.now() - began;
		const pane = this;
		this.fire(VBA_CODE_CHANGE_EVENT, {
			...(history && { history }),
			get source() {
				return pane.value;
			},
		});
	}

	/** Remember the selection an input starts from. */
	noteSelection(): void {
		const area = this.area;
		if (area) this.selection = [area.selectionStart, area.selectionEnd];
	}

	onScroll(): void {
		const area = this.area;
		if (!area) return;
		const layer = this.renderRoot.querySelector<HTMLElement>('.layer');
		const gutter = this.renderRoot.querySelector<HTMLElement>('.gutter-layer');
		if (layer) layer.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
		if (gutter) gutter.style.transform = `translateY(${-area.scrollTop}px)`;
		const wanted = visibleWindow(area.scrollTop, area.clientHeight, this.buffer.lines.length);
		const columns = this.measure.columns(area);
		const moved =
			Math.abs(columns.from - this.columns.from) > 100 &&
			hasLongLine(this.buffer.lines, this.window);
		if (wanted.from < this.window.from || wanted.to > this.window.to || moved) this.requestUpdate();
	}

	openFind(replace: boolean): void {
		this.finder.open(replace);
	}
	findStep(back: boolean): void {
		this.finder.step(back);
	}
	/** Where the last selection started (the Find bar searches from it). */
	get anchor(): number {
		return this.selection[0];
	}
	/** Select `at`..`end` and scroll it into view. */
	select(at: number, end: number): void {
		const area = this.area;
		if (!area) return;
		area.setSelectionRange(at, end);
		this.selection = [at, end];
		this.scrollToLine(positionOf(this.buffer.starts, at).line - 1);
	}

	protected override firstUpdated(): void {
		const area = this.area;
		if (area) {
			// Writing a value puts the caret at its end: a module opens at its top instead.
			area.value = this.buffer.text;
			area.setSelectionRange(0, 0);
			area.scrollTop = 0;
		}
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		if (changed.has('highlighter')) this.tokens.reset();
	}

	protected override render() {
		const t = this.t;
		const area = this.area;
		const { lines, starts } = this.buffer;
		this.window = visibleWindow(area?.scrollTop ?? 0, area?.clientHeight ?? 0, lines.length);
		this.columns = this.measure.columns(area);
		const drawn = renderLines({
			lines,
			starts,
			window: this.window,
			columns: this.columns,
			tokens: this.tokens,
			highlighter: this.highlighter,
			diagnostics: this.diagnostics,
			debugLines: this.debugLines,
			find: this.find,
		});
		this.last.highlightMs = this.tokens.lastMs;
		this.last.highlightLines = this.tokens.lastLines;
		const caret = positionOf(starts, area?.selectionStart ?? this.selection[0]);
		return html`${renderCodeBar({
				procedures: this.procedures,
				current: procedureAt(this.procedures, caret.line),
				caret,
				readOnly: this.readOnly,
				t,
				reveal: (line) => this.reveal(line),
			})}${renderFind(this.find, t, this.readOnly, this.finder.actions)}${renderCodeView({
				numbers: drawn.numbers,
				lines: drawn.lines,
				scrollTop: area?.scrollTop ?? 0,
				scrollLeft: area?.scrollLeft ?? 0,
				label: this.label ? t('codePane', { module: this.label }) : t('editorTitle'),
				readOnly: this.readOnly,
				on: {
					input: (event) => this.session.input(event, this.selection),
					beforeInput: (event) => this.keys.beforeInput(event),
					compose: (event) => this.session.compose(event, this.selection),
					keydown: (event) => this.keys.keydown(event),
					scroll: () => this.onScroll(),
					moved: () => this.requestUpdate(),
					seal: () => this.session.history.seal(),
				},
			})}<p id="hint" class="sr-only">${t('codeHint')}</p>`;
	}
}

export const defineVbaCodePane = definer('office-ui-vba-code-pane', () => OfficeUiVbaCodePane);
