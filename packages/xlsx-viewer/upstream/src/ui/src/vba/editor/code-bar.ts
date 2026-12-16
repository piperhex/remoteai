/**
 * The code window's top row, as in the Visual Basic Editor: the Object box ("(General)" and the
 * objects whose events the module handles) beside the Procedure box (the procedures of the chosen
 * object), then the caret position. Choosing an object goes to its first procedure; choosing a
 * procedure goes to it. DOM-free decisions plus the row's template.
 *
 * @module vba/editor/code-bar
 */
import { html, nothing } from 'lit';
import type { VbaTranslate } from '../strings/index';
import type { VbaProcedureEntry } from '../types';

/** The objects the Object box lists after "(General)": each procedure's `object`, sorted. */
export function procedureObjects(procedures: readonly VbaProcedureEntry[]): string[] {
	const seen = new Set<string>();
	for (const entry of procedures) if (entry.object) seen.add(entry.object);
	const collator = new Intl.Collator(undefined, { sensitivity: 'base' });
	return [...seen].sort((a, b) => collator.compare(a, b));
}

/** The procedures of `object` (`''` is "(General)": the procedures that handle no object's event). */
export function proceduresOf(
	procedures: readonly VbaProcedureEntry[],
	object: string,
): VbaProcedureEntry[] {
	return procedures.filter((entry) => (entry.object ?? '') === object);
}

/** What the Procedure box shows for `entry`: an event handler without its `Object_` prefix. */
export function procedureLabel(entry: VbaProcedureEntry): string {
	const prefix = entry.object ? `${entry.object}_` : '';
	const name =
		prefix && entry.name.toLowerCase().startsWith(prefix.toLowerCase())
			? entry.name.slice(prefix.length)
			: entry.name;
	return entry.kind ? `${name} (${entry.kind})` : name;
}

export interface CodeBarInput {
	procedures: readonly VbaProcedureEntry[];
	/** The procedure the caret is in, or null in the declarations. */
	current: VbaProcedureEntry | null;
	caret: { line: number; column: number };
	readOnly: boolean;
	t: VbaTranslate;
	/** Go to a 1-based line. */
	reveal(line: number): void;
}

export function renderCodeBar(input: CodeBarInput) {
	const { procedures, current, t } = input;
	const object = current?.object ?? '';
	const objects = procedureObjects(procedures);
	const listed = proceduresOf(procedures, object);
	const pickObject = (event: Event) => {
		const value = (event.target as HTMLSelectElement).value;
		input.reveal(value ? (proceduresOf(procedures, value)[0]?.line ?? 1) : 1);
	};
	return html`<div class="bar"
		><select class="object" aria-label=${t('object')} @change=${pickObject}
			><option value="" ?selected=${!object}>${t('general')}</option
			>${objects.map(
				(name) => html`<option value=${name} ?selected=${name === object}>${name}</option>`,
			)}</select
		><select
			class="procedure"
			aria-label=${t('procedure')}
			@change=${(event: Event) =>
				input.reveal(Number((event.target as HTMLSelectElement).value) || 1)}
			>${
				object
					? nothing
					: html`<option value="0" ?selected=${!current}>${t('declarations')}</option>`
			}${listed.map(
				(entry) =>
					html`<option value=${entry.line} ?selected=${entry === current}
						>${procedureLabel(entry)}</option
					>`,
			)}</select
		><span class="position">${t('position', input.caret)}</span>${
			input.readOnly ? html`<span class="read-only">${t('readOnly')}</span>` : nothing
		}</div
	>`;
}
