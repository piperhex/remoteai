import { diffText } from '../../text/text-diff';
import { NS, children, first, type XmlElement } from '../../xml/index';
import { sanitizeMentions } from '../edit/comment-mentions';
import type { CommentMessage } from '../model';
import type { PersonRegistry } from './comment-persons';
import type { CommentIds } from './comment-ids';

/** Keep mentions whose text survives; move their UTF-16 offsets with edits around them. */
export function patchCommentMentions(
	node: XmlElement,
	before: string,
	message: CommentMessage,
	ids: CommentIds,
	commentId: string,
	preserveIds: boolean,
): void {
	const container = first(node, 'mentions', NS.tc);
	if (!container) return;
	const changes = diffText(before, message.text);
	children(container, 'mention', NS.tc).forEach((mention, index) => {
		const start = Number(mention.getAttribute('startIndex'));
		const length = Number(mention.getAttribute('length'));
		const end = start + length;
		let shift = 0;
		let intact =
			Number.isInteger(start) &&
			start >= 0 &&
			Number.isInteger(length) &&
			length > 0 &&
			end <= before.length;
		for (const change of changes) {
			if (change.fromEnd <= start)
				shift += change.toEnd - change.toStart - (change.fromEnd - change.fromStart);
			else if (change.fromStart < end) intact = false;
		}
		if (!intact) {
			container.removeChild(mention);
			return;
		}
		mention.setAttribute('startIndex', String(start + shift));
		mention.setAttribute(
			'mentionId',
			ids.claim(
				mention.getAttribute('mentionId') ?? '',
				`${commentId}:mention:${index}`,
				ids.mentionOwner(message, index),
				preserveIds,
			),
		);
	});
	if (!children(container, 'mention', NS.tc).length) node.removeChild(container);
}

/**
 * Write the mentions added in the editor (`message.mentions`) next to the imported ones kept by
 * `patchCommentMentions`: a person record per mentioned account and one `<mention>` each, in
 * position order inside `<mentions>` (after the text, before the extension list). A mention that
 * overlaps a kept one, or no longer marks the text, is not written.
 */
export function addCommentMentions(
	node: XmlElement,
	message: CommentMessage,
	persons: PersonRegistry,
	ids: CommentIds,
	commentId: string,
	preserveIds: boolean,
): void {
	const added = sanitizeMentions(message.text, message.mentions);
	if (!added.length) return;
	const doc = node.ownerDocument!;
	const name = (local: string) => (node.prefix ? `${node.prefix}:${local}` : local);
	let container = first(node, 'mentions', NS.tc);
	const kept = container ? children(container, 'mention', NS.tc) : [];
	const taken = kept.map((mention) => {
		const start = Number(mention.getAttribute('startIndex'));
		return [start, start + Number(mention.getAttribute('length'))] as const;
	});
	const fresh: [number, XmlElement][] = [];
	added.forEach((mention, index) => {
		const end = mention.start + mention.length;
		if (taken.some(([from, to]) => mention.start < to && end > from)) return;
		const element = doc.createElementNS(NS.tc, name('mention'));
		element.setAttribute(
			'mentionpersonId',
			persons.mentioned(mention.name, mention.userId, mention.providerId),
		);
		element.setAttribute(
			'mentionId',
			ids.claim(
				'',
				`${commentId}:added-mention:${index}`,
				ids.mentionOwner(message, kept.length + index),
				preserveIds,
			),
		);
		element.setAttribute('startIndex', String(mention.start));
		element.setAttribute('length', String(mention.length));
		fresh.push([mention.start, element]);
	});
	if (!fresh.length) return;
	if (!container) {
		container = doc.createElementNS(NS.tc, name('mentions'));
		const text = first(node, 'text', NS.tc);
		node.insertBefore(container, text ? text.nextSibling : (first(node, 'extLst', NS.tc) ?? null));
	}
	const all: [number, XmlElement][] = [
		...kept.map((mention): [number, XmlElement] => [
			Number(mention.getAttribute('startIndex')),
			mention,
		]),
		...fresh,
	].sort((a, b) => a[0] - b[0]);
	for (const [, element] of all) container.appendChild(element);
}
