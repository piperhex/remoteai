import { parseHeaderFooter, type HeaderFooterField } from '../layout/header-footer';
import type { PageSetup } from '../model';
import { NS, attr, child } from './odf';
import { cellText } from './read-cell';
import { inline } from './write-text';

const fields: Record<HeaderFooterField, [string, string]> = {
	page: ['page-number', '&P'],
	pages: ['page-count', '&N'],
	sheet: ['sheet-name', '&A'],
	file: ['file-name', '&F'],
	date: ['date', '&D'],
	time: ['time', '&T'],
};
const codes = new Map(Object.values(fields));
const positions = [
	['left', '&L'],
	['center', '&C'],
	['right', '&R'],
] as const;
const regions = [
	['header', 'header'],
	['header-left', 'evenHeader'],
	['header-first', 'firstHeader'],
	['footer', 'footer'],
	['footer-left', 'evenFooter'],
	['footer-first', 'firstFooter'],
] as const;

export function readPageText(master: Element, page: PageSetup, warn: (s: string) => void) {
	for (const [tag, key] of regions) {
		const el = child(master, NS.style, tag);
		if (!el || attr(el, NS.style, 'display') === 'false') continue;
		let text = '';
		const read = (part: Element) => {
			const value = cellText(part, undefined, undefined, codes);
			if (value.truncated) warn('Some header or footer text was truncated.');
			return value.text;
		};
		for (const [position, code] of positions) {
			const region = child(el, NS.style, `region-${position}`);
			const label = region ? read(region) : '';
			if (label || (region && !tag.endsWith('-first'))) text += code + label;
		}
		text ||= read(el);
		if (tag.endsWith('-first')) {
			// Excel writes empty first-page tags even when no first-page override exists.
			if (!text) continue;
			page.differentFirst = true;
		}
		page[key] = text;
		if (tag.endsWith('-left')) page.differentOddEven = true;
	}
}

export function writePageText(page: PageSetup, loss: Set<string>): string {
	let xml = '';
	let hasFirst = false;
	if (!page.differentFirst && (page.firstHeader || page.firstFooter))
		loss.add('Inactive first-page headers and footers are not saved in .ods.');
	if (
		page.margins &&
		(page.header ||
			page.footer ||
			page.evenHeader ||
			page.evenFooter ||
			(page.differentFirst && (page.firstHeader || page.firstFooter)))
	)
		loss.add('Header and footer spacing may differ in .ods.');
	for (const [tag, key] of regions) {
		const even = tag.endsWith('-left');
		const first = tag.endsWith('-first');
		if ((even && !page.differentOddEven) || (first && !page.differentFirst)) continue;
		const text = page[key];
		if (!even && !first && !text && !page.differentOddEven) continue;
		const { sections } = parseHeaderFooter(text ?? '');
		let body = '';
		for (const [position] of positions) {
			let content = '';
			for (const token of sections[position]) {
				if (token.type === 'text') content += inline(token.value);
				else if (token.type === 'field') {
					const [name] = fields[token.field];
					const adjust = token.offset ? ` text:page-adjust="${token.offset}"` : '';
					content += `<text:${name}${adjust}/>`;
				} else loss.add('Some header and footer formatting or objects are not saved in .ods.');
			}
			if (content)
				body += `<style:region-${position}><text:p>${content}</text:p></style:region-${position}>`;
		}
		if (first && body) hasFirst = true;
		xml += `<style:${tag}>${body || '<text:p/>'}</style:${tag}>`;
	}
	if (page.differentFirst && !hasFirst)
		loss.add('Blank first-page headers and footers are not kept separate in .ods.');
	return xml;
}
