import { buildXml } from '../xml/index';
import { fail, type VisioPackageLimits } from './package-common';
import { attribute, children } from './sheet';
import { inspectXml } from './xml-validation';
import { localTextTarget, textTarget } from './edit-text-target';
import { encodeVisioPlainText, decodeVisioPlainText } from './plain-text';
import { replaceInstanceText, type MasterTemplate } from './edit-text-instance';

const plain = (node: Element) =>
	Array.from(node.childNodes).every((item) => item.nodeType === 3 || item.nodeType === 4);
const hasFields = (shape: Element) =>
	children(shape, 'Section').some((section) => attribute(section, 'N') === 'Field');

export async function replacePlainText(
	root: Element,
	document: Element,
	shapeId: string,
	text: string,
	check: () => void,
	assertDependencies: (shape: Element, text: Element) => Promise<void>,
	masterTemplate?: MasterTemplate,
): Promise<boolean> {
	const found = textTarget(root, shapeId, check);
	if (found.masterId !== undefined) {
		if (!masterTemplate)
			fail('UNSUPPORTED_TEXT_EDIT', 'Stencil shapes cannot be edited without their masters.');
		const template = await masterTemplate(found.masterId, found.masterShapeId);
		check();
		return replaceInstanceText(found.node, template, text);
	}
	const target = localTextTarget(root, document, shapeId, check);
	const texts = children(target, 'Text');
	if (texts.length !== 1)
		fail('UNSUPPORTED_TEXT_EDIT', 'Editing requires one existing local Text element.');
	const node = texts[0]!;
	if (!plain(node))
		fail('UNSUPPORTED_TEXT_EDIT', 'Rich text, fields and unknown text markup cannot be edited.');
	if (hasFields(target))
		fail(
			'UNSUPPORTED_TEXT_EDIT',
			'Replacing all text would remove its text fields; edit the text around the fields instead.',
		);
	if (decodeVisioPlainText(node.textContent ?? '') === text) return false;
	await assertDependencies(target, node);
	check();
	while (node.firstChild) node.removeChild(node.firstChild);
	node.appendChild(node.ownerDocument!.createTextNode(encodeVisioPlainText(text)));
	return true;
}

export function serializeEditedXml(
	root: Element,
	limits: VisioPackageLimits,
	check: () => void,
): { bytes: Uint8Array; nodes: number } {
	check();
	// CR text still needs a content-aware serializer; do not normalize it silently.
	const document = root.ownerDocument!;
	const pending: Node[] = [document];
	while (pending.length) {
		check();
		const node = pending.pop()!;
		if ((node.nodeType === 3 || node.nodeType === 4) && node.nodeValue?.includes('\r'))
			fail('UNSUPPORTED_XML_EDIT', 'Carriage-return text cannot be preserved by this writer.');
		for (const child of node.childNodes) pending.push(child);
	}
	// The shared serializer writes tabs, LF and CR in attribute values as character references.
	let xml = buildXml(document);
	// Serialization produces UTF-8 bytes, including for a UTF-16 source document.
	xml = xml.replace(/^<\?xml\s[^?]*\?>/, (declaration) =>
		declaration.replace(/encoding\s*=\s*(['"])[^'"]*\1/, 'encoding="UTF-8"'),
	);
	const nodes = inspectXml(xml, limits, check);
	const bytes = new TextEncoder().encode(xml);
	if (bytes.length > limits.maxEntryBytes)
		fail('LIMIT_ENTRY', 'Edited XML part exceeds byte limit.');
	return { bytes, nodes };
}
