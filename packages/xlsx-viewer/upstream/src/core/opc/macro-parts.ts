import { elements, parseXml } from '../xml/index';
import { normalizeNamespaceUri } from '../xml/strict-namespace-map';
import { contentTypeForPart } from './content-types';
import { partNameKey } from './part-names';
import { RELATIONSHIP_TYPES } from './relationship-types';
import {
	parseRelationshipsPart,
	relationshipsPartFor,
	resolvePartPath,
	type Relationship,
} from './relationships';
import { ATTACHED_TOOLBARS, RIBBONS, WORD_SHORTCUTS } from './ribbon-types';
import { contentTypeKey } from './vba-content-types';
import {
	PackageNameIndex,
	readContentTypes,
	type VbaPackageInfo,
	type VbaPackageReader,
} from './vba-part';

async function customizationLinks(
	reader: VbaPackageReader,
	index: PackageNameIndex,
	owner: string,
	accepts: (type: string) => boolean,
) {
	const item = index.find(relationshipsPartFor(owner));
	const xml = item && (await reader.text(item));
	return xml &&
		elements(parseXml(xml).documentElement).some((node) => accepts(node.getAttribute('Type') ?? ''))
		? parseRelationshipsPart(xml).filter((link) => accepts(link.type))
		: [];
}

export function ribbonLinks(reader: VbaPackageReader, index: PackageNameIndex) {
	return customizationLinks(reader, index, '', (type) => RIBBONS.has(type));
}

/** The package root references RibbonX implicitly. Its relationship ID can
 * change when a writer rebuilds the root. The ribbon's own image IDs are
 * referenced by the markup and must keep pointing at the same pictures. */
export async function macroParts(reader: VbaPackageReader, info: VbaPackageInfo) {
	const index = new PackageNameIndex(reader.names);
	const ribbons = await ribbonLinks(reader, index);
	const main = info.mainPart;
	const commands =
		main && (info.product === 'word' || info.product === 'excel')
			? await customizationLinks(
					reader,
					index,
					main,
					(type) => type === (info.product === 'word' ? WORD_SHORTCUTS : ATTACHED_TOOLBARS),
				)
			: [];
	const parts = new Set([...info.relatedParts, ...info.macroSheetParts]);
	if (info.partName) parts.add(info.partName);
	const customizationParts = new Set<string>();
	const customizationBindings = new Set<string>();
	if (!parts.size && !ribbons.length && !commands.length)
		return { parts, customizationParts, customizationBindings, metadata: '' };
	const types = await readContentTypes(reader);
	const links: string[] = [];
	const required = new Set<string>(['_rels/.rels', '[content_types].xml']);
	const target = (owner: string, rel: Relationship): string => {
		const path =
			rel.mode === 'Internal' && rel.target && !/[?#]/u.test(rel.target)
				? index.find(resolvePartPath(owner, rel.target))
				: undefined;
		if (!path) throw new Error('A custom ribbon, shortcut table, toolbar or image is missing.');
		return path;
	};
	const readLinks = async (owner: string, dependency?: string) => {
		const name = index.find(relationshipsPartFor(owner));
		if (!name) return;
		required.add(partNameKey(name));
		const data = await reader.text(name);
		if (!data) throw new Error('Missing Office relationships.');
		for (const link of parseRelationshipsPart(data)) {
			const type = normalizeNamespaceUri(link.type);
			links.push(JSON.stringify([owner, link.id, type, link.target, link.mode]));
			if (dependency) customizationBindings.add(JSON.stringify([owner, link.id, type, link.mode]));
			if (type === dependency && link.mode === 'Internal') {
				const child = target(owner, link);
				customizationParts.add(child);
				parts.add(child);
			}
		}
	};
	const schemas = new Set<string>();
	for (const link of [...ribbons, ...commands]) {
		if (schemas.has(link.type)) throw new Error('Ambiguous ribbon or command relationships.');
		schemas.add(link.type);
		const owner = RIBBONS.has(link.type) ? '' : main!;
		if (owner) required.add(partNameKey(relationshipsPartFor(owner)));
		const path = target(owner, link);
		const binding = JSON.stringify([owner, link.type, path]);
		customizationBindings.add(binding);
		links.push(binding);
		customizationParts.add(path);
		parts.add(path);
		if (link.type !== ATTACHED_TOOLBARS)
			await readLinks(path, owner ? ATTACHED_TOOLBARS : RELATIONSHIP_TYPES.image);
	}
	if (info.partName) await readLinks(info.partName);
	for (const path of new Set(info.macroSheetParts)) await readLinks(path);
	for (const path of parts) {
		required.add(partNameKey(path));
		links.push(JSON.stringify([path, contentTypeKey(contentTypeForPart(types, path) ?? '')]));
	}
	const seen = new Set<string>();
	for (const name of reader.names) {
		const key = partNameKey(name);
		if (!required.has(key)) continue;
		if (seen.has(key)) throw new Error('Ambiguous macro or customization part name.');
		seen.add(key);
	}
	return {
		parts,
		customizationParts,
		customizationBindings,
		metadata: JSON.stringify(links.sort()),
	};
}
