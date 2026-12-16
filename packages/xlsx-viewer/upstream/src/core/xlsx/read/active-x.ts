import { elements, parseXml, relAttr, type XmlElement } from '../../xml/index';
import type { FormControlObject } from '../model';
import { isWorkbookTooLargeError } from './limits';

const AX = 'http://schemas.microsoft.com/office/2006/activeX';
export const ACTIVEX_CONTENT = 'application/vnd.ms-office.activex+xml';

function attribute(node: XmlElement, key: string): string | undefined {
	if (node.hasAttributeNS(AX, key)) return node.getAttributeNS(AX, key) ?? '';
	return node.hasAttribute(key) ? (node.getAttribute(key) ?? '') : undefined;
}

/** [MS-XLSB] 2.1.7.1. Use the same passive description for a binary sheet
 * and a SpreadsheetML sheet. No host, class registration or event dispatch. */
export function readActiveX(xml: string) {
	if (!xml.includes('ocx')) return;
	let root: XmlElement;
	try {
		root = parseXml(xml, { label: 'XLSX ActiveX control' }).documentElement;
	} catch (error) {
		if (isWorkbookTooLargeError(error)) throw error;
		return;
	}
	if (root.namespaceURI !== AX || root.localName !== 'ocx') return;
	const activeX: NonNullable<FormControlObject['activeX']> = {};
	const classId = attribute(root, 'classid');
	if (classId) activeX.classId = classId;
	const properties: { name: string; value: string }[] = [];
	for (const node of elements(root)) {
		if (node.namespaceURI !== AX || node.localName !== 'ocxPr') continue;
		const name = attribute(node, 'name');
		const value = attribute(node, 'value');
		if (name && value !== undefined) properties.push({ name, value });
	}
	if (properties.length) activeX.properties = properties;
	const links = new Set<string>();
	const primary = relAttr(root, 'id');
	if (primary) links.add(primary);
	for (const tag of ['font', 'picture'])
		for (const item of Array.from(root.getElementsByTagNameNS(AX, tag))) {
			const id = relAttr(item, 'id');
			if (id) links.add(id);
		}
	const caption = properties.find(({ name }) => name.toLowerCase() === 'caption')?.value;
	return {
		control: { activeX, ...(caption ? { caption } : {}) },
		links,
		primary,
		persistence: attribute(root, 'persistence'),
	};
}
