import { MAX_SHARED_CELL_PICTURE_BYTES, cellPictureInfo } from './rich-values';

/**
 * Whether a shared workbook can carry a picture to collaborators: a PNG, JPEG or GIF the raster
 * check accepts, of the type it claims, at most `MAX_SHARED_CELL_PICTURE_BYTES`. Any other picture
 * stays on the device that inserted it. The collaboration mapping and the editor's notice both use it.
 */
export function sharedPictureAccepted(bytes: Uint8Array, contentType: string): boolean {
	return (
		bytes.length <= MAX_SHARED_CELL_PICTURE_BYTES &&
		cellPictureInfo(bytes)?.mimeType === contentType
	);
}
