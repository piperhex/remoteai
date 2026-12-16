import { rewriteXmlValues } from '../xml/rewrite-values';
import { contentTypeForPart } from './content-types';
import { ribbonLinks } from './macro-parts';
import { partNameKey } from './part-names';
import { assertExclusiveTargets } from './part-references';
import { isRelationshipsItem, resolvePartPath } from './relationships';
import { RIBBONS } from './ribbon-types';
import { PackageNameIndex, readContentTypes, type VbaPackageReader } from './vba-part';

// ST_Delegate attributes in [MS-CUSTOMUI] and [MS-CUSTOMUI2]. Do not
// substitute identical strings in labels, tags, IDs, images or extension XML.
const callbacks = new Set([
	'onLoad',
	'loadImage',
	'onAction',
	'onChange',
	'getContent',
	'getEnabled',
	'getVisible',
	'getImage',
	'getLabel',
	'getText',
	'getDescription',
	'getKeytip',
	'getScreentip',
	'getSupertip',
	'getShowImage',
	'getShowLabel',
	'getSize',
	'getPressed',
	'getItemCount',
	'getItemLabel',
	'getItemScreentip',
	'getItemSupertip',
	'getItemImage',
	'getItemID',
	'getItemWidth',
	'getItemHeight',
	'getSelectedItemIndex',
	'getSelectedItemID',
	'getHelperText',
	'getTitle',
]);

function patchRibbon(xml: string, namespace: string, names: ReadonlyMap<string, string>) {
	return rewriteXmlValues(xml, 'Office custom ribbon', (node, replace) => {
		if (!node.parentNode && (node.localName !== 'customUI' || node.namespaceURI !== namespace))
			throw new Error('The custom ribbon does not match its declared Office format.');
		if (node.namespaceURI !== namespace) return false;
		for (const attr of node.attributes) {
			if (attr.namespaceURI || !callbacks.has(attr.name)) continue;
			const replacement = names.get(attr.value.toLowerCase());
			if (replacement) replace(attr, replacement);
		}
	});
}

/** Prepare ribbon changes alongside the project. Only the package root may
 * own the markup. No image or other dependency is rewritten. */
export async function ribbonCallbackEdits(
	reader: VbaPackageReader,
	names: ReadonlyMap<string, string>,
) {
	const edits = new Map<string, { type: string; xml: string }>();
	if (!names.size) return edits;
	const index = new PackageNameIndex(reader.names);
	const links = await ribbonLinks(reader, index);
	if (!links.length) return edits;
	const types = await readContentTypes(reader);
	const schemas = new Set<string>();
	const owners = new Map<string, string>();
	for (const link of links) {
		const namespace = RIBBONS.get(link.type);
		const path =
			link.mode === 'Internal' && link.target && !/[?#]/u.test(link.target)
				? index.find(resolvePartPath('', link.target))
				: undefined;
		if (
			!namespace ||
			schemas.has(link.type) ||
			!path ||
			isRelationshipsItem(path) ||
			contentTypeForPart(types, path)?.toLowerCase() !== 'application/xml'
		)
			throw new Error('The custom ribbon has no unique local XML part.');
		schemas.add(link.type);
		const original = await reader.text(path);
		if (!original) throw new Error('The custom ribbon is missing.');
		const xml = patchRibbon(original, namespace, names);
		if (!xml) continue;
		edits.set(path, { type: link.type, xml });
		owners.set(partNameKey(path), link.type);
	}
	await assertExclusiveTargets(reader, new Set(owners.keys()), (type, target, parent) => {
		if (parent !== '' || owners.get(target) !== type) return false;
		return owners.delete(target);
	});
	if (owners.size) throw new Error('The custom ribbon has an ambiguous relationship.');
	return edits;
}
