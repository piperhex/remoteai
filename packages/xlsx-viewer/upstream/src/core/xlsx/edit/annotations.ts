import { type CellAddress, type CellRange, normalizeRange, rangesIntersect } from '../address';
import { getCell } from '../cells';
import type {
	Comment,
	CommentMention,
	CommentMessage,
	ConditionalFormat,
	DataValidation,
	Hyperlink,
} from '../model';
import { sanitizeMentions, shiftMentions } from './comment-mentions';
import { editNoteText } from './formatted-text';
import { writeValue } from './cell-values';
import { type EditContext, sheetAt } from './context';
import { formatScopes, patchRange } from './format';
import { removeValidationArea } from './validation-ranges';
import { removeConditionalArea } from './clipboard-conditional';
import { renumber, rulesByPriority } from './conditional-formats';

/**
 * New text for a message. `mentions` are the ones added in the editor, positioned in `text`; without
 * them the mentions already added follow the edit and those it touches are dropped.
 */
function applyText(
	message: CommentMessage,
	text: string,
	mentions: readonly CommentMention[] | undefined,
): void {
	const next = mentions
		? sanitizeMentions(text, mentions)
		: shiftMentions(message.text, text, message.mentions);
	message.text = text;
	if (next.length) message.mentions = next;
	else delete message.mentions;
}

/**
 * Adds, replaces or (with `text` undefined) removes the comment on a cell. `mentions` are the
 * @mentions added in `text` (threaded comments only).
 */
export function setComment(
	ctx: EditContext,
	s: number,
	at: CellAddress,
	text: string | undefined,
	author: string,
	threaded = false,
	mentions?: readonly CommentMention[],
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const index = sheet.comments.findIndex(
		(c) => c.address.row === at.row && c.address.col === at.col,
	);
	if (index < 0 && text === undefined) return;
	ctx.run(
		text === undefined ? 'Delete comment' : index < 0 ? 'New comment' : 'Edit comment',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['comments'] }],
		() => {
			if (text === undefined) {
				sheet.comments.splice(index, 1);
				return;
			}
			const existing = sheet.comments[index];
			if (existing) {
				if (existing.replies || threaded) applyText(existing, text, mentions);
				else editNoteText(existing, text);
				existing.author = author;
			} else {
				const created: Comment = {
					address: { row: at.row, col: at.col },
					author,
					text,
					...(threaded ? { replies: [] } : {}),
				};
				if (threaded && mentions) applyText(created, text, mentions);
				sheet.comments.push(created);
			}
		},
		{ sheet: s, ranges: [{ start: at, end: at }] },
	);
}

/** Edits a threaded reply without changing its author, timestamp or sibling replies. */
export function setCommentReply(
	ctx: EditContext,
	s: number,
	at: CellAddress,
	replyIndex: number,
	text: string,
	mentions?: readonly CommentMention[],
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const comment = sheet.comments.find((c) => c.address.row === at.row && c.address.col === at.col);
	// Found by position, never read by a caller's key: an index such as '__proto__' finds nothing.
	const reply = comment?.replies?.find((_, i) => i === replyIndex);
	if (!reply) throw new RangeError('Comment reply not found.');
	if (
		reply.text === text &&
		(mentions === undefined ||
			JSON.stringify(sanitizeMentions(text, mentions)) === JSON.stringify(reply.mentions ?? []))
	)
		return;
	ctx.run(
		'Edit comment',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['comments'] }],
		() => {
			applyText(reply, text, mentions);
		},
		{ sheet: s, ranges: [{ start: at, end: at }] },
	);
}

/** Resolve or reopen an existing threaded comment. */
export function setCommentResolved(
	ctx: EditContext,
	s: number,
	at: CellAddress,
	resolved: boolean,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const comment = sheet.comments.find((c) => c.address.row === at.row && c.address.col === at.col);
	if (!comment?.replies) throw new RangeError('Threaded comment not found.');
	if ((comment.resolved ?? false) === resolved) return;
	ctx.run(
		'Edit comment',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['comments'] }],
		() => {
			comment.resolved = resolved;
		},
		{ sheet: s, ranges: [{ start: at, end: at }] },
	);
}

