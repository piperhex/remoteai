// @mention typeahead for a comment or reply box (a textarea). The people come from the host's
// directory provider (`customization.people`); without one nothing is attached and `@` is plain
// text. The box follows its text so a mention survives edits around it and is dropped when its
// label is edited, the same rule the file writer applies to imported mentions.
import {
	PEOPLE_RESULT_LIMIT,
	normalizePersonRecords,
	type PeopleDirectoryProvider,
	type PersonRecord,
} from 'ooxml-core/embedding';
import {
	commentMentionSpans,
	moveSpans,
	type CommentMention,
	type CommentMessage,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { insertMention, mentionQueryAt, type OfficeCommentMention } from '../../comments/mentions';
import { nextId } from './fields';

/** Quiet time after the last key before the directory is asked. */
export const MENTION_SEARCH_DELAY = 150;

type Origin = 'file' | 'added' | 'new';
type Tracked = OfficeCommentMention & { origin: Origin };

export interface MentionBox {
	/** The suggestion list and its status line: put them right after the box's field. */
	elements: HTMLElement[];
	/** The mentions added in this box and the earlier session, positioned in its text; undefined without a directory. */
	added(): CommentMention[] | undefined;
}

/**
 * Attaches the typeahead to `area` when the host gave a people directory. `message` seeds the
 * mentions the comment already has.
 */
export function attachMentions(
	ctx: EditorContext,
	area: HTMLTextAreaElement,
	message: CommentMessage | undefined,
	directory: PeopleDirectoryProvider | undefined,
): MentionBox {
	if (!directory) return { elements: [], added: () => undefined };
	const doc = area.ownerDocument;
	const accounts = new Map<string, { userId?: string; providerId?: string }>();
	let tracked: Tracked[] = [];
	if (message) {
		const added = message.mentions ?? [];
		tracked = commentMentionSpans(message).map((span, index) => {
			const id = `${span.origin}:${index}`;
			if (span.origin === 'added') {
				const source = added.find((m) => m.start === span.start && m.length === span.length);
				accounts.set(id, {
					...(source?.userId ? { userId: source.userId } : {}),
					...(source?.providerId ? { providerId: source.providerId } : {}),
				});
			}
			return {
				start: span.start,
				length: span.length,
				id,
				name: span.name,
				origin: span.origin,
			};
		});
	}
	let before = area.value;

	const listId = nextId('mentions');
	const list = doc.createElement('div');
	list.className = 'xve-mention-list';
	list.id = listId;
	list.setAttribute('role', 'listbox');
	list.setAttribute('aria-label', ctx.t('People to mention'));
	list.hidden = true;
	const status = doc.createElement('div');
	status.className = 'xve-visually-hidden';
	status.setAttribute('role', 'status');
	// The pattern the Teams composer uses: a textarea cannot take the combobox role.
	area.setAttribute('aria-autocomplete', 'list');
	area.setAttribute('aria-haspopup', 'listbox');

	let people: PersonRecord[] = [];
	let active = -1;
	let seq = 0;
	let abort: AbortController | undefined;
	let lastQuery: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let composing = false;

	const close = () => {
		seq += 1;
		clearTimeout(timer);
		timer = undefined;
		abort?.abort();
		abort = undefined;
		lastQuery = undefined;
		people = [];
		active = -1;
		list.hidden = true;
		list.replaceChildren();
		area.removeAttribute('aria-controls');
		area.removeAttribute('aria-activedescendant');
	};
	const mark = () => {
		list.querySelectorAll('[role="option"]').forEach((option, index) => {
			option.setAttribute('aria-selected', String(index === active));
		});
		const current = list.children[active];
		if (current) {
			area.setAttribute('aria-activedescendant', current.id);
			current.scrollIntoView?.({ block: 'nearest' });
		} else area.removeAttribute('aria-activedescendant');
	};
	const pick = (person: PersonRecord) => {
		const caret = area.selectionStart ?? area.value.length;
		const id = `new:${person.id}`;
		accounts.set(id, {
			...(person.userId ? { userId: person.userId } : {}),
			...(person.providerId ? { providerId: person.providerId } : {}),
		});
		const result = insertMention(area.value, tracked, caret, { id, name: person.displayName });
		tracked = result.mentions.map((m) =>
			'origin' in m ? (m as Tracked) : { ...m, origin: 'new' as const },
		);
		area.value = result.text;
		before = result.text;
		area.setSelectionRange(result.caret, result.caret);
		close();
		area.focus();
	};
	const show = (found: PersonRecord[]) => {
		people = found;
		list.replaceChildren();
		found.forEach((person, index) => {
			const option = doc.createElement('div');
			option.id = `${listId}-${index}`;
			option.className = 'xve-mention-option';
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', 'false');
			const name = doc.createElement('span');
			name.textContent = person.displayName;
			option.append(name);
			if (person.email) {
				const email = doc.createElement('span');
				email.className = 'xve-mention-email';
				email.textContent = ` ${person.email}`;
				option.append(email);
			}
			option.addEventListener('mousedown', (event) => event.preventDefault());
			// The list sits in the box's label: a click must not bubble there and re-click the box.
			option.addEventListener('click', (event) => {
				event.preventDefault();
				event.stopPropagation();
				pick(person);
			});
			list.append(option);
		});
		active = found.length ? 0 : -1;
		list.hidden = !found.length;
		if (found.length) area.setAttribute('aria-controls', listId);
		else area.removeAttribute('aria-controls');
		status.textContent = found.length
			? ctx.t('People found: {count}. Use the up and down arrow keys to choose one.', {
					count: found.length,
				})
			: ctx.t('No people found.');
		mark();
	};
	const update = () => {
		const query = mentionQueryAt(area.value, area.selectionStart ?? area.value.length);
		if (!query) return close();
		if (query.query === lastQuery && !list.hidden) return;
		lastQuery = query.query;
		abort?.abort();
		clearTimeout(timer);
		const mine = ++seq;
		const controller = (abort = new AbortController());
		timer = setTimeout(() => void search(query.query, mine, controller), MENTION_SEARCH_DELAY);
	};
	const search = (text: string, mine: number, controller: AbortController) =>
		(async () => {
			try {
				const raw = await directory.search({
					query: text,
					limit: PEOPLE_RESULT_LIMIT,
					signal: controller.signal,
				});
				if (mine === seq) show(normalizePersonRecords(raw));
			} catch {
				if (mine === seq) show([]);
			}
		})();

	area.addEventListener('input', () => {
		tracked = moveSpans(before, area.value, tracked);
		before = area.value;
		if (!composing) update();
	});
	area.addEventListener('compositionstart', () => (composing = true));
	area.addEventListener('compositionend', () => {
		composing = false;
		update();
	});
	area.addEventListener('click', update);
	// The caret has moved by the time a navigation key is released.
	area.addEventListener('keyup', (event) => {
		if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key))
			update();
	});
	area.addEventListener('blur', close);
	area.addEventListener('keydown', (event) => {
		if (event.isComposing || event.keyCode === 229) return;
		if (list.hidden) return;
		const count = people.length;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!count) return;
			active = (active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
			mark();
		} else if ((event.key === 'Enter' || event.key === 'Tab') && people[active]) {
			pick(people[active]!);
		} else if (event.key === 'Escape') {
			close();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	});

	return {
		elements: [list, status],
		added: () =>
			tracked
				.filter((m) => m.origin !== 'file')
				.map((m) => ({
					start: m.start,
					length: m.length,
					name: m.name ?? '',
					...(accounts.get(m.id ?? '') ?? {}),
				})),
	};
}
