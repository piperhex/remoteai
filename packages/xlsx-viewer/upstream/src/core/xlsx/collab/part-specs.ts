// How each sheet part that is a list of objects maps onto keyed entries (see keyed.ts):
//   comments  `A1` -> { author, text }                   one note per cell, keyed by address
//   replies   minted key -> { c: 'A1', author, text, date }  threaded replies, so two peers
//             replying to one thread both keep their reply
//   cf        minted key -> ConditionalFormat (ranges and all its rules)
//   dv        minted key -> DataValidation
//   links     range -> Hyperlink                         one link per range
//   tables    minted key -> Table (columns, style flags, filters), the whole table as one entry
//   charts    minted key -> ChartObject, last writer wins per chart (anchor, name, `chartSpace`)
//   ink       minted key -> InkObject, last writer wins per drawing (anchor, name, strokes)
// Everything the model carries for an item (preserved extension XML inside a rule or chart, the
// chart's neutral `chartSpace`) travels in the entry verbatim; entries are validated on decode.
import { isStorableHyperlinkHref } from '../../opc/safe-href';
import { formatAddress, formatRange, parseAddress, parseRange } from '../address';
import type { CellRange } from '../address';
import type {
	ChartObject,
	Comment,
	CommentMention,
	ConditionalFormat,
	DataValidation,
	Hyperlink,
	InkObject,
	Table,
} from '../model';
import { MAX_COMMENT_MENTIONS, sanitizeMentions } from '../edit/comment-mentions';
import { validNoteAnchor } from '../read/note-box';
import { decodePhonetic, decodeRuns } from './codec';
import type { PartSpec } from './keyed';
import { isRecord } from './schema';

type Reply = NonNullable<Comment['replies']>[number];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const isText = (v: unknown, max = 32_767): v is string =>
	typeof v === 'string' && v.length <= max;
const isIndex = (v: unknown, max: number): v is number =>
	typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

export function isRange(raw: unknown): raw is CellRange {
	if (!isRecord(raw) || !isRecord(raw.start) || !isRecord(raw.end)) return false;
	return (
		isIndex(raw.start.row, 1_048_575) &&
		isIndex(raw.start.col, 16_383) &&
		isIndex(raw.end.row, 1_048_575) &&
		isIndex(raw.end.col, 16_383)
	);
}
const rangeList = (raw: unknown): boolean =>
	Array.isArray(raw) && raw.length <= 4096 && raw.every(isRange);

function isPersonRecords(raw: unknown): raw is Record<string, string> {
	if (!isRecord(raw)) return false;
	const entries = Object.entries(raw);
	let size = 0;
	return (
		entries.length <= 1024 &&
		entries.every(
			([id, xml]) => isText(id, 64) && isText(xml, 1_048_576) && (size += xml.length) <= 1_048_576,
		)
	);
}

/** Decoded comments whose peer said `threaded: false`: they hold no replies to carry over. */
const explicitNotes = new WeakSet<Comment>();

/** The mentions a peer sent, or undefined when the field is malformed (the whole entry is refused). */
function decodeMentions(raw: unknown, text: string): CommentMention[] | undefined {
	if (!Array.isArray(raw) || raw.length > MAX_COMMENT_MENTIONS) return undefined;
	const list: CommentMention[] = [];
	for (const item of raw) {
		if (
			!isRecord(item) ||
			!isIndex(item.start, 32_767) ||
			!isIndex(item.length, 32_767) ||
			!isText(item.name, 256) ||
			(item.userId !== undefined && !isText(item.userId, 256)) ||
			(item.providerId !== undefined && !isText(item.providerId, 256))
		)
			return undefined;
		list.push({
			start: item.start,
			length: item.length,
			name: item.name,
			...(item.userId !== undefined ? { userId: item.userId } : {}),
			...(item.providerId !== undefined ? { providerId: item.providerId } : {}),
		});
	}
	return sanitizeMentions(text, list);
}

