// Inserting pictures: a new media part in the workbook's package and the image drawing object.
import type { DrawingAnchor, ImageObject, Workbook } from '../model';
import { type EditContext, sheetAt } from './context';

/** File extensions for the picture types Excel accepts. */
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
	'image/png': 'png',
	'image/jpeg': 'jpeg',
	'image/gif': 'gif',
	'image/bmp': 'bmp',
	'image/tiff': 'tiff',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
	'image/x-emf': 'emf',
	'image/x-wmf': 'wmf',
};

/** A media part name not used by the workbook's package yet (`xl/media/imageN.ext`). */
export function newMediaPart(workbook: Workbook, contentType: string): string {
	const ext =
		contentType === 'image/svg+xml'
			? 'svg'
			: (IMAGE_EXTENSIONS[contentType] ?? contentType.split('/').pop() ?? 'bin');
	const taken = new Set([...(workbook.source?.parts.keys() ?? [])].map((p) => p.toLowerCase()));
	for (const sheet of workbook.sheets)
		for (const d of sheet.drawings) if (d.kind === 'image') taken.add(d.partName.toLowerCase());
	for (let n = 1; ; n++) {
		const name = `xl/media/image${n}.${ext}`;
		if (!taken.has(name)) return name;
	}
}

/**
 * Inserts a picture. Its bytes are stored in the workbook's package (created when the workbook
 * has none) under a new media part, which the writer copies on save. Returns the image.
 */
export function addImage(
	ctx: EditContext,
	s: number,
	bytes: Uint8Array,
	contentType: string,
	anchor: DrawingAnchor,
	name?: string,
	svg?: Uint8Array,
): ImageObject {
	const { workbook } = ctx;
	const sheet = sheetAt(workbook, s);
	if (!contentType.startsWith('image/')) throw new Error(`Not an image type: ${contentType}`);
	if (svg && contentType === 'image/svg+xml')
		throw new Error('An SVG original needs a raster picture fallback.');
	const partName = newMediaPart(workbook, contentType);
	const svgPartName = svg ? newMediaPart(workbook, 'image/svg+xml') : undefined;
	return ctx.run(
		'Insert picture',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['drawings'] }],
		() => {
			workbook.source ??= { parts: new Map() };
			workbook.source.parts.set(partName, bytes.slice());
			if (svgPartName && svg) workbook.source.parts.set(svgPartName, svg.slice());
			const image: ImageObject = {
				kind: 'image',
				anchor: structuredClone(anchor),
				partName,
				contentType,
			};
			if (name) image.name = name;
			if (svgPartName) image.svgPartName = svgPartName;
			sheet.drawings.push(image);
			return structuredClone(image);
		},
		{ sheet: s },
	);
}
