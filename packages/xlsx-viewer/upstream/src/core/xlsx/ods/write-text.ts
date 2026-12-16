import type { PhoneticText, RichTextRun } from '../model';
import { esc } from './odf';
import type { WrittenStyles } from './styles-write';

// A space on either side of a run boundary must survive whitespace folding.
export const inline = (text: string): string =>
	esc(text)
		.replace(/\t/g, '<text:tab/>')
		.replace(/ +/g, (spaces, start: number, line: string) =>
			spaces.length === 1 &&
			start &&
			start + 1 < line.length &&
			line[start - 1] !== '\n' &&
			line[start + 1] !== '\n'
				? spaces
				: `<text:s text:c="${spaces.length}"/>`,
		)
		.replace(/\n/g, '<text:line-break/>');

export function paragraphs(
	text: string,
	link?: string,
	runs?: readonly RichTextRun[],
	styles?: WrittenStyles,
	phonetic?: PhoneticText,
	loss?: Set<string>,
): string {
	const rich =
		styles && runs?.length && runs.map((r) => r.text).join('') === text ? runs : undefined;
	if (!rich && !phonetic?.runs.length && (!link || !text))
		return text
			.split('\n')
			.map((line) => `<text:p>${inline(line)}</text:p>`)
			.join('');
	// Walk the two sets of boundaries once. A guide may cross any number of font changes.
	let offset = 0;
	let index = 0;
	let start = 0;
	const through = (end: number): string => {
		let xml = '';
		while (offset < end) {
			const run = rich?.[index];
			const stop = run ? start + run.text.length : end;
			const next = Math.min(end, stop);
			const body = inline(text.slice(offset, next));
			xml +=
				run?.font && styles && body
					? `<text:span text:style-name="${styles.textStyle(run.font)}">${body}</text:span>`
					: body;
			offset = next;
			if (offset === stop) {
				index++;
				start = stop;
			}
		}
		return xml;
	};
	let inner = '';
	for (const { sb, eb, text: reading } of phonetic?.runs ?? []) {
		if (
			!Number.isInteger(sb) ||
			!Number.isInteger(eb) ||
			sb < offset ||
			eb <= sb ||
			eb > text.length ||
			!reading ||
			/[\uDC00-\uDFFF]/.test(text.charAt(sb) + text.charAt(eb))
		) {
			loss?.add('Some phonetic guides had invalid text ranges and were omitted.');
			continue;
		}
		inner += through(sb);
		inner += `<text:ruby><text:ruby-base>${through(eb)}</text:ruby-base><text:ruby-text>${esc(reading)}</text:ruby-text></text:ruby>`;
	}
	inner += through(text.length);
	if (link && text) inner = `<text:a xlink:href="${esc(link)}">${inner}</text:a>`;
	return `<text:p>${inner}</text:p>`;
}
