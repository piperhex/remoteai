/**
 * Find and Replace within the module the code pane shows: the state (query, options, matches,
 * the current match) and the bar's template. The pane applies the edits it returns, so they go
 * through its undo history.
 *
 * @module vba/editor/code-find
 */
import { html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import type { VbaTranslate } from '../strings/index';
import { findAll } from './code-text';

export interface CodeFindState {
	open: boolean;
	replace: boolean;
	query: string;
	replacement: string;
	matchCase: boolean;
	wholeWord: boolean;
	/** Start offsets of the matches in the pane's text. */
	matches: readonly number[];
	/** Index into `matches` of the selected match, or -1. */
	current: number;
	/** What the status announces after a Replace All (`3 replaced`), until the query changes. */
	note: string;
}

export const closedFind: CodeFindState = {
	open: false,
	replace: false,
	query: '',
	replacement: '',
	matchCase: false,
	wholeWord: false,
	matches: [],
	current: -1,
	note: '',
};

/** The state with its matches recomputed for `text`, keeping the current match near `caret`. */
export function refind(state: CodeFindState, text: string, caret: number): CodeFindState {
	const matches = state.open ? findAll(text, state.query, state) : [];
	const current = matches.length
		? Math.max(
				0,
				matches.findIndex((at) => at >= caret),
			)
		: -1;
	return { ...state, matches, current };
}

/**
 * Replace All as one edit, from the first match to the end of the last: every match counts, not
 * only the ones the pane highlights (those are capped).
 */
export function replaceAllEdit(
	text: string,
	state: CodeFindState,
): { at: number; removed: string; inserted: string; count: number } | null {
	const matches = findAll(text, state.query, state, Number.POSITIVE_INFINITY);
	const first = matches[0];
	if (first === undefined) return null;
	const end = (matches.at(-1) ?? first) + state.query.length;
	let inserted = '';
	let from = first;
	for (const at of matches) {
		inserted += text.slice(from, at) + state.replacement;
		from = at + state.query.length;
	}
	return { at: first, removed: text.slice(first, end), inserted, count: matches.length };
}

/** The match after (or before) `caret`, wrapping around. */
export function step(state: CodeFindState, caret: number, back: boolean): CodeFindState {
	const { matches } = state;
	if (!matches.length) return { ...state, current: -1 };
	let index: number;
	if (back) {
		index = -1;
		for (let at = matches.length - 1; at >= 0; at--)
			if ((matches[at] ?? 0) < caret) {
				index = at;
				break;
			}
		if (index < 0) index = matches.length - 1;
	} else {
		index = matches.findIndex((at) => at >= caret);
		if (index < 0) index = 0;
	}
	return { ...state, current: index };
}

/** The status line: `2 of 5`, `No matches`, or the Replace All note. */
export function findStatus(state: CodeFindState, t: VbaTranslate): string {
	if (state.note) return state.note;
	if (!state.query) return '';
	if (!state.matches.length) return t('noMatches');
	return t('matchCount', { current: state.current + 1, total: state.matches.length });
}

export interface CodeFindActions {
	change(next: Partial<CodeFindState>): void;
	step(back: boolean): void;
	replaceOne(): void;
	replaceAll(): void;
	close(): void;
}

export function renderFind(
	state: CodeFindState,
	t: VbaTranslate,
	readOnly: boolean,
	actions: CodeFindActions,
) {
	if (!state.open) return nothing;
	const onKey = (event: KeyboardEvent) => {
		if (event.isComposing) return;
		if (event.key === 'Enter' || event.key === 'F3') {
			event.preventDefault();
			actions.step(event.shiftKey);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			actions.close();
		}
	};
	const none = !state.matches.length || readOnly;
	return html`<div class="find" role="search" aria-label=${t('find')} @keydown=${onKey}
		><label
			><span>${t('findWhat')}</span
			><input
				class="find-query"
				type="text"
				autocomplete="off"
				spellcheck="false"
				aria-describedby="find-status"
				.value=${live(state.query)}
				@input=${(event: Event) =>
					actions.change({ query: (event.target as HTMLInputElement).value, note: '' })} /></label
		>${
			state.replace
				? html`<label
						><span>${t('replaceWith')}</span
						><input
							class="find-replacement"
							type="text"
							autocomplete="off"
							spellcheck="false"
							.value=${live(state.replacement)}
							@input=${(event: Event) =>
								actions.change({ replacement: (event.target as HTMLInputElement).value })}
					/></label>`
				: nothing
		}<label class="check"
			><input
				type="checkbox"
				.checked=${live(state.matchCase)}
				@change=${(event: Event) =>
					actions.change({ matchCase: (event.target as HTMLInputElement).checked, note: '' })}
			/><span>${t('matchCase')}</span></label
		><label class="check"
			><input
				type="checkbox"
				.checked=${live(state.wholeWord)}
				@change=${(event: Event) =>
					actions.change({ wholeWord: (event.target as HTMLInputElement).checked, note: '' })}
			/><span>${t('wholeWord')}</span></label
		><button
			type="button"
			data-action="find-previous"
			?disabled=${!state.matches.length}
			@click=${() => actions.step(true)}
			>${t('findPrevious')}</button
		><button
			type="button"
			data-action="find-next"
			?disabled=${!state.matches.length}
			@click=${() => actions.step(false)}
			>${t('findNext')}</button
		>${
			state.replace
				? html`<button
							type="button"
							data-action="replace"
							?disabled=${none}
							@click=${actions.replaceOne}
							>${t('replace')}</button
						><button
							type="button"
							data-action="replace-all"
							?disabled=${none}
							@click=${actions.replaceAll}
							>${t('replaceAll')}</button
						>`
				: nothing
		}<span id="find-status" class="find-status" role="status" aria-live="polite"
			>${findStatus(state, t)}</span
		><button
			type="button"
			class="find-close"
			aria-label=${t('closeFind')}
			title=${t('closeFind')}
			@click=${actions.close}
			>×</button
		></div
	>`;
}
