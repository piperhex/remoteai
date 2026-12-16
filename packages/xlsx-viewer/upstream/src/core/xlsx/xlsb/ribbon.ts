// [MS-CUSTOMUI] 2.1.2 and [MS-CUSTOMUI2] 2.1.1. Ribbon buttons name macros by
// callback. Preserve their XML and local images together, without running callbacks.
import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { RIBBONS } from '../../opc/ribbon-types';
import {
	buildRelationshipsXml,
	nextRelationshipId,
	parseRelationshipsPart,
	relationshipsPartFor,
	type Relationship,
} from '../../opc/relationships';
import { parseXml } from '../../xml/index';
import type { Workbook } from '../model';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { rememberProjectSource } from '../vba-source';
import { isPackageImage } from './package-image';

function ribbonParts(source: SourceIndex, rel: Relationship, namespace: string) {
	const path = source.target('', rel);
	if (
		!path ||
		!/^customUI\/[\w.-]+\.xml$/i.test(path) ||
		source.contentType(path)?.toLowerCase() !== CONTENT_TYPES.xml
	)
		return;
	const xml = source.text(path);
	if (!xml) return;
	const root = parseXml(xml, { label: 'Excel ribbon' }).documentElement;
	if (root.localName !== 'customUI' || root.namespaceURI !== namespace) return;
	const paths = [path];
	const links = relationshipsPartFor(path);
	const data = source.text(links);
	if (data !== undefined) {
		for (const image of parseRelationshipsPart(data)) {
			const media = source.target(path, image);
			if (
				image.type !== RELATIONSHIP_TYPES.image ||
				!media ||
				!/^customUI\/(?:images\/)?[\w .-]+$/i.test(media) ||
				!isPackageImage(media, source.contentType(media) ?? '') ||
				!source.byteLength(media) ||
				source.has(relationshipsPartFor(media))
			)
				return;
			paths.push(media);
		}
		paths.push(links);
	}
	return paths;
}

export function retainRibbons(
	workbook: Workbook,
	source: SourceIndex,
	warn: (text: string) => void,
) {
	const parts = workbook.source?.parts ?? new Map<string, Uint8Array>();
	const projected = new SourceIndex(parts);
	const root = projected.rels('');
	const types = projected.contentTypes;
	const skipped = () => {
		workbook.requiresMacroCopy = true;
		warn(
			'Some custom ribbon controls or images could not be copied. Keep the original .xlsb file.',
		);
	};
	let changed = false;
	for (const [type, namespace] of RIBBONS) {
		const matches = [...source.rels('').values()].filter((link) => link.type === type);
		const rel = matches[0];
		if (!rel) continue;
		if (matches.length !== 1 || workbook.vba?.suspicious) {
			skipped();
			continue;
		}
		let paths;
		try {
			paths = ribbonParts(source, rel, namespace);
		} catch (error) {
			if (error instanceof Error && error.name === 'XmlLimitError') throw error;
		}
		if (!paths) {
			skipped();
			continue;
		}
		for (const path of paths) {
			parts.set(path, source.bytes(path)!);
			if (!path.endsWith('.rels')) types.overrides.set(`/${path}`, source.contentType(path)!);
		}
		const id = nextRelationshipId(new Set(root.keys()));
		root.set(id, { id, type, target: `/${paths[0]}`, mode: 'Internal' });
		changed = true;
	}
	if (!changed) return;
	types.defaults.set('rels', CONTENT_TYPES.rels);
	const encoder = new TextEncoder();
	parts.set(relationshipsPartFor(''), encoder.encode(buildRelationshipsXml(root)));
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
	workbook.source = { parts };
	rememberProjectSource(workbook, new SourceIndex(parts));
}
