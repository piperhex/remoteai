import { html } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { interpolate } from 'ooxml-core/i18n';
import type { OfficeOptionControl, OptionRowHost } from './options-controls';

export interface OrderedListLabels {
	addLabel: string;
	availableLabel: string;
	removeLabel: string;
	moveUpLabel: string;
	moveDownLabel: string;
	emptyLabel: string;
}

export function orderedList(
	host: OptionRowHost,
	control: Extract<OfficeOptionControl, { kind: 'ordered-list' }>,
	disabled: boolean,
) {
	const ids = String(host.draft[control.key] ?? '')
		.split(',')
		.filter(Boolean);
	const choices = new Map(control.choices.map((choice) => [choice.value, choice.label]));
	const shown = ids.filter((id) => choices.has(id));
	const available = control.choices.filter((choice) => !ids.includes(choice.value));
	const set = (ids: string[]) => host.set(control.key, ids.join(','));
	const add = (event: Event) => {
		if (!(event.currentTarget instanceof HTMLButtonElement)) return;
		const select = event.currentTarget.parentElement?.querySelector('select');
		if (!select?.value || !choices.has(select.value) || ids.includes(select.value)) return;
		set([...ids, select.value]);
		if (!select.disabled) select.focus();
		else
			select.closest('.ordered-list')?.querySelector<HTMLElement>('li:last-child button')?.focus();
	};
	const move = (event: Event, id: string, target: string | undefined) => {
		if (!target || !(event.currentTarget instanceof HTMLButtonElement)) return;
		const button = event.currentTarget;
		set(ids.map((value) => (value === id ? target : value === target ? id : value)));
		button.focus();
	};
	const remove = (event: Event, id: string) => {
		if (!(event.currentTarget instanceof HTMLButtonElement)) return;
		const list = event.currentTarget.closest('.ordered-list');
		set(ids.filter((value) => value !== id));
		list?.querySelector('select')?.focus();
	};
	return html`<div class="ordered-list" data-key=${control.key}>
		${
			shown.length
				? html`<ol role="list" aria-label=${control.label}>
						${repeat(
							shown,
							(id) => id,
							(id, index) => {
								const command = choices.get(id) ?? id;
								const label = (text: string) => interpolate(text, { command });
								return html`<li>
									<span>${command}</span>
									<button
										type="button"
										aria-label=${label(control.moveUpLabel)}
										title=${label(control.moveUpLabel)}
										?disabled=${disabled}
										aria-disabled=${index === 0 ? 'true' : 'false'}
										@click=${(event: Event) => move(event, id, shown[index - 1])}
										>↑</button
									>
									<button
										type="button"
										aria-label=${label(control.moveDownLabel)}
										title=${label(control.moveDownLabel)}
										?disabled=${disabled}
										aria-disabled=${index === shown.length - 1 ? 'true' : 'false'}
										@click=${(event: Event) => move(event, id, shown[index + 1])}
										>↓</button
									>
									<button
										type="button"
										aria-label=${label(control.removeLabel)}
										title=${label(control.removeLabel)}
										?disabled=${disabled}
										@click=${(event: Event) => remove(event, id)}
										>×</button
									>
								</li>`;
							},
						)}
					</ol>`
				: html`<p class="desc">${control.emptyLabel}</p>`
		}
		<div class="row ordered-list-add">
			<label class="label" for=${`choices-${control.key}`}>${control.availableLabel}</label>
			<select id=${`choices-${control.key}`} ?disabled=${disabled || !available.length}>
				${repeat(
					available,
					(choice) => choice.value,
					(choice) => html`<option value=${choice.value}>${choice.label}</option>`,
				)}
			</select>
			<button type="button" ?disabled=${disabled || !available.length} @click=${add}
				>${control.addLabel}</button
			>
		</div>
	</div>`;
}
