import { LiteDeclinedError, NS, named, type XmlElement } from '../../xml/index';
import { decodeXmlEntities } from '../../xml/lite-doc';
import { normalizeXmlLineEndings } from '../../xml/line-endings';
import type { PhoneticProperties, PhoneticRun, PhoneticText, RichTextRun } from '../model';
import { PHONETIC_ALIGNMENTS, PHONETIC_TYPES } from '../phonetic';
import { checkDataXml, DEFAULT_XLSX_LOAD_LIMITS, parseDataXml } from './limits';
import { rootChildren } from './sheet-data-source';
import { parseFont } from './style-parts';
import { att, decodeEscapes, numAttr, xChildren, xFirst, xText } from './xml-util';

export interface SharedString {
	text: string;
	runs?: RichTextRun[];
	/** Phonetic guide runs (`rPh`) and `phoneticPr`, when the string has them. */
	phonetic?: PhoneticText;
}

/** The member of `allowed` that `value` spells, or undefined (unknown values are dropped). */
const oneOf = <T extends string>(allowed: readonly T[], value: string | undefined) =>
	allowed.find((item) => item === value);

/** Reads the phonetic guide of a `CT_Rst`: its `rPh` runs and `phoneticPr` settings. */
function parsePhonetic(element: XmlElement): PhoneticText | undefined {
	const runs: PhoneticRun[] = xChildren(element, 'rPh').map((run) => {
		const sb = numAttr(run, 'sb') ?? 0;
		return { text: xText(xFirst(run, 't')), sb, eb: numAttr(run, 'eb') ?? sb };
	});
	const pr = xFirst(element, 'phoneticPr');
	if (!runs.length && !pr) return undefined;
	const phonetic: PhoneticText = { runs };
	if (pr) {
		const properties: PhoneticProperties = {};
		const fontId = numAttr(pr, 'fontId');
		if (fontId !== undefined) properties.fontId = fontId;
		const type = oneOf(PHONETIC_TYPES, att(pr, 'type'));
		if (type) properties.type = type;
		const alignment = oneOf(PHONETIC_ALIGNMENTS, att(pr, 'alignment'));
		if (alignment) properties.alignment = alignment;
		if (Object.keys(properties).length) phonetic.properties = properties;
	}
	return phonetic;
}

/**
 * Reads a `CT_Rst` (`<si>` or `<is>`): plain `<t>` or rich `<r>` runs, and the phonetic guide
 * (`rPh` runs and `phoneticPr`), kept on `phonetic`.
 */
export function parseRichString(
	element: XmlElement,
	palette: readonly string[] | undefined,
): SharedString {
	const phonetic = parsePhonetic(element);
	const withPhonetic = (value: SharedString): SharedString =>
		phonetic ? { ...value, phonetic } : value;
	const runs = xChildren(element, 'r');
	if (!runs.length) return withPhonetic({ text: xText(xFirst(element, 't')) });
	const parsed: RichTextRun[] = runs.map((run) => {
		const out: RichTextRun = { text: xText(xFirst(run, 't')) };
		const rPr = xFirst(run, 'rPr');
		if (rPr) {
			const font = parseFont(rPr, palette);
			if (Object.keys(font).length) out.font = font;
		}
		return out;
	});
	const text = parsed.map((run) => run.text).join('');
	return withPhonetic({ text, runs: parsed });
}

const LABEL = 'XLSX shared strings';
const LINE_ENDING_RE = /[\r\u0085\u2028]/;
const SST_OPEN_RE = /^(?:\uFEFF)?\s*(?:<\?xml\b[^?]*\?>\s*)?<sst\b([^>]*)>/;
const PLAIN_SI_RE =
	/\s*<si>(?:\s*<t(?:\s+xml:space=(?:"preserve"|'preserve'))?(?:\s*\/>|>([^<]*)<\/t>)\s*)?<\/si>/y;
const SST_CLOSE_RE = /\s*<\/sst>\s*$/y;

/**
 * Single-pass fast path for canonical plain-text `sharedStrings.xml` tables (`<si><t>...</t></si>`
 * without rich `<r>` runs or `<rPh>` phonetic guides). Returns `undefined` on any non-canonical
 * markup so {@link parseSharedStrings} transparently falls back to the XML parser.
 */
function tryParseSharedStringsFast(
	xml: string,
	maxXmlElements?: number,
): SharedString[] | undefined {
	if (xml.includes('<!') || xml.includes('<r>') || xml.includes('<r ') || xml.includes('<rPh')) {
		return undefined;
	}
	const openMatch = SST_OPEN_RE.exec(xml);
	if (!openMatch) return undefined;
	const attrs = openMatch[1] ?? '';
	if (!attrs.includes(`xmlns="${NS.x}"`) && !attrs.includes(`xmlns='${NS.x}'`)) {
		return undefined;
	}
	const maxNodes = maxXmlElements ?? DEFAULT_XLSX_LOAD_LIMITS.maxXmlElements;
	let nodes = 1; // <sst>
	let pos = openMatch[0].length;
	const out: SharedString[] = [];
	const len = xml.length;
	while (pos < len) {
		PLAIN_SI_RE.lastIndex = pos;
		const m = PLAIN_SI_RE.exec(xml);
		if (!m) {
			SST_CLOSE_RE.lastIndex = pos;
			if (SST_CLOSE_RE.test(xml)) return out;
			return undefined;
		}
		// Each plain <si><t>...</t></si> is 2 elements (or 1 for empty <si></si>).
		nodes += m[0].includes('<t') ? 2 : 1;
		if (nodes > maxNodes) return undefined;
		let raw = m[1] ?? '';
		if (raw.length > 0) {
			if (LINE_ENDING_RE.test(raw)) raw = normalizeXmlLineEndings(raw);
			if (raw.includes('&')) {
				const decoded = decodeXmlEntities(raw);
				if (decoded === undefined) return undefined;
				raw = decoded;
			}
			if (raw.includes('_x')) raw = decodeEscapes(raw);
		}
		out.push({ text: raw });
		pos = PLAIN_SI_RE.lastIndex;
	}
	return undefined;
}

/**
 * Reads the shared strings part. Canonical plain-text tables take the single-pass scanner; other
 * tables are read one `<si>` at a time with the light reader (a DOM of a large table cost about
 * 2 KiB per string), after the element and nesting limits the DOM parser checks; a part the light
 * reader declines is parsed whole, with the same result.
 */
export function parseSharedStrings(
	xml: string | undefined,
	palette: readonly string[] | undefined,
	maxXmlElements?: number,
): SharedString[] {
	if (!xml) return [];
	const fast = tryParseSharedStringsFast(xml, maxXmlElements);
	if (fast) return fast;
	const items = rootChildren(xml);
	if (items) {
		checkDataXml(xml, LABEL, maxXmlElements);
		try {
			const out: SharedString[] = [];
			for (const si of items) if (named(si, 'si', NS.x)) out.push(parseRichString(si, palette));
			return out;
		} catch (error) {
			if (!(error instanceof LiteDeclinedError)) throw error;
		}
	}
	const root = parseDataXml(xml, LABEL, maxXmlElements).documentElement;
	return xChildren(root, 'si').map((si) => parseRichString(si, palette));
}
