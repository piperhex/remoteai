/**
 * What the code pane's Find bar does: open it on the selection, step through matches, replace one
 * or all. The edits go through the pane's `replace`, so they join its undo history.
 *
 * @module vba/editor/code-find-actions
 */
import type { VbaTranslate } from '../strings/index';
import {
	refind,
	replaceAllEdit,
	step,
	type CodeFindActions,
	type CodeFindState,
} from './code-find';

/** What the actions need from the pane. */
export interface CodeFindHost {
	readonly area: HTMLTextAreaElement | null;
	readonly code: string;
	readonly readOnly: boolean;
	readonly t: VbaTranslate;
	readonly renderRoot: HTMLElement | DocumentFragment;
	find: CodeFindState;
	/** Where the last selection started. */
	readonly anchor: number;
	/** Select `at`..`end` and scroll it into view. */
	select(at: number, end: number): void;
	replace(start: number, end: number, insert: string, select?: readonly [number, number]): void;
	focusCode(): void;
}

export class CodeFindController {
	constructor(private readonly host: CodeFindHost) {}

	open(replace: boolean): void {
		const { area, code } = this.host;
		const picked = area ? code.slice(area.selectionStart, area.selectionEnd) : '';
		const query = picked && !picked.includes('\n') ? picked : this.host.find.query;
		this.host.find = refind(
			{ ...this.host.find, open: true, replace, query, note: '' },
			code,
			this.host.anchor,
		);
		const field = this.host.renderRoot.querySelector<HTMLInputElement>('.find-query');
		field?.select();
		field?.focus();
	}

	step(back: boolean): void {
		const area = this.host.area;
		const caret = back ? (area?.selectionStart ?? 0) : (area?.selectionEnd ?? 0);
		if (!this.host.find.open || !this.host.find.query) return this.open(false);
		this.host.find = step(this.host.find, caret, back);
		this.selectMatch();
	}

	private selectMatch(): void {
		const { find } = this.host;
		const at = find.matches[find.current];
		if (at !== undefined) this.host.select(at, at + find.query.length);
	}

	private replaceOne(): void {
		const { find } = this.host;
		const at = find.matches[find.current];
		if (at === undefined) return;
		this.host.replace(at, at + find.query.length, find.replacement);
		this.host.find = step(this.host.find, at + find.replacement.length, false);
		this.selectMatch();
	}

	private replaceAll(): void {
		const edit = this.host.readOnly ? null : replaceAllEdit(this.host.code, this.host.find);
		if (!edit) return;
		this.host.replace(edit.at, edit.at + edit.removed.length, edit.inserted, [edit.at, edit.at]);
		this.host.find = {
			...this.host.find,
			note: this.host.t('replacedCount', { count: edit.count }),
		};
	}

	/** The Find bar's callbacks. */
	get actions(): CodeFindActions {
		return {
			change: (next) => {
				this.host.find = refind({ ...this.host.find, ...next }, this.host.code, this.host.anchor);
				// Searching as you type: the first match from the caret is selected.
				if (next.query !== undefined) this.selectMatch();
			},
			step: (back) => this.step(back),
			replaceOne: () => this.replaceOne(),
			replaceAll: () => this.replaceAll(),
			close: () => {
				this.host.find = { ...this.host.find, open: false, matches: [], current: -1 };
				this.host.focusCode();
			},
		};
	}
}
