/**
 * The VBA editor's panels as templates over the editor's state: the toolbar, the side (Project
 * Explorer and Properties window) and the error list.
 *
 * @module vba/editor/editor-panels
 */
import { html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { vbaGlyph, type VbaGlyph } from '../icons';
import type { DebugAction, EditorDebugger } from './debugger';
import type { VbaTranslate, VbaUiStringKey, VbaUiStrings } from '../strings/index';
import type {
	VbaDiagnosticEntry,
	VbaEditorModule,
	VbaEditorProject,
	VbaModuleKind,
} from '../types';

export interface ToolbarState {
	debug: EditorDebugger | null;
	editable: boolean;
	running: boolean;
	canUndo: boolean;
	canRedo: boolean;
	hasCode: boolean;
	module: VbaEditorModule | null;
	explorerOpen: boolean;
}

export interface ToolbarActions {
	debugAction(action: DebugAction): void;
	insert(kind: 'standard' | 'class'): void;
	remove(): void;
	undo(): void;
	redo(): void;
	find(replace: boolean): void;
	run(): void;
	reset(): void;
	toggleExplorer(): void;
}

function tool(
	glyph: VbaGlyph,
	label: string,
	enabled: boolean,
	press: () => void,
	extra: { id: string; text?: boolean; pressed?: boolean; title?: string },
): TemplateResult {
	return html`<button
		type="button"
		class=${extra.text ? 'tool with-text' : 'tool'}
		data-tool=${extra.id}
		aria-label=${extra.text ? nothing : label}
		aria-pressed=${extra.pressed === undefined ? nothing : String(extra.pressed)}
		title=${extra.title ?? label}
		tabindex="-1"
		?disabled=${!enabled}
		@click=${press}
		>${vbaGlyph(glyph, `glyph tool-${glyph}`)}${extra.text ? html`<span>${label}</span>` : nothing}</button
	>`;
}

function debugTools(state: ToolbarState, t: VbaTranslate, actions: ToolbarActions) {
	const debug = state.debug;
	if (!debug) return nothing;
	const paused = !!debug.snapshot;
	const point = debug.lastPoint;
	const button = (
		glyph: VbaGlyph,
		key: VbaUiStringKey,
		action: DebugAction,
		shortcut: string,
		enabled: boolean,
	) =>
		tool(glyph, t(key), enabled, () => actions.debugAction(action), {
			id: glyph,
			title: `${t(key)} (${shortcut})`,
		});
	return html`${button('pause', 'pauseRun', 'pause', 'Ctrl+Break', debug.running && !paused)}
		${button('stepInto', 'stepInto', 'stepInto', 'F8', paused || (!state.running && state.hasCode))}
		${button('stepOver', 'stepOver', 'stepOver', 'Shift+F8', paused)}
		${button('stepOut', 'stepOut', 'stepOut', 'Ctrl+Shift+F8', paused)}
		<span class="separator" role="separator" aria-orientation="vertical"></span>
		${button('breakpoint', 'toggleBreakpoint', 'toggle', 'F9', !state.running && state.hasCode)}
		${button('clearBreakpoints', 'clearBreakpoints', 'clear', 'Ctrl+Shift+F9', !state.running && !!debug.breakpoints.length)}
		<span role="status" class="breakpoint-note"
			>${point ? t(point.added ? 'breakpointSet' : 'breakpointRemoved', { module: point.module, line: point.line }) : ''}</span
		>`;
}

export function renderToolbar(state: ToolbarState, t: VbaTranslate, actions: ToolbarActions) {
	const frame = state.debug?.snapshot?.stack[0];
	const removable =
		state.editable && !!state.module && !state.module.readOnly && state.module.kind !== 'document';
	const removeTitle =
		state.module?.kind === 'document'
			? t('cannotRemoveDocument')
			: t('removeModule', { module: state.module?.name ?? '' });
	return html`<div class="toolbar" role="toolbar" aria-label=${t('toolbar')}
		>${tool('explorer', t('showExplorer'), true, actions.toggleExplorer, {
			id: 'explorer',
			pressed: state.explorerOpen,
		})}<span class="separator" role="separator" aria-orientation="vertical"></span>${tool(
			'module',
			`${t('insert')}: ${t('insertModule')}`,
			state.editable,
			() => actions.insert('standard'),
			{
				id: 'insert-module',
			},
		)}${tool(
			'class',
			`${t('insert')}: ${t('insertClassModule')}`,
			state.editable,
			() => actions.insert('class'),
			{
				id: 'insert-class',
			},
		)}${tool(
			'remove',
			t('removeModule', { module: state.module?.name ?? '' }),
			removable,
			actions.remove,
			{
				id: 'remove',
				title: removeTitle,
			},
		)}<span class="separator" role="separator" aria-orientation="vertical"></span
		>${tool('undo', t('undo'), state.editable && state.canUndo, actions.undo, { id: 'undo' })}${tool(
			'redo',
			t('redo'),
			state.editable && state.canRedo,
			actions.redo,
			{ id: 'redo' },
		)}${tool('find', t('find'), state.hasCode, () => actions.find(false), { id: 'find' })}${tool(
			'find',
			t('replace'),
			state.hasCode && state.editable,
			() => actions.find(true),
			{ id: 'replace', text: true },
		)}<span class="separator" role="separator" aria-orientation="vertical"></span>${tool(
			'run',
			frame ? t('continueRun') : t('runSub'),
			!!frame || (state.hasCode && !state.running),
			actions.run,
			{
				id: 'run',
				text: true,
				title: frame ? `${t('continueRun')} (F5)` : t('runShortcut'),
			},
		)}${debugTools(state, t, actions)}${tool('reset', t('reset'), state.running, actions.reset, { id: 'reset' })}${
			state.running
				? html`<span class="running" role="status"
						>${frame ? t('pausedAt', { procedure: frame.procedure, line: frame.line }) : t('running')}</span
					>`
				: nothing
		}</div
	>`;
}

const KIND_LABEL: Record<VbaModuleKind, VbaUiStringKey> = {
	standard: 'kindStandard',
	class: 'kindClass',
	document: 'kindDocument',
	form: 'kindForm',
};

export interface PropertiesState {
	module: VbaEditorModule;
	draft: string;
	error: string;
	editable: boolean;
}

export function renderProperties(
	state: PropertiesState,
	t: VbaTranslate,
	actions: { input(name: string): void; commit(): void; revert(): void },
) {
	const { module } = state;
	return html`<section class="properties" aria-labelledby="properties-title"
		><h3 id="properties-title">${t('properties', { module: module.name })}</h3
		><div class="property"
			><label for="module-name">${t('nameProperty')}</label
			><input
				id="module-name"
				type="text"
				autocomplete="off"
				spellcheck="false"
				maxlength="31"
				?readonly=${!state.editable || module.readOnly || module.kind === 'document'}
				aria-invalid=${state.error ? 'true' : 'false'}
				aria-describedby=${state.error ? 'module-name-error' : nothing}
				.value=${live(state.draft)}
				@input=${(event: Event) => actions.input((event.target as HTMLInputElement).value)}
				@change=${() => actions.commit()}
				@keydown=${(event: KeyboardEvent) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						actions.commit();
					} else if (event.key === 'Escape' && state.draft !== module.name) {
						event.preventDefault();
						event.stopPropagation();
						actions.revert();
					}
				}} /></div
		>${state.error ? html`<p id="module-name-error" class="error" role="alert">${state.error}</p>` : nothing}<p
			class="kind"
			>${t(KIND_LABEL[module.kind] ?? 'kindStandard')}</p
		></section
	>`;
}

export interface SideState {
	project: VbaEditorProject | null;
	/** The selected module's id, and the module itself (null when none). */
	selected: string;
	module: VbaEditorModule | null;
	open: boolean;
	locale: string;
	strings: Partial<VbaUiStrings> | null;
	draft: string | null;
	error: string;
	editable: boolean;
}

export interface SideActions {
	select(module: string): void;
	open(module: string): void;
	input(name: string): void;
	commit(): void;
	revert(): void;
}

/** The side of the window: the Project Explorer above the Properties window. */
export function renderSide(state: SideState, t: VbaTranslate, actions: SideActions) {
	const { module } = state;
	const name = state.project?.name ?? '';
	return html`<div class="side" id="side" ?hidden=${!state.open}
		><section class="explorer" aria-labelledby="explorer-title"
			><h3 id="explorer-title">${t('projectExplorer', { project: name })}</h3
			><office-ui-vba-project-tree
				.project=${state.project}
				.selected=${state.selected}
				.locale=${state.locale}
				.strings=${state.strings}
				@office-vba-module-select=${(event: CustomEvent<{ module: string }>) =>
					actions.select(event.detail.module)}
				@office-vba-module-open=${(event: CustomEvent<{ module: string }>) =>
					actions.open(event.detail.module)}
			></office-ui-vba-project-tree></section
		>${
			module
				? renderProperties(
						{
							module,
							draft: state.draft ?? module.name,
							error: state.error,
							editable: state.editable,
						},
						t,
						actions,
					)
				: nothing
		}</div
	>`;
}

export interface Problem extends VbaDiagnosticEntry {
	module: VbaEditorModule;
}

const SEVERITY: Record<VbaDiagnosticEntry['severity'], VbaUiStringKey> = {
	error: 'severityError',
	warning: 'severityWarning',
	info: 'severityInfo',
};

/** "Module1: Line 16, column 9", built here so template whitespace never reaches the text. */
const where = (problem: Problem, t: VbaTranslate): string =>
	`${problem.module.name}: ${t('problemAt', { line: problem.line, column: problem.column })}`;

/** The error list shows at most this many problems, then how many more there are. */
export const MAX_PROBLEMS = 200;

/** The label of a severity; an unknown one reads as an error. */
export const severityLabel = (severity: string, t: VbaTranslate): string =>
	t(SEVERITY[severity as VbaDiagnosticEntry['severity']] ?? 'severityError');

export function renderProblems(
	problems: readonly Problem[],
	t: VbaTranslate,
	open: (problem: Problem) => void,
) {
	if (!problems.length) return html`<p class="empty">${t('noProblems')}</p>`;
	const more = problems.length - MAX_PROBLEMS;
	return html`<ul class="problems"
		>${problems.slice(0, MAX_PROBLEMS).map(
			(problem) =>
				html`<li
					><button
						type="button"
						class=${`problem ${Object.hasOwn(SEVERITY, problem.severity) ? problem.severity : 'error'}`}
						@click=${() => open(problem)}
						><span class="severity">${severityLabel(problem.severity, t)}</span
						><span class="where">${where(problem, t)}</span
						><span class="message">${problem.message}</span></button
					></li
				>`,
		)}${more > 0 ? html`<li class="more">${t('moreProblems', { count: more })}</li>` : ''}</ul
	>`;
}
