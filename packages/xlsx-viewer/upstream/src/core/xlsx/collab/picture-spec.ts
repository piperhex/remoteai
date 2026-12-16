// Floating pictures as keyed entries (`xlsx:pictures`), last writer wins per picture: the whole
// `ImageObject` (anchor, name, alt text, crop, effects, frame format) with `h`, the SHA-256 of its
// bytes, in place of its part name. The bytes travel once per distinct picture in `xlsx:media`,
// shared with in-cell pictures (cell-pictures.ts), under the same rules: PNG, JPEG or GIF the
// raster check accepts, at most `MAX_SHARED_CELL_PICTURE_BYTES`. Any other picture (an SVG
// original's raster fallback is shared, the SVG is not; EMF, BMP, larger files) stays with its peer.
// The part names and the anchor XML as read belong to the package of the peer that holds them.
import type { ImageObject } from '../model';
import type { PartSpec } from './keyed';
import { isText } from './part-specs';
import { isRecord } from './schema';

/** What the picture entries need from the workbook's media (a `PictureBridge`). */
export interface PictureMedia {
	hashOfPart: (partName: string, contentType: string) => string | undefined;
	partOfHash: (h: unknown) => { partName: string; contentType: string } | undefined;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const LOCAL = ['partName', 'contentType', 'svgPartName', 'sourceXml', 'localMacro'] as const;

/** Whether the room may carry `image` (its bytes are a shareable raster picture). */
export const pictureShareable = (media: PictureMedia, image: ImageObject): boolean =>
	media.hashOfPart(image.partName, image.contentType) !== undefined;

export function pictureSpec(media: PictureMedia): PartSpec<ImageObject> {
	return {
		encode: (image) => {
			const h = media.hashOfPart(image.partName, image.contentType);
			if (h === undefined) return undefined;
			const out = clone(image) as unknown as Record<string, unknown>;
			for (const key of LOCAL) delete out[key];
			out.h = h;
			return out;
		},
		decode: (raw) => {
			if (
				!isRecord(raw) ||
				raw.kind !== 'image' ||
				!isRecord(raw.anchor) ||
				!isRecord(raw.anchor.from) ||
				LOCAL.some((key) => raw[key] !== undefined) ||
				(raw.name !== undefined && !isText(raw.name, 255)) ||
				(raw.description !== undefined && !isText(raw.description)) ||
				(raw.geometry !== undefined && !(isText(raw.geometry, 64) && /^\w+$/.test(raw.geometry))) ||
				JSON.stringify(raw).length > 1_048_576
			)
				return undefined;
			const part = media.partOfHash(raw.h);
			if (!part) return undefined;
			const { h: _hash, ...rest } = clone(raw);
			return { ...rest, ...part } as unknown as ImageObject;
		},
		natural: (e) => {
			const name = (e as { name?: unknown }).name;
			return typeof name === 'string' ? name : undefined;
		},
		adopt: (decoded, local) => {
			// The anchor XML as read keeps extensions; the writer applies the model over it.
			if (local?.sourceXml !== undefined && local.partName === decoded.partName)
				decoded.sourceXml = local.sourceXml;
			if (local?.localMacro !== undefined && local.partName === decoded.partName)
				decoded.localMacro = local.localMacro;
			if (local?.svgPartName !== undefined && local.partName === decoded.partName)
				decoded.svgPartName = local.svgPartName;
		},
	};
}
