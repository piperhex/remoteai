/**
 * The VBA editor's bottom panel: the Immediate window, errors and debugger tabs, with a
 * button that hides the panel down to its tab row (choosing a tab shows it again).
 *
 * @module vba/editor/editor-bottom
 */
import { html } from 'lit';
import type { VbaTranslate } from '../strings/index';
import { vbaGlyph } from '../icons';
import { renderImmediate } from './editor-immediate';
import type { EditorDebugger } from './debugger';
import { renderInspector } from './debug-panel';
import { renderProblems, type Problem } from './editor-panels';

export type BottomTab = 'immediate' | 'errors' | 'locals' | 'watches';

export interface BottomState {
	debug: EditorDebugger | null;
	tab: BottomTab;
	open: boolean;
	problems: readonly Problem[];
	/** Why the Immediate window cannot evaluate statements here (empty when it can). */
	immediateReason: string;
}

export interface BottomActions {
	select(tab: BottomTab): void;
	toggle(): void;
	clear(): void;
	open(problem: Problem): void;
	immediateKey(event: KeyboardEvent): void;
}

export function renderBottom(state: BottomState, t: VbaTranslate, actions: BottomActions) {
	const errors = state.problems.filter((problem) => problem.severity === 'error').length;
	const tab = (id: BottomTab, label: string) =>
		html`<button
			type="button"
			role="tab"
			id=${`tab-${id}`}
			aria-selected=${String(state.tab === id)}
			aria-controls=${`panel-${id}`}
			tabindex=${state.tab === id ? '0' : '-1'}
			@click=${() => actions.select(id)}
			>${label}</button
		>`;
	const shows = (id: BottomTab) => state.open && state.tab === id;
	const inspector = (id: 'locals' | 'watches') =>
		html`<div
			id=${`panel-${id}`}
			class="inspector"
			role="tabpanel"
			aria-labelledby=${`tab-${id}`}
			?hidden=${!shows(id)}
		>
			${shows(id) && state.debug ? renderInspector(state.debug, t, id === 'watches') : null}
		</div>`;
	return html`<div class=${state.open ? 'bottom' : 'bottom closed'} id="bottom"
		><div class="tab-row"
			><div class="tabs" role="tablist"
				>${tab('immediate', t('immediate'))}${tab(
					'errors',
					errors ? `${t('errorList')} (${errors})` : t('errorList'),
				)}${state.debug ? [tab('locals', t('locals')), tab('watches', t('watches'))] : null}</div
			><button type="button" class="clear" ?hidden=${!shows('immediate')} @click=${actions.clear}
				>${t('clearImmediate')}</button
			><button
				type="button"
				class="collapse"
				aria-expanded=${String(state.open)}
				aria-controls=${state.debug ? 'panel-immediate panel-errors panel-locals panel-watches' : 'panel-immediate panel-errors'}
				aria-label=${state.open ? t('hidePanel') : t('showPanel')}
				title=${state.open ? t('hidePanel') : t('showPanel')}
				@click=${actions.toggle}
				>${vbaGlyph(state.open ? 'collapse' : 'expand')}</button
			></div
		><div
			id="panel-immediate"
			class="immediate"
			role="tabpanel"
			aria-labelledby="tab-immediate"
			?hidden=${!shows('immediate')}
			>${renderImmediate(t, state.immediateReason, actions.immediateKey)}</div
		><div id="panel-errors" role="tabpanel" aria-labelledby="tab-errors" ?hidden=${!shows('errors')}
			>${renderProblems(state.problems, t, actions.open)}</div
		>${state.debug ? [inspector('locals'), inspector('watches')] : null}</div
	>`;
}
