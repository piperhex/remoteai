import type { EditContext } from './context';

/**
 * Review > Notes > Convert to Comments: every legacy note of the workbook (or of one sheet)
 * becomes a threaded comment with the same text and author; existing threads are untouched.
 * Returns how many notes were converted.
 */
export function convertNotesToComments(ctx: EditContext, only?: number): number {
	const sheets = ctx.workbook.sheets.flatMap((sheet, index) =>
		(only === undefined || only === index) && sheet.comments.some((c) => c.replies === undefined)
			? [index]
			: [],
	);
	if (!sheets.length) return 0;
	let count = 0;
	ctx.run(
		'Convert notes to comments',
		'annotations',
		sheets.map((sheet) => ({ kind: 'parts' as const, sheet, parts: ['comments' as const] })),
		() => {
			for (const index of sheets)
				for (const comment of ctx.workbook.sheets[index]?.comments ?? []) {
					if (comment.replies !== undefined) continue;
					comment.replies = [];
					count++;
				}
		},
		{ sheet: sheets[0] ?? 0 },
	);
	return count;
}
