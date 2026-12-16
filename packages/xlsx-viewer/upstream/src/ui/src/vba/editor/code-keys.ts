/**
 * The code pane's keyboard: indentation, Enter with indentation kept, undo and redo through the
 * pane's own history (the browser's would lose the edits the pane makes), Find, and the Escape
 * then Tab way out of a field where Tab indents.
 *
 * @module vba/editor/code-keys
 */
import { indent, newline, outdent, type CodeReplacement } from './code-edits';

/** What the keyboard needs from the pane. */
export interface CodeKeysHost {
	readonly area: HTMLTextAreaElement | null;
	readonly code: string;
	readonly offsets: readonly number[];
	readonly readOnly: boolean;
	replace(start: number, end: number, insert: string, select?: readonly [number, number]): void;
	undo(): void;
	redo(): void;
	openFind(replace: boolean): void;
	findStep(back: boolean): void;
	noteSelection(): void;
}

export class CodeKeys {
	/** Escape was pressed: the next Tab leaves the code instead of indenting. */
	private leaving = false;

	constructor(private readonly host: CodeKeysHost) {}

	private apply(make: typeof indent, area: HTMLTextAreaElement): void {
		const edit: CodeReplacement = make(
			this.host.code,
			this.host.offsets,
			area.selectionStart,
			area.selectionEnd,
		);
		this.host.replace(edit.start, edit.end, edit.insert, edit.select);
	}

	keydown(event: KeyboardEvent): void {
		const area = this.host.area;
		if (!area || event.isComposing) return;
		this.host.noteSelection();
		const leaving = this.leaving;
		this.leaving = false;
		const mod = event.ctrlKey || event.metaKey;
		const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
		if (key === 'Escape') {
			// Arm the way out; keep Escape from closing a dialog the editor sits in.
			event.preventDefault();
			event.stopPropagation();
			this.leaving = true;
		} else if (key === 'Tab' && !mod && !event.altKey) {
			if (leaving || this.host.readOnly) return;
			event.preventDefault();
			this.apply(event.shiftKey ? outdent : indent, area);
		} else if (key === 'Enter' && !mod && !event.altKey && !event.shiftKey) {
			if (this.host.readOnly) return;
			event.preventDefault();
			this.apply(newline, area);
		} else if (mod && !event.altKey && (key === 'z' || key === 'y')) {
			event.preventDefault();
			if (key === 'y' || event.shiftKey) this.host.redo();
			else this.host.undo();
		} else if (mod && !event.altKey && (key === 'f' || key === 'h')) {
			event.preventDefault();
			this.host.openFind(key === 'h' && !this.host.readOnly);
		} else if (key === 'F3') {
			event.preventDefault();
			this.host.findStep(event.shiftKey);
		}
	}

	/** Undo and redo from the browser's own menu or gestures go through the pane's history. */
	beforeInput(event: InputEvent): void {
		if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
			event.preventDefault();
			if (event.inputType === 'historyUndo') this.host.undo();
			else this.host.redo();
			return;
		}
		this.host.noteSelection();
	}
}
