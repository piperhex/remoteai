import { buildRelationshipsXml, relationshipsPartFor } from '../../opc/relationships';
import { NS } from '../../xml/index';
import type { Worksheet } from '../model';
import { CONTENT_TYPES, type SourceIndex } from '../read/package';

const encoder = new TextEncoder();

/** Add links to the synthetic XML source without disturbing a drawing or
 * header already projected onto this sheet. The writer regenerates sheetData. */
export function projectSheet(
	parts: Map<string, Uint8Array>,
	projected: SourceIndex,
	sheet: Worksheet,
	append: (link: (type: string, target: string) => string) => string,
): void {
	const part = (sheet.partName ??= `xl/worksheets/sheet${sheet.sheetId}.xml`);
	const links = projected.rels(part);
	let n = links.size;
	const fragment = append((type, target) => {
		let id: string;
		do id = `rId${++n}`;
		while (links.has(id));
		links.set(id, { id, type, target: `/${target}`, mode: 'Internal' });
		return id;
	});
	const xml =
		projected.text(part) ?? `<worksheet xmlns="${NS.x}" xmlns:r="${NS.r}"><sheetData/></worksheet>`;
	parts.set(part, encoder.encode(xml.replace('</worksheet>', () => fragment + '</worksheet>')));
	parts.set(relationshipsPartFor(part), encoder.encode(buildRelationshipsXml(links)));
	projected.contentTypes.overrides.set(`/${part}`, CONTENT_TYPES.worksheet);
}
