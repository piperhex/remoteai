import { buildContentTypesXml } from '../../opc/content-types';
import { NS } from '../../xml/index';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import { buildRelationshipsXml, relationshipsPartFor } from '../../opc/relationships';
import type { Workbook, Worksheet } from '../model';
import { readHeaderFooterImages } from '../read/header-footer-images';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import type { BinaryObjects } from './objects';
import { isPackageImage } from './package-image';
import { projectSheet } from './project-sheet';

/** A header drawing is already VML. Preserve its placement and crop without
 * carrying the source binary worksheet or linking to external resources. */
export function attachPrintImages(
	workbook: Workbook,
	source: SourceIndex,
	sheets: ReadonlyMap<Worksheet, BinaryObjects>,
): void {
	const parts = (workbook.source ??= { parts: new Map() }).parts;
	const projected = new SourceIndex(parts);
	const types = projected.contentTypes;
	const encoder = new TextEncoder();
	const used = new Set<string>();
	function image(owner: string, id: string) {
		const rel = source.rels(owner).get(id);
		const path = rel?.type === REL.image && source.target(owner, rel);
		if (!path || !/^xl\/media\/[\w .-]+$/i.test(path) || source.has(relationshipsPartFor(path)))
			return;
		const contentType = source.contentType(path);
		const bytes = source.bytes(path);
		if (!contentType || !bytes?.length || !isPackageImage(path, contentType)) return;
		parts.set(path, bytes);
		types.overrides.set(`/${path}`, contentType);
		return { partName: path, contentType };
	}
	function header(sheet: Worksheet, owner: string, id: string) {
		const rel = source.rels(owner).get(id);
		const path = rel?.type === REL.vmlDrawing && source.target(owner, rel);
		if (
			!path ||
			!/^xl\/drawings\/[\w.-]+\.vml$/i.test(path) ||
			source.contentType(path) !== CONTENT_TYPES.vml ||
			used.has(path)
		)
			return false;
		used.add(path);
		const links = source.rels(path);
		if (!links.size || ![...links.keys()].every((key) => image(path, key))) return false;
		const images = readHeaderFooterImages(source, owner, id);
		if (!images) return false;
		sheet.headerFooterImages = images;
		parts.set(path, source.bytes(path)!);
		types.overrides.set(`/${path}`, CONTENT_TYPES.vml);
		parts.set(relationshipsPartFor(path), encoder.encode(buildRelationshipsXml(links)));
		projectSheet(parts, projected, sheet, (link) => {
			const ref = link(REL.vmlDrawing, path);
			sheet.preserved.set('legacyDrawingHF', [
				`<legacyDrawingHF xmlns="${NS.x}" xmlns:r="${NS.r}" r:id="${ref}"/>`,
			]);
			return '';
		});
		return true;
	}
	for (const [sheet, { target, report }] of sheets) {
		if (report.backgroundId) {
			const background = image(target, report.backgroundId);
			if (background) sheet.backgroundPicture = background;
			else report.unsupported.add('background pictures');
		}
		if (report.headerDrawingId && !header(sheet, target, report.headerDrawingId))
			report.unsupported.add('header and footer pictures');
	}
	types.defaults.set('rels', CONTENT_TYPES.rels);
	types.defaults.set('xml', CONTENT_TYPES.xml);
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
}
