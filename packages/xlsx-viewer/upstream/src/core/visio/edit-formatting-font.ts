import { attribute, children } from './sheet';
import { fail } from './package-common';

/** VisioDocument children that follow FaceNames, in schema order. */
const AFTER_FACE_NAMES = [
	'StyleSheets',
	'DocumentSheet',
	'EventList',
	'HeaderFooter',
	'PublishSettings',
	'Comments',
];

/** Documents whose font table an edit grew; the edit saves `document.xml` for them. */
const grown = new WeakSet<Element>();

/** Whether a font edit added a FaceName to `document` since the last call; clears the mark. */
export function takeAddedFaceNames(document: Element): boolean {
	const added = grown.has(document);
	grown.delete(document);
	return added;
}

function faceNames(document: Element): Element {
	const containers = children(document, 'FaceNames');
	if (containers.length > 1)
		fail('UNSUPPORTED_FORMAT_EDIT', 'Font family requires one document FaceNames table.');
	if (containers[0]) return containers[0];
	const table = document.ownerDocument!.createElementNS(document.namespaceURI, 'FaceNames');
	const next = Array.from(document.childNodes).find(
		(node) => node.nodeType === 1 && AFTER_FACE_NAMES.includes((node as Element).localName),
	);
	document.insertBefore(table, next ?? null);
	grown.add(document);
	return table;
}

/**
 * The Character.Font value for `family`. Native Visio 2013+ FaceNames use names; older source
 * fixtures can carry numeric IDs. A family the drawing does not list yet is added to its FaceNames
 * table (with the next ID when the table uses IDs), as Visio does when a font is first applied.
 */
export function formattingFont(
	document: Element,
	family: string,
): { value: string; formula?: string } {
	const table = faceNames(document);
	const fonts = children(table, 'FaceName');
	const ids = new Set<string>();
	for (const font of fonts) {
		const id = attribute(font, 'ID');
		if (id === undefined) continue;
		if (!/^\d+$/.test(id) || ids.has(id))
			fail('UNSUPPORTED_FORMAT_EDIT', 'Explicit document font IDs must be numeric and unique.');
		ids.add(id);
	}
	const matches = fonts.filter(
		(font) =>
			(attribute(font, 'Name') ?? attribute(font, 'NameU'))?.toLowerCase() === family.toLowerCase(),
	);
	if (matches.length > 1)
		fail('UNSUPPORTED_FORMAT_EDIT', 'Font family must match one document FaceName, not several.');
	let font = matches[0];
	if (!font) {
		if (ids.size && ids.size !== fonts.length)
			fail('UNSUPPORTED_FORMAT_EDIT', 'Document FaceNames mix explicit and implicit font IDs.');
		font = document.ownerDocument!.createElementNS(table.namespaceURI, 'FaceName');
		if (ids.size) font.setAttribute('ID', String(Math.max(...[...ids].map(Number)) + 1));
		font.setAttribute('Name', family);
		font.setAttribute('NameU', family);
		table.appendChild(font);
		grown.add(document);
	}
	const id = attribute(font, 'ID');
	if (id !== undefined) return { value: id };
	const name = attribute(font, 'Name') ?? attribute(font, 'NameU')!;
	return { value: name, formula: `FONT("${name.replaceAll('"', '""')}")` };
}
