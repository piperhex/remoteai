import type JSZip from 'jszip';
import { normalizeNamespaceUri, toStrictNamespaceUri } from '../xml/strict-namespace-map';
import { RELATIONSHIP_TYPES } from './relationship-types';

// Rewrite markup attributes, never text, comments, CDATA, processing instructions, or link targets.
// A start tag: a name character, then unquoted text or whole quoted values, up to `>`. Each branch
// begins with a different character and a quoted value runs to its own quote, so it never backtracks.
const START_TAG = /<[^!?/\s<>"'](?:[^<>"']|"[^"]*"|'[^']*')*>/y;
// Sections whose content is not markup, and the text that closes each.
const SECTIONS: readonly (readonly [open: string, close: string])[] = [
	['<!--', '-->'],
	['<![CDATA[', ']]>'],
	['<?', '?>'],
];
// A value runs to the first quote of its own kind.
const ATTRIBUTE = /(\s)([^\s=/'"<>]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g;

export function normalizeStrictMarkup(xml: string): string {
	// A cheap skip on the Strict namespaces' path; normalizeNamespaceUri maps exact URIs only.
	return xml.includes('/ooxml/') ? mapMarkup(xml, normalizeNamespaceUri) : xml;
}

const strictPackageUri = (uri: string): string =>
	// Excel keeps the Transitional relationship for legacy VML in Strict packages.
	uri === RELATIONSHIP_TYPES.vmlDrawing ? uri : toStrictNamespaceUri(uri);

/**
 * `xml` with each start tag passed through `map`. A comment, CDATA section or processing
 * instruction is skipped whole; one that is never closed is not a section, so the scan moves on
 * by one character and may find tags inside it. Linear: once the closing text of a section is
 * missing after one position it is missing after every later one, so each is searched for once.
 */
function mapStartTags(xml: string, map: (tag: string) => string): string {
	const unclosed = new Set<string>();
	let out = '';
	let copied = 0;
	for (let at = xml.indexOf('<'); at !== -1;) {
		let next = at + 1;
		const section = SECTIONS.find(([open]) => xml.startsWith(open, at));
		if (section) {
			const [open, close] = section;
			const end = unclosed.has(close) ? -1 : xml.indexOf(close, at + open.length);
			if (end === -1) unclosed.add(close);
			else next = end + close.length;
		} else {
			START_TAG.lastIndex = at;
			if (START_TAG.test(xml)) {
				next = START_TAG.lastIndex;
				const tag = xml.slice(at, next);
				const mapped = map(tag);
				if (mapped !== tag) {
					out += xml.slice(copied, at) + mapped;
					copied = next;
				}
			}
		}
		at = xml.indexOf('<', next);
	}
	return out + xml.slice(copied);
}

function mapMarkup(xml: string, map: (uri: string) => string): string {
	return mapStartTags(xml, (tag) => {
		const name = tag
			.slice(1)
			.split(/[\s/>]/, 1)[0]
			?.split(':')
			.at(-1);
		return tag.replace(
			ATTRIBUTE,
			(
				attribute,
				before: string,
				key: string,
				equals: string,
				double: string | undefined,
				single: string | undefined,
			) => {
				if (
					key === 'xmlns' ||
					key.startsWith('xmlns:') ||
					(key === 'Type' && name === 'Relationship') ||
					(key === 'uri' && name === 'graphicData')
				) {
					const quote = double === undefined ? "'" : '"';
					return `${before}${key}${equals}${quote}${map(double ?? single ?? '')}${quote}`;
				}
				return attribute;
			},
		);
	});
}

/** Map Office markup while leaving custom payloads and signed bytes alone. */
export async function mapStrictPackageParts(
	zip: JSZip,
	mainPart: string,
	direction: 'read' | 'write',
): Promise<void> {
	const map = direction === 'read' ? normalizeNamespaceUri : strictPackageUri;
	for (const file of Object.values(zip.files)) {
		if (
			file.dir ||
			file.name.startsWith('_xmlsignatures/') ||
			(file.name !== mainPart &&
				(!/\.(?:xml|rels)$/i.test(file.name) || /^customXml\/.*\.xml$/i.test(file.name)))
		)
			continue;
		const source = await file.async('string');
		const changed = mapMarkup(source, map);
		if (changed !== source) zip.file(file.name, changed);
	}
}
