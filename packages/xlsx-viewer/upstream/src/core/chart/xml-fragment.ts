// Raw XML fragments of a chart part (`c:spPr` children, text bodies, extension lists): serialised
// once by the parser and re-emitted by the writer. The serializer repeats the declaration of every
// prefix a fragment uses; the writer drops those the part root already declares, so a fragment
// written back under the same root reproduces the source bytes.
import {
	LiteElement,
	NS,
	buildXml,
	elements,
	parseXml,
	serializeLiteElement,
	type XmlElement,
} from '../xml/index';

/** Prefix -> namespace bindings a fragment is written under. */
export type NamespaceBindings = ReadonlyMap<string, string>;

/** The bindings every chart part root declares (`c`, `a`, `r`). */
export const CHART_ROOT_BINDINGS: NamespaceBindings = new Map([
	['c', NS.c],
	['a', NS.a],
	['r', NS.r],
]);

const ROOT_DECLARATIONS = [...CHART_ROOT_BINDINGS]
	.map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`)
	.join('');

/** Parses retained XML children with the same bindings as the parent chart part. */
export function parseChartFragment(local: string, xml: string): XmlElement {
	return parseXml(`<c:${local}${ROOT_DECLARATIONS}>${xml}</c:${local}>`, { label: 'Chart' })
		.documentElement;
}

const DECLARATION = / xmlns:([A-Za-z_][\w.-]*)="([^"]*)"/g;

/**
 * Removes the declarations of `xml` that repeat a binding in `bindings`. A prefix the fragment also
 * binds to another namespace is left alone, so no rebinding inside the fragment changes meaning.
 */
export function stripDeclarations(xml: string, bindings: NamespaceBindings): string {
	if (!xml.includes(' xmlns:')) return xml;
	const conflicting = new Set<string>();
	for (const [, prefix, uri] of xml.matchAll(DECLARATION))
		if (prefix !== undefined && bindings.has(prefix) && bindings.get(prefix) !== uri)
			conflicting.add(prefix);
	return xml.replace(DECLARATION, (match, prefix: string, uri: string) =>
		bindings.get(prefix) === uri && !conflicting.has(prefix) ? '' : match,
	);
}

/** The child elements of `element`, serialised, with the chart root's declarations dropped. */
export const innerXml = (element: XmlElement): string => {
	if (element instanceof LiteElement) {
		const kids = element.childNodes;
		let out = '';
		for (let i = 0; i < kids.length; i++) {
			const child = kids[i];
			if (child && typeof child !== 'string') {
				out += serializeLiteElement(child, CHART_ROOT_BINDINGS);
			}
		}
		return out.includes(' xmlns:') ? stripDeclarations(out, CHART_ROOT_BINDINGS) : out;
	}
	return stripDeclarations(elements(element).map(buildXml).join(''), CHART_ROOT_BINDINGS);
};
