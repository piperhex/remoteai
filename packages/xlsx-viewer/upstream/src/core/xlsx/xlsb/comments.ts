// A comments part (`xl/commentsN.bin`, [MS-XLSB] 2.1.7.8): the authors, then each note's cell and
// text. The separate legacy drawing supplies each note's box.
import type { Comment, Font } from '../model';
import type { SheetReport } from './sheet';
import { RT } from './ids';
import { Cursor, onGrid, readRecords } from './records';
import { readRichStr } from './strings';

export function readComments(
	bytes: Uint8Array,
	part: string,
	maxRecords: number,
	fonts: readonly Font[] = [],
	report?: SheetReport,
): Comment[] {
	const authors: string[] = [];
	const comments: Comment[] = [];
	let current: Comment | undefined;
	for (const record of readRecords(bytes, part, maxRecords)) {
		const cursor = new Cursor(record.data, part);
		if (record.type === RT.commentAuthor) authors.push(cursor.wide());
		else if (record.type === RT.beginComment) {
			const author = authors[cursor.u32()] ?? '';
			const range = cursor.rfx();
			current = onGrid(range)
				? { author, address: { row: range.r1, col: range.c1 }, text: '' }
				: undefined;
		} else if (record.type === RT.commentText && current) {
			const body = readRichStr(cursor, fonts);
			current.text = body.text;
			if (body.runs) current.richText = body.runs;
			if (body.phonetic) {
				current.phonetic = body.phonetic;
				if (report) report.phonetic = true;
			}
			if (report && body.phoneticLoss) report.phoneticLoss = true;
		} else if (record.type === RT.endComment && current) {
			comments.push(current);
			current = undefined;
		}
	}
	return comments;
}
