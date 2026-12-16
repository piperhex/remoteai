// Small DOM helpers for the DrawingML (and diagram) parsers, over the shared `xml` area.
import {
	LiteElement,
	NS,
	children,
	elements,
	first,
	isElement,
	type XmlElement,
} from '../xml/index';
import type { AttributeReader } from './types';

export { children, elements, first, isElement, NS };
export type { XmlElement };

/** Reads an attribute by local name regardless of its prefix (`r:dm` and `dm` are the same here). */
export function readAttributeByLocalName(
	element: XmlElement | null | undefined,
	name: string,
): string | undefined {
	if (!element) return undefined;
	if (element instanceof LiteElement) {
		const attrs = element.attrs;
		for (let i = 0; i < attrs.length; i += 2) {
			if (attrs[i] === name) return attrs[i + 1];
		}
		for (let i = 0; i < attrs.length; i += 2) {
			const attrName = attrs[i]!;
			const colon = attrName.indexOf(':');
			if (colon > 0 && attrName.length - colon - 1 === name.length && attrName.endsWith(name)) {
				return attrs[i + 1];
			}
		}
		return undefined;
	}
	const direct = element.getAttribute(name);
	if (direct !== null) return direct;
	const attributes = element.attributes;
	if (!attributes || attributes.length === 0) return undefined;
	for (let index = 0; index < attributes.length; index++) {
		const candidate = attributes.item(index);
		if (candidate && candidate.prefix !== null && candidate.localName === name)
			return candidate.value;
	}
	return undefined;
}

/** Reads an attribute by local name regardless of its prefix (`r:dm` and `dm` are the same here). */
export function attributeReader(element: XmlElement | null | undefined): AttributeReader {
	return (name) => readAttributeByLocalName(element, name);
}

/** A trimmed, non-empty attribute value. */
export function stringAttribute(
	element: XmlElement | null | undefined,
	name: string,
): string | undefined {
	const value = readAttributeByLocalName(element, name)?.trim();
	return value ? value : undefined;
}

/** An integer attribute (base 10); `undefined` when absent or not a number. */
export function integerAttribute(
	element: XmlElement | null | undefined,
	name: string,
): number | undefined {
	const raw = readAttributeByLocalName(element, name);
	if (raw === undefined) return undefined;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) ? parsed : undefined;
}

/** `1`, `true` -> true; `0`, `false` -> false; otherwise `undefined`. */
export function booleanAttribute(
	element: XmlElement | null | undefined,
	name: string,
): boolean | undefined {
	const raw = readAttributeByLocalName(element, name);
	if (raw === undefined) return undefined;
	const value = raw.trim().toLowerCase();
	if (value === '1' || value === 'true') return true;
	if (value === '0' || value === 'false') return false;
	return undefined;
}

/** All descendant elements with a local name, in document order, in any namespace. */
export function descendants(root: XmlElement, local: string): XmlElement[] {
	const result: XmlElement[] = [];
	const visit = (node: XmlElement) => {
		const nodes = node.childNodes;
		for (let i = 0; i < nodes.length; i++) {
			const child = nodes[i];
			if (!child || child.nodeType !== 1) continue;
			const el = child as XmlElement;
			if (el.localName === local) result.push(el);
			visit(el);
		}
	};
	visit(root);
	return result;
}
