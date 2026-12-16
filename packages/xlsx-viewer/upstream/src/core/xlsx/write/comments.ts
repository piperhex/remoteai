import { NS, buildXml, elements, parseXml } from '../../xml/index';
import { formatAddress } from '../address';
import type { Comment } from '../model';
import { XML_HEADER, escapeText, tElement, xstring } from './xml-out';
import type { PersonRegistry } from './comment-persons';
import type { GridMetrics } from '../layout/metrics';
import { noteBox, savedNoteBox } from './note-box';
import { richStringXml } from './shared-strings';
import { ThreadedCommentsWriter, type ThreadedCommentOptions } from './threaded-comments';
export { PersonRegistry } from './comment-persons';
export { guidFrom } from './comment-ids';

const THREADED_NOTE =
	'[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment; however, any edits to it will get removed if the file is opened in a newer version of Excel. Learn more: https://go.microsoft.com/fwlink/?linkid=870924\n\nComment:\n    ';

export interface CommentParts {
	comments: string;
	vml: string;
	/** Present when at least one comment is threaded (has a `replies` array). */
	threaded?: string;
}

function vmlShape(comment: Comment, index: number, id: number, grid?: GridMetrics): string {
	const { row, col } = comment.address;
	// A legacy note's box holds its text; a threaded comment's fallback keeps Excel's fixed box.
	const box =
		grid && !comment.replies
			? (savedNoteBox(grid, comment) ?? noteBox(grid, row, col, comment.text))
			: {
					anchor: `${col + 1}, 15, ${Math.max(0, row - 1)}, 10, ${col + 3}, 15, ${row + 3}, 4`,
					style: 'margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt',
				};
	const { anchor } = box;
	const flags = comment.replies ? undefined : comment.noteBox;
	const move = flags?.move === false ? '' : '<x:MoveWithCells/>';
	const size = flags?.size === false ? '' : '<x:SizeWithCells/>';
	const visible = flags?.visible ? '<x:Visible/>' : '';
	return (
		`<v:shape id="_x0000_s${id}" type="#_x0000_t202" style="position:absolute;${box.style};z-index:${index + 1};visibility:${visible ? 'visible' : 'hidden'}" fillcolor="#ffffe1" o:insetmode="auto">` +
		'<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/>' +
		'<v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>' +
		`<x:ClientData ObjectType="Note">${move}${size}<x:Anchor>${anchor}</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${row}</x:Row><x:Column>${col}</x:Column>${visible}</x:ClientData></v:shape>`
	);
}

/** Where the comment shapes of a VML drawing go (see `VmlIdAllocator`). */
export interface VmlLayout {
	/** The drawing's `o:idmap` blocks. */
	blocks: readonly number[];
	/** One shape id per comment, in sheet order. */
	ids: readonly number[];
	/** A source drawing (comment shapes removed) whose other shapes, such as form controls, stay. */
	base?: string;
}

const NOTE_SHAPETYPE =
	'<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>';

function vmlXml(comments: readonly Comment[], layout: VmlLayout, grid?: GridMetrics): string {
	const shapes = comments
		.map((comment, index) => vmlShape(comment, index, layout.ids[index] ?? 0, grid))
		.join('');
	const data = layout.blocks.join(',');
	const base = layout.base;
	if (base) {
		const doc = parseXml(base, { label: 'XLSX legacy drawing' });
		const root = doc.documentElement;
		if (root.localName !== 'xml') throw new Error('Cannot add notes to an unknown legacy drawing.');
		let map = doc.getElementsByTagNameNS(NS.o, 'idmap')[0];
		if (!map) {
			const layout = doc.createElementNS(NS.o, 'o:shapelayout');
			layout.setAttributeNS(NS.v, 'v:ext', 'edit');
			map = doc.createElementNS(NS.o, 'o:idmap');
			map.setAttributeNS(NS.v, 'v:ext', 'edit');
			layout.appendChild(map);
			root.insertBefore(layout, root.firstChild);
		}
		map.setAttribute('data', data);
		const noteType = Array.from(doc.getElementsByTagNameNS(NS.v, 'shapetype')).some(
			(node) => node.getAttribute('id') === '_x0000_t202',
		);
		// Import the generated shapes with their own namespaces. Existing drawings can use
		// different prefixes and can have processing instructions after the closing element.
		const additions = parseXml(
			`<xml xmlns:v="${NS.v}" xmlns:o="${NS.o}" xmlns:x="${NS.xv}">${noteType ? '' : NOTE_SHAPETYPE}${shapes}</xml>`,
		);
		for (const node of elements(additions.documentElement))
			root.appendChild(doc.importNode(node, true));
		return buildXml(doc);
	}
	return (
		`<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">` +
		`<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${data}"/></o:shapelayout>` +
		NOTE_SHAPETYPE +
		shapes +
		'</xml>'
	);
}

/**
 * The comments part, the legacy VML drawing that makes Excel show them, and (for threaded
 * comments) the threaded comments part. `sheetNumber` keeps VML shape ids unique per sheet
 * unless `layout` gives the ids (and any source drawing to keep).
 */
export function commentParts(
	comments: readonly Comment[],
	sheetNumber: number,
	persons: PersonRegistry,
	sheetName: string,
	layout?: VmlLayout,
	threadOptions?: ThreadedCommentOptions,
	/** The sheet's grid at 100% zoom: each legacy note's box is then sized to its text. */
	grid?: GridMetrics,
): CommentParts {
	const authors: string[] = [];
	const authorId = (name: string) => {
		let id = authors.indexOf(name);
		if (id < 0) id = authors.push(name) - 1;
		return id;
	};
	const sorted = [...comments].sort(
		(a, b) => a.address.row - b.address.row || a.address.col - b.address.col,
	);
	const threads = new ThreadedCommentsWriter(persons, threadOptions);
	const list = sorted
		.map((comment) => {
			const ref = formatAddress(comment.address);
			if (comment.replies) {
				const id = threads.add(comment, ref, sheetName);
				const fallback = `${THREADED_NOTE}${comment.text}${comment.replies.map((r) => `\nReply:\n    ${r.text}`).join('')}`;
				return `<comment ref="${ref}" authorId="${authorId(`tc=${id}`)}" shapeId="0" xr:uid="${id}"><text>${tElement(fallback)}</text></comment>`;
			}
			const runs = comment.richText;
			const intact = !runs || runs.map((run) => run.text).join('') === comment.text;
			const body = richStringXml(
				comment.text,
				intact && runs?.length ? runs : [{ text: comment.text }],
				intact ? comment.phonetic : undefined,
			);
			return `<comment ref="${ref}" authorId="${authorId(comment.author)}" shapeId="0"><text>${body}</text></comment>`;
		})
		.join('');
	const authorsXml = authors
		.map((name) => `<author>${escapeText(xstring(name))}</author>`)
		.join('');
	const commentsXml = `${XML_HEADER}<comments xmlns="${NS.x}" xmlns:mc="${NS.mc}" mc:Ignorable="xr" xmlns:xr="${NS.xr}"><authors>${authorsXml}</authors><commentList>${list}</commentList></comments>`;
	const vml = vmlXml(
		sorted,
		layout ?? {
			blocks: [sheetNumber],
			ids: sorted.map((_, index) => 1024 * sheetNumber + index + 1),
		},
		grid,
	);
	const parts: CommentParts = { comments: commentsXml, vml };
	const threaded = threads.xml();
	if (threaded) parts.threaded = threaded;
	return parts;
}
