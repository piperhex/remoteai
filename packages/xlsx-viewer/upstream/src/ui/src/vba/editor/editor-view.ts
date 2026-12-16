/**
 * The VBA editor window's layout: the title bar, the toolbar, the side panel and the code panes
 * with a splitter between them, then a splitter and the bottom panel. The editor builds the parts;
 * this places them and sizes the side and the bottom from the splitters.
 *
 * @module vba/editor/editor-view
 */
import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { vbaGlyph } from '../icons';
import type { VbaTranslate, VbaUiStrings } from '../strings/index';
import type { VbaEditorModule, VbaHighlighter } from '../types';
import { renderSplitter } from './editor-splitters';

export const SIDE_SIZE = { min: 160, max: 640, initial: 256 };
export const BOTTOM_SIZE = { min: 64, max: 640, initial: 144 };

export interface EditorViewInput {
	t: VbaTranslate;
	modal: boolean;
	title: string;
	toolbar: TemplateResult;
	banner: string;
	side: TemplateResult;
	explorerOpen: boolean;
	sideWidth: number;
	bottomHeight: number;
	bottomOpen: boolean;
	panes: TemplateResult;
	bottom: TemplateResult;
	close(): void;
	resizeSide(value: number): void;
	resizeBottom(value: number): void;
	codeChange(event: Event): void;
}

export interface CodePanesInput {
	debug: import('./debugger').EditorDebugger | null;
	running: boolean;
	t: VbaTranslate;
	locked: boolean;
	active: string;
	modules: readonly VbaEditorModule[];
	editable: boolean;
	locale: string;
	strings: Partial<VbaUiStrings> | null;
	highlighter: VbaHighlighter | null;
}

/** A code pane per opened module (only the active one shows), or the notice when none does. */
export function renderPanes(input: CodePanesInput): TemplateResult {
	const { t } = input;
	const shown = input.modules.some((module) => module.id === input.active);
	return html`${
		input.locked
			? html`<div class="notice" role="note"
					><strong>${t('lockedTitle')}</strong><p>${t('lockedMessage')}</p></div
				>`
			: shown
				? nothing
				: html`<p class="notice" role="note">${t('noModule')}</p>`
	}${repeat(
		input.modules,
		(module) => module.id,
		(module) =>
			html`<office-ui-vba-code-pane
				data-module=${module.id}
				?hidden=${module.id !== input.active}
				?read-only=${!input.editable || module.readOnly}
				label=${module.name}
				locale=${input.locale}
				.strings=${input.strings}
				.value=${module.source}
				.highlighter=${input.highlighter}
				.procedures=${module.procedures ?? []}
				.diagnostics=${module.diagnostics ?? []}
				.debugLines=${
					input.debug
						? {
								points: new Set(
									input.debug.breakpoints
										.filter((p) => p.module === module.name)
										.map((p) => p.line),
								),
								current:
									input.debug.current?.module.toLowerCase() === module.name.toLowerCase()
										? input.debug.current.line
										: 0,
								...(!input.running && {
									toggle: (line: number) => input.debug?.toggle(module.name, line),
								}),
							}
						: null
				}
			></office-ui-vba-code-pane>`,
	)}`;
}

export function renderEditorView(input: EditorViewInput): TemplateResult {
	const { t } = input;
	const sizes = `--_side: ${input.sideWidth}px; --_bottom: ${input.bottomHeight}px`;
	return html`<div
		class="window"
		role=${input.modal ? 'dialog' : 'region'}
		aria-modal=${input.modal ? 'true' : nothing}
		aria-labelledby="title"
		style=${sizes}
		><header class="title"
			><h2 id="title">${input.title}</h2>${
				input.modal
					? html`<button
							type="button"
							class="close"
							aria-label=${t('close')}
							title=${t('close')}
							@click=${input.close}
							>${vbaGlyph('close')}</button
						>`
					: nothing
			}</header
		>${input.toolbar}<slot name="macro-trust"></slot>${
			input.banner ? html`<p class="banner" role="note">${input.banner}</p>` : nothing
		}<div class="body"
			>${input.side}${
				input.explorerOpen
					? renderSplitter({
							orientation: 'vertical',
							value: input.sideWidth,
							...SIDE_SIZE,
							label: t('resizeExplorer'),
							controls: 'side',
							change: input.resizeSide,
						})
					: nothing
			}<div class="panes" @office-vba-code-change=${input.codeChange}>${input.panes}</div></div
		>${
			input.bottomOpen
				? renderSplitter({
						orientation: 'horizontal',
						value: input.bottomHeight,
						...BOTTOM_SIZE,
						label: t('resizeBottom'),
						controls: 'bottom',
						inverted: true,
						change: input.resizeBottom,
					})
				: nothing
		}${input.bottom}</div
	>`;
}
