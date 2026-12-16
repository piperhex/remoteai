import { convertMetafilePicture, isMetafilePicture } from '../../drawingml/metafile-picture';
import { pdfRgbaPicture, type PdfFontFile, type PdfImageResource } from '../../pdf/write';
import type { Worksheet } from '../model';

/** The same logo can occur on hundreds of pages. Cache the replay per export,
 * since its pixels depend on this job's fonts. Never edit source package parts. */
export class WorksheetMetafiles {
	readonly #resources = new Map<Uint8Array, PdfImageResource | undefined>();
	readonly #fonts: Uint8Array[];
	#pixels = 24_000_000;

	constructor(fonts: readonly PdfFontFile[] = []) {
		this.#fonts = fonts.map(({ data }) => data);
	}

	get(bytes: Uint8Array) {
		return this.#resources.get(bytes);
	}

	async prepare(bytes: Uint8Array, width: number, height: number) {
		if (this.#resources.has(bytes)) return this.get(bytes);
		if (
			!isMetafilePicture(bytes) ||
			!Number.isFinite(width + height) ||
			width <= 0 ||
			height <= 0 ||
			this.#resources.size >= 128 ||
			this.#pixels <= 0
		)
			return;
		this.#resources.set(bytes, undefined);
		const replay = await convertMetafilePicture(bytes, {
			width: width * 2,
			height: height * 2,
			fonts: this.#fonts,
			idPrefix: `sheet-mf-${this.#resources.size}`,
		});
		if (!replay || !('raster' in replay)) return;
		const { raster } = replay;
		if (raster.width * raster.height > this.#pixels) return;
		const resource = pdfRgbaPicture(raster);
		if (resource) {
			this.#pixels -= resource.width * resource.height;
			this.#resources.set(bytes, resource);
		}
		return resource;
	}

	async prepareHeaders(sheet: Worksheet, parts: ReadonlyMap<string, Uint8Array> | undefined) {
		if (!parts || !sheet.headerFooterImages) return;
		for (const image of Object.values(sheet.headerFooterImages)) {
			const bytes = parts.get(image.partName);
			if (bytes) await this.prepare(bytes, image.widthPt / 0.75, image.heightPt / 0.75);
		}
	}
}
