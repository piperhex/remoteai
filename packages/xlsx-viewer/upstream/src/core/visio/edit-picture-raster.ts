import { decodeInspectedJpeg } from '../drawingml/jpeg-raster';
import { decodeInspectedPng, type DecodedRaster } from '../drawingml/raster-decode';
import { encodePng } from '../drawingml/raster-encode';
import { inspectRasterImageStructure, RASTER_IMAGE_LIMITS } from '../drawingml/raster-image';
import { encodeJpeg, resampleRaster } from '../drawingml/raster-resample';
import { RELATIONSHIP_TYPES } from '../opc/relationship-types';
import { relationshipSource } from '../opc/relationships';
import { forEachDescendantNS, relAttr } from '../xml/index';
import { editableCell } from './edit-geometry-admission';
import { cells, numeric } from './edit-geometry-cells';
import {
	pictureShape,
	type VisioPictureAdjustEdit,
	type VisioPictureBalanceEdit,
	type VisioPictureCompressEdit,
} from './edit-picture-adjust';
import { visioRecalculationContext } from './edit-recalculate-context';
import { fail } from './package-common';
import type { VisioPackage } from './package';
import { visioPageGeometryScale } from './page-scale';
import { children, readSheet } from './sheet';

const UNSUPPORTED = 'Select an embedded PNG or JPEG picture.';

async function decode(bytes: Uint8Array) {
	try {
		const info = inspectRasterImageStructure(bytes, RASTER_IMAGE_LIMITS);
		const raster =
			info.mimeType === 'image/jpeg'
				? await decodeInspectedJpeg(bytes, info)
				: decodeInspectedPng(bytes, info);
		if (raster) return { raster, jpeg: info.mimeType === 'image/jpeg' };
	} catch {
		// The bounded decoders can reject malformed images or unsupported encodings.
	}
	return fail('INVALID_PICTURE', UNSUPPORTED);
}

/** Replacing a media part affects every use, including a second shape with the same r:id. */
async function assertExclusive(
	pkg: VisioPackage,
	root: Element,
	id: string,
	media: string,
	check: () => void,
): Promise<void> {
	const shared = () => fail('SHARED_PICTURE', 'Compression requires a picture used only once.');
	let uses = 0;
	forEachDescendantNS(
		root,
		() => true,
		(node) => {
			check();
			for (const attr of ['id', 'embed', 'link'])
				if (relAttr(node, attr) === id && ++uses > 1) shared();
		},
	);
	let links = 0;
	for (const path of pkg.paths()) {
		const source = relationshipSource(path);
		if (source === undefined) continue;
		check();
		for (const rel of (await pkg.relationships(source)).values())
			if (rel.mode === 'Internal' && rel.target === media && ++links > 1) shared();
	}
	if (links !== 1 || uses !== 1) shared();
}

function imageFrame(shape: Element) {
	const local = cells(shape);
	const width = numeric(local.get('Width'));
	const height = numeric(local.get('Height'));
	const imageWidth = numeric(local.get('ImgWidth'), width);
	const imageHeight = numeric(local.get('ImgHeight'), height);
	if (Math.min(width, height, imageWidth, imageHeight) <= 0)
		fail('INVALID_PICTURE', 'The picture needs a positive size.');
	return {
		width,
		height,
		imageWidth,
		imageHeight,
		x: numeric(local.get('ImgOffsetX'), 0),
		y: numeric(local.get('ImgOffsetY'), 0),
	};
}

/** Fit the visible luminance range to the linear transfer used by Visio's two adjustment cells.
 * The outer 1% at each end is ignored so a few outliers don't dominate the result.
 */
