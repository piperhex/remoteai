import { NS } from '../../xml/index';
import type { PhoneticText, RichTextRun } from '../model';
import { fontXml } from './style-xml';
import { XML_HEADER, attrs, tElement } from './xml-out';

/** The `rPh` runs and `phoneticPr` of a string's phonetic guide (after the runs in `CT_Rst`). */
function phoneticXml(phonetic: PhoneticText): string {
	const runs = phonetic.runs
		.map((run) => `<rPh${attrs({ sb: run.sb, eb: run.eb })}>${tElement(run.text)}</rPh>`)
		.join('');
	const pr = phonetic.properties;
	const settings = pr
		? `<phoneticPr${attrs({ fontId: pr.fontId, type: pr.type, alignment: pr.alignment })}/>`
		: '';
	return runs + settings;
}

/** The `<si>`/`<is>` body of a plain or rich string, with its phonetic guide when it has one. */
export function richStringXml(
	text: string,
	runs: readonly RichTextRun[] | undefined,
	phonetic?: PhoneticText,
): string {
	const guide = phonetic ? phoneticXml(phonetic) : '';
	if (!runs?.length) return tElement(text) + guide;
	const body = runs
		.map(
			(run) =>
				`<r>${run.font && Object.keys(run.font).length ? fontXml(run.font, 'rPr') : ''}${tElement(run.text)}</r>`,
		)
		.join('');
	return body + guide;
}

/** Collects the shared string table while worksheets are written. */
export class SharedStringTable {
	private readonly items: string[] = [];
	private readonly index = new Map<string, number>();
	private readonly plainIndex = new Map<string, number>();
	private references = 0;

	id(text: string, runs?: readonly RichTextRun[], phonetic?: PhoneticText): number {
		this.references++;
		if (!runs?.length && !phonetic) {
			let id = this.plainIndex.get(text);
			if (id === undefined) {
				const body = tElement(text);
				id = this.index.get(body);
				if (id === undefined) {
					id = this.items.length;
					this.items.push(body);
					this.index.set(body, id);
				}
				this.plainIndex.set(text, id);
			}
			return id;
		}
		const body = richStringXml(text, runs, phonetic);
		let id = this.index.get(body);
		if (id === undefined) {
			id = this.items.length;
			this.items.push(body);
			this.index.set(body, id);
		}
		return id;
	}

	/** The id a plain text already has, without adding it or counting a reference. */
	peek(text: string): number | undefined {
		return this.plainIndex.get(text) ?? this.index.get(tElement(text));
	}

	/** How many cells and headers have referenced the table so far (the `count` attribute). */
	get referenceCount(): number {
		return this.references;
	}

	set referenceCount(count: number) {
		this.references = count;
	}

	get size(): number {
		return this.items.length;
	}

	xml(): string {
		const items = this.items.map((body) => `<si>${body}</si>`).join('');
		return `${XML_HEADER}<sst xmlns="${NS.x}" count="${this.references}" uniqueCount="${this.items.length}">${items}</sst>`;
	}
}
