import { html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import type { VbaDebugLocal } from 'ooxml-core/vba/run';
import { vbaGlyph } from '../icons';
import type { VbaTranslate } from '../strings/index';
import type { EditorDebugger } from './debugger';

const TYPES: Readonly<Record<number, string>> = {
	0: 'Empty',
	1: 'Null',
	2: 'Integer',
	3: 'Long',
	4: 'Single',
	5: 'Double',
	6: 'Currency',
	7: 'Date',
	8: 'String',
	10: 'Error',
	11: 'Boolean',
	14: 'Decimal',
	17: 'Byte',
	20: 'LongLong',
};

function display(local: VbaDebugLocal) {
	if (local.vt === 8) {
		const odd =
			local.tailByte === undefined
				? ''
				: ` + &H${local.tailByte.toString(16).toUpperCase().padStart(2, '0')}`;
		return JSON.stringify(local.value) + (local.truncated ? '…' : odd);
	}
	if (local.vt === 11) return local.value ? 'True' : 'False';
	return String(local.value ?? TYPES[local.vt]);
}

function variables(debug: EditorDebugger, t: VbaTranslate, watched: boolean) {
	const frame = debug.current;
	const names = watched
		? [...debug.watches.values()]
		: (frame?.locals.map((item) => item.name) ?? []);
	if (watched && !names.length) return html`<p>${t('noWatches')}</p>`;
	const locals = new Map(frame?.locals.map((item) => [item.name.toLowerCase(), item]));
	return html`<table aria-label=${t(watched ? 'watches' : 'locals')}>
		<thead
			><tr
				><th scope="col">${t('localName')}</th><th scope="col">${t('localValue')}</th>
				<th scope="col">${t('localType')}</th></tr
			></thead
		>
		<tbody
			>${names.map((name) => {
				const key = name.toLowerCase();
				const item = locals.get(key);
				const pinned = debug.watches.has(key);
				const title = t(pinned ? 'removeWatch' : 'addWatch', { name });
				return html`<tr
					><th scope="row"
						><button
							type="button"
							class="watch-toggle"
							aria-label=${title}
							title=${title}
							?disabled=${!pinned && debug.watches.size >= 64}
							aria-pressed=${String(pinned)}
							@click=${() => debug.watch(name)}
							>${pinned ? vbaGlyph('close') : html`<span aria-hidden="true">+</span>`}</button
						><bdi>${name}</bdi></th
					>
					<td><bdi>${item ? display(item) : t('notAvailable')}</bdi></td>
					<td>${item ? TYPES[item.vt] : ''}</td></tr
				>`;
			})}</tbody
		>
	</table>`;
}

/** The inspected frame is independent of the running frame. Only names are retained between pauses. */
export function renderInspector(debug: EditorDebugger, t: VbaTranslate, watched: boolean) {
	const snapshot = debug.snapshot;
	const frame = debug.current;
	if (!snapshot || !frame) return html`<p>${t('pauseToInspect')}</p>`;
	const origin = snapshot.deferredFrom;
	return html`<div class="debug-stack">
			<label
				>${t('callStack')}<select
					.value=${live(String(debug.frame))}
					@change=${(event: Event) => debug.select((event.currentTarget as HTMLSelectElement).selectedIndex)}
				>
					${snapshot.stack.map(
						(item, index) =>
							html`<option value=${String(index)} ?selected=${debug.frame === index}
								>${item.module}.${item.procedure} ·
								${t('position', { line: item.line, column: item.column })}</option
							>`,
					)}
				</select></label
			>
			${snapshot.reason === 'assert' || snapshot.reason === 'stop' ? html`<code>${snapshot.reason === 'assert' ? 'Debug.Assert' : 'Stop'}</code>` : nothing}
			${origin ? t('deferredAt', { procedure: origin.procedure, line: origin.line }) : nothing}
			${snapshot.stackTruncated || frame.localsTruncated ? t('incompleteSnapshot') : nothing} </div
		>${variables(debug, t, watched)}`;
}