function balance(raster: DecodedRaster, frame: ReturnType<typeof imageFrame>, check: () => void) {
	const { width, height, rgb, alpha } = raster;
	const left = Math.max(0, Math.floor((-frame.x * width) / frame.imageWidth));
	const right = Math.min(width, Math.ceil(((frame.width - frame.x) * width) / frame.imageWidth));
	// Image scan lines start at the top. ShapeSheet offsets start at the bottom.
	const top = Math.max(0, Math.floor(height * (1 - (frame.height - frame.y) / frame.imageHeight)));
	const bottom = Math.min(height, Math.ceil(height * (1 + frame.y / frame.imageHeight)));
	const histogram = new Float64Array(256);
	let total = 0;
	for (let y = top; y < bottom; y++) {
		check();
		for (let x = left; x < right; x++) {
			const i = y * width + x;
			const weight = alpha?.[i] ?? 255;
			const value = Math.round(
				0.2126 * rgb[i * 3]! + 0.7152 * rgb[i * 3 + 1]! + 0.0722 * rgb[i * 3 + 2]!,
			);
			histogram[value] = histogram[value]! + weight;
			total += weight;
		}
	}
	const percentile = (fraction: number) => {
		let cumulative = 0;
		for (let i = 0; i < histogram.length; i++) {
			cumulative += histogram[i]!;
			if (cumulative >= fraction * total) return i;
		}
		return 255;
	};
	const low = percentile(0.01),
		high = percentile(0.99);
	if (low === high || (low === 0 && high === 255))
		fail('PICTURE_BALANCED', 'No automatic adjustment is needed for this picture.');
	// Output = 2 * contrast * (input - 0.5) + brightness. Keep both cells in [0, 1].
	const slope = Math.min(2, 255 / (high - low));
	const brightness = Math.max(0, Math.min(1, 0.5 + slope * (0.5 - (low + high) / 510)));
	return { brightness, contrast: slope / 2 };
}

/** Compression returns the changed media part. Auto Balance leaves the image intact and returns
 * an ordinary shape adjustment so both commands go through the normal transaction and undo path.
 */
export async function editPictureRaster(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	roots: ReadonlyMap<string, Element>,
	edit: VisioPictureBalanceEdit | VisioPictureCompressEdit,
	check: () => void,
): Promise<string | VisioPictureAdjustEdit> {
	const page = pages.get(edit.pageId);
	const root = roots.get(edit.pageId);
	if (!page || !root) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	const shape = pictureShape(root, edit.shapeId);
	const data = children(shape, 'ForeignData');
	const refs = children(data[0], 'Rel');
	const id = relAttr(refs[0], 'id');
	if (data.length !== 1 || refs.length !== 1 || !id) fail('INVALID_PICTURE', UNSUPPORTED);
	const link = (await pkg.relationships(page)).get(id);
	if (!link || link.mode !== 'Internal' || link.type !== RELATIONSHIP_TYPES.image)
		fail('INVALID_PICTURE', UNSUPPORTED);
	const bytes = parts.get(link.target);
	if (!bytes || bytes.length > RASTER_IMAGE_LIMITS.maxImageBytes)
		fail('INVALID_PICTURE', UNSUPPORTED);
	const frame = imageFrame(shape);
	if (edit.type === 'compress-picture') await assertExclusive(pkg, root, id, link.target, check);
	check();
	const { raster, jpeg } = await decode(bytes);
	check();
	if (edit.type === 'auto-balance-picture') {
		const local = cells(shape);
		editableCell(local.get('Brightness'));
		editableCell(local.get('Contrast'));
		return { ...edit, type: 'set-picture-adjust', ...balance(raster, frame, check) };
	}

	const sheet = visioRecalculationContext(roots)?.pageSheets.get(edit.pageId);
	const ratio = visioPageGeometryScale(readSheet(sheet).cells, () =>
		fail('INVALID_PICTURE', 'Page drawing ratio is unresolved.'),
	);
	// Use the uncropped extent so Reset Crop still has the full picture at the chosen resolution.
	const { width, height, rgb, alpha } = resampleRaster(
		raster,
		frame.imageWidth * ratio * edit.targetPpi,
		frame.imageHeight * ratio * edit.targetPpi,
	).raster;
	check();
	const replacement = jpeg
		? await encodeJpeg(width, height, rgb)
		: encodePng(width, height, rgb, alpha);
	check();
	if (replacement.byteLength >= bytes.byteLength)
		fail('PICTURE_NOT_SMALLER', 'The picture is already compressed at this resolution.');
	parts.set(link.target, replacement);
	return link.target;
}
