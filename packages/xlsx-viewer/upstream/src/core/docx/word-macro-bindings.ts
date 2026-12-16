import { decodeXmlPartText } from '../xml/decode';
import { editWordFieldBindings } from './field-macro-bindings';
import { rewriteXmlValues } from '../xml/rewrite-values';
import { normalizeNamespaceUri } from '../xml/strict-namespace-map';
import { contentTypeForPart } from '../opc/content-types';
import { partNameKey } from '../opc/part-names';
import { assertExclusiveTargets } from '../opc/part-references';
import { RELATIONSHIP_TYPES as rel } from '../opc/relationship-types';
import { isRelationshipsItem } from '../opc/relationships';
import { WORD_SHORTCUTS as KEYS } from '../opc/ribbon-types';
import {
	MAIN_PART_RELATIONSHIPS,
	PackageNameIndex,
	readContentTypes,
	readPartRelationships,
	type VbaPackageReader,
} from '../opc/vba-part';

const WNE = 'http://schemas.microsoft.com/office/word/2006/wordml';
const stories = new Map<string, string>([
	[rel.header, 'hdr'],
	[rel.footer, 'ftr'],
	[rel.footnotes, 'footnotes'],
	[rel.endnotes, 'endnotes'],
]);

type Rename = (name: string) => string | undefined;

/** Only literal local Module.Procedure or Project.Module.Procedure names.
 * Never redirect an attached template's macro to the document. */
function localNames(project: string, names: ReadonlyMap<string, string>): Rename {
	const prefix = project.toLowerCase() + '.';
	return (name) => {
		const key = name.toLowerCase();
		const direct = names.get(key);
		if (direct) return direct;
		if (!key.startsWith(prefix)) return undefined;
		const qualified = names.get(key.slice(prefix.length));
		return qualified && `${project}.${qualified}`;
	};
}

// [MS-OFFMACRO2] CT_Mcd stores both the qualified name and its uppercase key.
// Keep the event list, help strings and encryption metadata as written.
function supplemental(bytes: Uint8Array, rename: Rename) {
	const xml = decodeXmlPartText(bytes, true);
	const changed = rewriteXmlValues(xml, 'Word VBA data', (node, replace) => {
		if (!node.parentNode && (node.namespaceURI !== WNE || node.localName !== 'vbaSuppData'))
			throw new Error('The Word macro data has an unexpected root.');
		if (node.namespaceURI !== WNE) return false;
		if (
			node.localName !== 'mcd' ||
			node.parentNode?.localName !== 'mcds' ||
			node.parentNode.parentNode?.localName !== 'vbaSuppData'
		)
			return;
		const attrs = node.attributes;
		const name = attrs.getNamedItemNS(WNE, 'name');
		const key = attrs.getNamedItemNS(WNE, 'macroName');
		const next = rename(name?.value ?? key?.value ?? '');
		if (!next && !(key && rename(key.value))) return;
		if (!next || (key && name && name.value.toUpperCase() !== key.value.toUpperCase()))
			throw new Error('The Word macro name and lookup key disagree.');
		if (name) replace(name, next);
		if (key) replace(key, next.toUpperCase());
	});
	return changed === undefined ? bytes : new TextEncoder().encode(changed);
}

// [MS-OI29500] 3.1.2.1.1.11. Leave built-in commands, WLL bindings and
// the binary toolbar data alone, even when they use the same name.
function shortcuts(xml: string, rename: Rename) {
	return rewriteXmlValues(xml, 'Word shortcuts', (node, replace) => {
		if (!node.parentNode && (node.namespaceURI !== WNE || node.localName !== 'tcg'))
			throw new Error('The Word shortcut part has an unexpected root.');
		if (node.namespaceURI !== WNE) return false;
		const list = node.parentNode?.parentNode;
		if (
			node.localName !== 'macro' ||
			node.parentNode?.localName !== 'keymap' ||
			(list?.localName !== 'keymaps' && list?.localName !== 'keymapsBad') ||
			list.parentNode?.localName !== 'tcg'
		)
			return;
		const key = node.attributes.getNamedItemNS(WNE, 'macroName');
		if (!key) return;
		const next = rename(key.value);
		if (next) replace(key, next.toUpperCase());
	});
}

/** Stage all bindings against the same package snapshot as the VBA edit.
 * The project plan handles the supplemental part and its ownership separately. */
export async function wordMacroEdits(
	reader: VbaPackageReader,
	main: string,
	data: Uint8Array | undefined,
	project: string,
	names: ReadonlyMap<string, string>,
) {
	const edits = new Map<string, { xml: string }>();
	const rename = localNames(project, names);
	const index = new PackageNameIndex(reader.names);
	const types = await readContentTypes(reader);
	const owners = new Map<string, string>();
	const original = await reader.text(main);
	if (!original) throw new Error('The Word document part is missing.');
	const body = editWordFieldBindings(original, 'document', rename);
	if (body) edits.set(main, { xml: body });
	let keys = false;
	for (const { relationship, target } of await readPartRelationships(reader, index, main)) {
		const type = normalizeNamespaceUri(relationship.type);
		const root = stories.get(type);
		if (type !== KEYS && !root) continue;
		if (type === KEYS && keys) throw new Error('The document has competing shortcut parts.');
		if (type === KEYS) keys = true;
		const path = index.find(target);
		if (!path || isRelationshipsItem(path) || /[?#]/u.test(relationship.target))
			throw new Error('A Word macro binding has no local XML part.');
		const xml = await reader.text(path);
		if (!xml) throw new Error('A Word macro binding part is missing.');
		const changed = root ? editWordFieldBindings(xml, root, rename) : shortcuts(xml, rename);
		if (!changed) continue;
		const expected = root
			? `application/vnd.openxmlformats-officedocument.wordprocessingml.${type.slice(type.lastIndexOf('/') + 1)}+xml`
			: 'application/vnd.ms-word.keymapcustomizations+xml';
		if (contentTypeForPart(types, path)?.toLowerCase() !== expected || edits.has(path))
			throw new Error('A Word macro binding has an ambiguous part type or owner.');
		edits.set(path, { xml: changed });
		owners.set(partNameKey(path), relationship.type);
	}
	const mainKey = partNameKey(main);
	const targets = new Set(owners.keys());
	if (body) targets.add(mainKey);
	await assertExclusiveTargets(reader, targets, (type, target, parent) => {
		if (target === mainKey) return parent === '' && MAIN_PART_RELATIONSHIPS.has(type);
		return parent === mainKey && owners.get(target) === type && owners.delete(target);
	});
	if (owners.size) throw new Error('A Word macro binding has no unique owner.');
	return { edits, data: data && supplemental(data, rename) };
}
