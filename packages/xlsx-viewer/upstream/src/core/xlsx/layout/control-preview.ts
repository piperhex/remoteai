// An ActiveX control is drawn from the picture Excel saved for it (usually an EMF), the way Excel
// shows a control that is not running. Metafiles are replayed to pixels through the shared,
// lazily loaded metafile converter; other pictures are used as they are.
import { encodeBase64 } from '../../digest/base64';
import { imageContentType } from '../../drawingml/image-content-type';
import { METAFILE_PICTURE_OPTIONS, isMetafilePicture } from '../../drawingml/metafile-picture';
import type { FormControlObject } from '../model';
import { escapeSvg } from './svg-escape';

/** The preview picture as a `data:` URL at about `width` by `height` pixels, if it can be read. */
export async function controlPreviewDataUrl(
	partName: string,
	bytes: Uint8Array,
	width: number,
	height: number,
): Promise<string | undefined> {
	if (!isMetafilePicture(bytes)) {
		const type = imageContentType(partName);
		return type.startsWith('image/') && bytes.length
			? `data:${type};base64,${encodeBase64(bytes)}`
			: undefined;
	}
	try {
		// Loaded on first use (most workbooks have no ActiveX control); it writes the PNG itself.
		const { convertMetafileToDataUrl } = await import('emf-converter');
		const url = await convertMetafileToDataUrl(bytes, {
			...METAFILE_PICTURE_OPTIONS,
			maxWidth: Math.min(METAFILE_PICTURE_OPTIONS.maxWidth, Math.max(1, Math.ceil(width))),
			maxHeight: Math.min(METAFILE_PICTURE_OPTIONS.maxHeight, Math.max(1, Math.ceil(height))),
		});
		return url ?? undefined;
	} catch {
		// Invalid, unsupported or over-budget input: the control is then drawn without it.
		return undefined;
	}
}

function side(value: number): string {
	const n = Number(value);
	return String(Number.isFinite(n) && n > 0 ? n : 1);
}

/** SVG that draws a control's preview over its `w` by `h` box; every value is escaped. */
export function controlPreviewSvg(
	control: FormControlObject,
	href: string,
	w: number,
	h: number,
): string {
	const name: unknown = control.name;
	const url: unknown = href;
	const label = escapeSvg(typeof name === 'string' ? name : 'ActiveX control');
	const link = escapeSvg(typeof url === 'string' ? url : '');
	const width = escapeSvg(side(w));
	const height = escapeSvg(side(h));
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}"><image href="${link}" width="${width}" height="${height}" preserveAspectRatio="none"/></svg>`;
}
