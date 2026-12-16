import {
	MAX_LOCAL_OBJECT_BYTES,
	readEmbeddableOfficePackage,
	RELATIONSHIP_TYPES as REL,
} from '../../opc/index';
import { relationshipsPartFor } from '../../opc/relationships';
import { NS, first, parseXml } from '../../xml/index';
import type { ImageObject, Workbook, Worksheet } from '../model';
import { nonVisual } from '../read/drawing-frames';
import { parseVmlAnchor } from '../read/form-control';
import { matchesOfficePackage } from '../read/local-object';
import type { SourceIndex } from '../read/package';
import { isPackageImage } from './package-image';
import type { SheetReport } from './sheet';

export interface BinaryObjects {
	target: string;
	report: SheetReport;
}

export interface LegacyPictures {
	part: string;
	previews: ReturnType<typeof import('../read/form-button').legacyFormControls>['pictures'];
	complete: boolean;
}

function pictureFrames(sheet: Worksheet) {
	const frames = new Map<number, { image: ImageObject; index: number } | null>();
	sheet.drawings.forEach((image, index) => {
		if (image.kind !== 'image' || !image.sourceXml) return;
		const root = parseXml(image.sourceXml).documentElement;
		const pic = first(root, 'pic', NS.xdr);
		const id = pic && Number(nonVisual(pic)?.getAttribute('id'));
		if (id) frames.set(id, frames.has(id) ? null : { image, index });
	});
	return frames;
}

export function legacyPreview(
	source: SourceIndex,
	legacy: LegacyPictures | undefined,
	shapeId: number,
) {
	const data = legacy?.previews.get(shapeId);
	if (!legacy || !data) return;
	const rel = source.rels(legacy.part).get(data.id);
	const path = rel?.type === REL.image && source.target(legacy.part, rel);
	if (!path || !/^xl\/media\/[\w .-]+$/i.test(path) || source.has(relationshipsPartFor(path)))
		return;
	const type = source.contentType(path);
	const anchor = parseVmlAnchor(data.anchor);
	if (!type || !isPackageImage(path, type) || !anchor || !source.byteLength(path)) return;
	return { partName: path, contentType: type, anchor };
}

/** Bind a package to its own preview by shape id. Object records and drawing
 * frames can arrive in different orders. Keep the embedded ZIP unchanged. */
export async function attachBinaryObjects(
	workbook: Workbook,
	source: SourceIndex,
	objects: ReadonlyMap<Worksheet, BinaryObjects>,
	pictures: ReadonlyMap<Worksheet, LegacyPictures>,
	warn: (message: string) => void,
): Promise<void> {
	const checked = new Map<string, boolean>();
	for (const [sheet, { target, report }] of objects) {
		const legacy = pictures.get(sheet);
		const frames = pictureFrames(sheet);
		const records = report.embedded ?? [];
		const seen = new Set<number>();
		const duplicate = new Set<number>();
		for (const { shapeId } of records) {
			if (seen.has(shapeId)) duplicate.add(shapeId);
			seen.add(shapeId);
		}
		let loaded = 0;
		for (const { id, shapeId, progId, content } of records) {
			const rel = source.rels(target).get(id);
			const part = rel?.type === REL.package && source.target(target, rel);
			if (
				!part ||
				duplicate.has(shapeId) ||
				!/^xl\/embeddings\/[\w .-]+$/i.test(part) ||
				source.has(relationshipsPartFor(part))
			)
				continue;
			const type = source.contentType(part);
			if (!type || !matchesOfficePackage(part, type, progId)) continue;
			const frame = frames.get(shapeId);
			if (frame === null) continue;
			const preview = frame?.image ?? legacyPreview(source, legacy, shapeId);
			if (!preview) continue;
			const bytes = source.bytes(part);
			if (!bytes?.length || bytes.length > MAX_LOCAL_OBJECT_BYTES) continue;
			if (!checked.has(part)) {
				try {
					await readEmbeddableOfficePackage(bytes, part.split('.').pop()!);
					checked.set(part, true);
				} catch {
					checked.set(part, false);
				}
			}
			if (!checked.get(part)) continue;
			const parts = (workbook.source ??= { parts: new Map() }).parts;
			parts.set(part, bytes);
			if (!frame) parts.set(preview.partName, source.bytes(preview.partName)!);
			sheet.drawings[frame?.index ?? sheet.drawings.length] = {
				kind: 'embeddedObject',
				name: frame?.image.name || part.slice(part.lastIndexOf('/') + 1),
				partName: part,
				progId,
				contentType: type,
				previewPartName: preview.partName,
				previewContentType: preview.contentType,
				anchor: preview.anchor,
				...(content ? { showContent: true } : {}),
			};
			legacy?.previews.delete(shapeId);
			loaded++;
		}
		if (loaded !== records.length) {
			report.unsupported.add('embedded objects');
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
		}
	}
	for (const [sheet, { previews }] of pictures) {
		if (!previews.size) continue;
		workbook.requiresMacroCopy = true;
		warn(
			`Some legacy objects on "${sheet.name}" could not be converted. Keep the original .xlsb file.`,
		);
	}
}