export const commentSpec: PartSpec<Comment> = {
	encode: (c) => ({
		a: formatAddress(c.address),
		author: c.author,
		text: c.text,
		threaded: c.replies !== undefined,
		...(c.richText ? { richText: clone(c.richText) } : {}),
		...(c.phonetic ? { phonetic: clone(c.phonetic) } : {}),
		...(c.noteBox ? { noteBox: clone(c.noteBox) } : {}),
		...(c.date !== undefined ? { date: c.date } : {}),
		...(c.threadedXml !== undefined ? { threadedXml: c.threadedXml } : {}),
		...(c.mentions?.length ? { mentions: clone(c.mentions) } : {}),
		...(c.resolved !== undefined ? { resolved: c.resolved } : {}),
		...(c.regenerateThreadIds !== undefined ? { regenerateThreadIds: c.regenerateThreadIds } : {}),
		...(c.threadedPersons !== undefined ? { threadedPersons: clone(c.threadedPersons) } : {}),
	}),
	decode: (raw) => {
		if (!isRecord(raw) || !isText(raw.a, 12) || !isText(raw.author, 1024) || !isText(raw.text))
			return undefined;
		if (raw.date !== undefined && !isText(raw.date, 64)) return undefined;
		if (raw.threaded !== undefined && typeof raw.threaded !== 'boolean') return undefined;
		if (raw.threadedXml !== undefined && !isText(raw.threadedXml, 1_048_576)) return undefined;
		if (raw.resolved !== undefined && typeof raw.resolved !== 'boolean') return undefined;
		if (raw.regenerateThreadIds !== undefined && typeof raw.regenerateThreadIds !== 'boolean')
			return undefined;
		if (raw.threadedPersons !== undefined && !isPersonRecords(raw.threadedPersons))
			return undefined;
		const mentions =
			raw.mentions === undefined ? undefined : decodeMentions(raw.mentions, raw.text);
		if (raw.mentions !== undefined && !mentions) return undefined;
		const address = parseAddress(raw.a);
		const comment: Comment | undefined = address
			? {
					address,
					author: raw.author,
					text: raw.text,
					// A thread with no replies yet is still a thread, not a note.
					...(raw.threaded === true ? { replies: [] } : {}),
					...(raw.date !== undefined ? { date: raw.date } : {}),
					...(raw.threadedXml !== undefined ? { threadedXml: raw.threadedXml } : {}),
					...(mentions?.length ? { mentions } : {}),
					...(raw.resolved !== undefined ? { resolved: raw.resolved } : {}),
					...(raw.regenerateThreadIds !== undefined
						? { regenerateThreadIds: raw.regenerateThreadIds }
						: {}),
					...(raw.threadedPersons !== undefined
						? { threadedPersons: clone(raw.threadedPersons) }
						: {}),
				}
			: undefined;
		if (comment && raw.threaded === false) {
			explicitNotes.add(comment);
			const runs = decodeRuns(raw.richText, comment.text);
			const guide = decodePhonetic(raw.phonetic, comment.text);
			if (runs) comment.richText = runs;
			if (guide) comment.phonetic = guide;
			const box = raw.noteBox;
			if (
				isRecord(box) &&
				validNoteAnchor(box.anchor) &&
				typeof box.visible === 'boolean' &&
				typeof box.move === 'boolean' &&
				typeof box.size === 'boolean'
			) {
				comment.noteBox = {
					anchor: [...box.anchor],
					visible: box.visible,
					move: box.move,
					size: box.size,
				};
			}
		}
		return comment;
	},
	fixedKey: (e) => String((e as { a?: unknown }).a),
	adopt: (decoded, local) => {
		// Replies are separate entries; an explicit note (`threaded: false`) has none to keep.
		if (local?.replies && !explicitNotes.has(decoded)) decoded.replies = local.replies;
	},
};

/** Replies need to know their comment: `owner` maps a reply to its comment's address. */
export function replySpec(
	owner: Map<object, string>,
	decodedOwner: Map<object, string>,
): PartSpec<Reply> {
	return {
		encode: (r) => {
			const c = owner.get(r) ?? decodedOwner.get(r);
			if (c === undefined) return undefined;
			const out: Record<string, unknown> = { c, author: r.author, text: r.text };
			if (r.date !== undefined) out.date = r.date;
			if (r.threadedXml !== undefined) out.threadedXml = r.threadedXml;
			if (r.mentions?.length) out.mentions = clone(r.mentions);
			return out;
		},
		decode: (raw) => {
			if (!isRecord(raw) || !isText(raw.c, 12) || !isText(raw.author, 1024) || !isText(raw.text))
				return undefined;
			if (raw.date !== undefined && !isText(raw.date, 64)) return undefined;
			if (raw.threadedXml !== undefined && !isText(raw.threadedXml, 1_048_576)) return undefined;
			const reply: Reply = { author: raw.author, text: raw.text };
			if (raw.date !== undefined) reply.date = raw.date;
			if (raw.threadedXml !== undefined) reply.threadedXml = raw.threadedXml;
			if (raw.mentions !== undefined) {
				const mentions = decodeMentions(raw.mentions, raw.text);
				if (!mentions) return undefined;
				if (mentions.length) reply.mentions = mentions;
			}
			decodedOwner.set(reply, raw.c);
			return reply;
		},
	};
}

export const conditionalSpec: PartSpec<ConditionalFormat> = {
	encode: (cf) => clone(cf),
	decode: (raw) =>
		isRecord(raw) && rangeList(raw.ranges) && Array.isArray(raw.rules) && raw.rules.length <= 1024
			? (clone(raw) as unknown as ConditionalFormat)
			: undefined,
};

export const validationSpec: PartSpec<DataValidation> = {
	encode: (dv) => clone(dv),
	decode: (raw) =>
		isRecord(raw) && rangeList(raw.ranges) && isText(raw.type, 32)
			? (clone(raw) as unknown as DataValidation)
			: undefined,
};