/**
 * Sets (or removes) the hyperlink on a range. Links overlapping the range are replaced; an empty
 * anchor cell gets the link's display text and the cells get the hyperlink look.
 */
export function setHyperlink(
	ctx: EditContext,
	s: number,
	range: CellRange,
	link: Omit<Hyperlink, 'range'> | undefined,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const r = normalizeRange(range);
	if (!link && !sheet.hyperlinks.some((h) => rangesIntersect(h.range, r))) return;
	if (link && !link.target && !link.location)
		throw new Error('A hyperlink needs a target or a location.');
	ctx.run(
		link ? 'Insert link' : 'Remove link',
		'annotations',
		link
			? [{ kind: 'parts', sheet: s, parts: ['hyperlinks'] }, ...formatScopes(s, [r])]
			: [{ kind: 'parts', sheet: s, parts: ['hyperlinks'] }],
		() => {
			sheet.hyperlinks = sheet.hyperlinks.filter((h) => !rangesIntersect(h.range, r));
			if (!link) return;
			sheet.hyperlinks.push({ ...structuredClone(link), range: r });
			const anchor = getCell(sheet, r.start.row, r.start.col);
			if (!anchor || anchor.value === null || anchor.value === '')
				writeValue(
					sheet,
					r.start.row,
					r.start.col,
					link.display ?? link.target ?? link.location ?? '',
				);
			patchRange(ctx.workbook, sheet, r, { font: { color: { theme: 10 }, underline: 'single' } });
		},
		{ sheet: s, ranges: [r] },
	);
}

/** Adds a conditional format whose rules take the top priorities (as a new rule does in Excel). */
export function addConditionalFormat(ctx: EditContext, s: number, format: ConditionalFormat): void {
	const sheet = sheetAt(ctx.workbook, s);
	if (!format.ranges.length || !format.rules.length) return;
	ctx.run(
		'Conditional formatting',
		'format',
		[{ kind: 'parts', sheet: s, parts: ['conditionalFormats'] }],
		() => {
			const count = format.rules.length;
			for (const cf of sheet.conditionalFormats)
				for (const rule of cf.rules) rule.priority += count;
			const added = structuredClone(format);
			added.ranges = added.ranges.map(normalizeRange);
			added.rules.forEach((rule, i) => {
				rule.priority = i + 1;
			});
			sheet.conditionalFormats.push(added);
		},
		{ sheet: s, ranges: format.ranges },
	);
}

/** Clears conditional formats from a range (rules covering more keep the rest) or the sheet. */
export function clearConditionalFormats(ctx: EditContext, s: number, range?: CellRange): void {
	const sheet = sheetAt(ctx.workbook, s);
	if (!sheet.conditionalFormats.length) return;
	const r = range && normalizeRange(range);
	ctx.run(
		'Clear rules',
		'format',
		[{ kind: 'parts', sheet: s, parts: ['conditionalFormats'] }],
		() => {
			if (r) removeConditionalArea(sheet, r);
			else sheet.conditionalFormats = [];
			renumber(rulesByPriority(sheet));
		},
		{ sheet: s, ...(r ? { ranges: [r] } : {}) },
	);
}

/**
 * Sets the validation of a range (replacing what overlapped it) or clears it when undefined.
 * `showErrorMessage` and `showInputMessage` left out default to on, as Excel's Data Validation
 * dialog does (the file format's default for an absent attribute is off).
 */
export function setDataValidation(
	ctx: EditContext,
	s: number,
	validation: DataValidation | undefined,
	range: CellRange,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const r = normalizeRange(range);
	ctx.run(
		validation ? 'Data validation' : 'Clear validation',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['dataValidations'] }],
		() => {
			sheet.dataValidations = removeValidationArea(sheet.dataValidations, r);
			if (validation)
				sheet.dataValidations.push({
					showErrorMessage: true,
					showInputMessage: true,
					...structuredClone(validation),
					ranges: [r],
				});
		},
		{ sheet: s, ranges: [r] },
	);
}
