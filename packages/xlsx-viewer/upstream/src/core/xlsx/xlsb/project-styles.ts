import type { ContentTypes } from '../../opc/content-types';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	nextRelationshipId,
	parseRelationships,
	relationshipsPartFor,
} from '../../opc/relationships';
import { NS } from '../../xml/index';
import { CONTENT_TYPES } from '../read/package';

/** Tables and phonetic guides reference differential styles and fonts by id. Keep both pools
 * in the projected package alongside the workbook and VBA links. */
export function attachStyles(
	parts: Map<string, Uint8Array>,
	types: ContentTypes,
	xml: string,
): void {
	const book = 'xl/workbook.xml';
	const encoder = new TextEncoder();
	if (!parts.has(book)) {
		parts.set(book, encoder.encode(`<workbook xmlns="${NS.x}"/>`));
		types.overrides.set(`/${book}`, CONTENT_TYPES.workbook);
	}
	const path = relationshipsPartFor(book);
	const existing = parts.get(path);
	const links = parseRelationships(existing && new TextDecoder().decode(existing));
	const id = nextRelationshipId(new Set(links.keys()));
	links.set(id, { id, type: RELATIONSHIP_TYPES.styles, target: 'styles.xml', mode: 'Internal' });
	parts.set(path, encoder.encode(buildRelationshipsXml(links)));
	parts.set('xl/styles.xml', encoder.encode(xml));
	types.defaults.set('rels', CONTENT_TYPES.rels);
	types.overrides.set('/xl/styles.xml', CONTENT_TYPES.styles);
}