export const linkSpec: PartSpec<Hyperlink> = {
	encode: (link) => {
		const { range, ...rest } = clone(link);
		return { r: formatRange(range), ...rest };
	},
	// A peer wrote these fields: keep only text, and only a target the hyperlink policy lets a
	// document hold (every target the loader keeps, but no script or disguised schemes); the sinks
	// check again before opening. A target left out is reported.
	decode: (raw, refuse) => {
		if (!isRecord(raw) || !isText(raw.r, 24)) return undefined;
		const range = parseRange(raw.r);
		if (!range) return undefined;
		const link: Hyperlink = { range };
		if (isText(raw.target) && isStorableHyperlinkHref(raw.target)) link.target = raw.target;
		else if (raw.target !== undefined) refuse?.('target');
		for (const field of ['location', 'tooltip', 'display'] as const) {
			const value = raw[field];
			if (isText(value)) link[field] = value;
			else if (value !== undefined) refuse?.(field);
		}
		return link;
	},
	fixedKey: (e) => String((e as { r?: unknown }).r),
};

/** A copy without the part name, which belongs to the package of the peer that holds it. */
function withoutPart<T extends { partName?: string | undefined }>(item: T): T {
	const out = clone(item);
	delete out.partName;
	return out;
}

export const tableSpec: PartSpec<Table> = {
	encode: (table) => withoutPart(table),
	decode: (raw) =>
		isRecord(raw) &&
		isRange(raw.range) &&
		isText(raw.name, 255) &&
		isText(raw.displayName, 255) &&
		Array.isArray(raw.columns) &&
		raw.columns.length <= 16_384
			? (clone(raw) as unknown as Table)
			: undefined,
	natural: (e) => String((e as { displayName?: unknown }).displayName),
	adopt: (decoded, local) => {
		if (local?.partName !== undefined) decoded.partName = local.partName;
	},
};

/** Frame ids, links, macro assignments and the source of a duplicate are local
 * to the receiving workbook. Only exchange the editable chart model. */
function sharedChart(chart: ChartObject): ChartObject {
	const {
		sourceXml: _source,
		partName: _part,
		copiedFrom: _from,
		localMacro: _macro,
		...shared
	} = chart;
	return clone(shared);
}

export const chartSpec: PartSpec<ChartObject> = {
	encode: sharedChart,
	decode: (raw) =>
		isRecord(raw) && raw.kind === 'chart' && isRecord(raw.anchor) && isRecord(raw.anchor.from)
			? sharedChart(raw as unknown as ChartObject)
			: undefined,
	natural: (e) => {
		const name = (e as { name?: unknown }).name;
		return typeof name === 'string' ? name : undefined;
	},
	adopt: (decoded, local) => {
		if (local?.partName !== undefined) decoded.partName = local.partName;
		if (local?.copiedFrom !== undefined) decoded.copiedFrom = local.copiedFrom;
		if (local?.localMacro !== undefined) decoded.localMacro = local.localMacro;
		if (local?.sourceXml !== undefined) decoded.sourceXml = local.sourceXml;
	},
};

/** A shared ink entry holds at most this many strokes and path characters per stroke. */
const MAX_SHARED_STROKES = 4096;
const MAX_SHARED_PATH = 262_144;
const HEX = /^#[\da-f]{6}$/iu;
const isSize = (v: unknown, max: number): v is number =>
	typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max;

function isStroke(raw: unknown): boolean {
	return (
		isRecord(raw) &&
		isText(raw.path, MAX_SHARED_PATH) &&
		isText(raw.color, 7) &&
		HEX.test(raw.color) &&
		isSize(raw.width, 1024) &&
		typeof raw.opacity === 'number' &&
		raw.opacity >= 0 &&
		raw.opacity <= 1
	);
}

/**
 * Ink drawn on the Draw tab, last writer wins per drawing. The anchor as read (`sourceXml`, with
 * its fallback picture) and the part name belong to the package of the peer that holds them, so
 * they stay local; ink read only in part (`truncated`) is not shared, since its strokes are not
 * the whole drawing.
 */
export const inkSpec: PartSpec<InkObject> = {
	encode: (ink) => {
		if (ink.truncated) return undefined;
		const { partName: _part, sourceXml: _source, ...rest } = ink;
		return clone(rest);
	},
	decode: (raw) =>
		isRecord(raw) &&
		raw.kind === 'ink' &&
		isRecord(raw.anchor) &&
		isRecord(raw.anchor.from) &&
		isSize(raw.width, 1_000_000) &&
		isSize(raw.height, 1_000_000) &&
		Array.isArray(raw.strokes) &&
		raw.strokes.length <= MAX_SHARED_STROKES &&
		raw.strokes.every(isStroke) &&
		raw.truncated === undefined &&
		raw.sourceXml === undefined &&
		raw.partName === undefined &&
		(raw.name === undefined || isText(raw.name, 255)) &&
		(raw.description === undefined || isText(raw.description))
			? (clone(raw) as unknown as InkObject)
			: undefined,
	natural: (e) => {
		const name = (e as { name?: unknown }).name;
		return typeof name === 'string' ? name : undefined;
	},
	adopt: (decoded, local) => {
		if (local?.partName !== undefined) decoded.partName = local.partName;
		if (local?.sourceXml !== undefined) decoded.sourceXml = local.sourceXml;
	},
};
