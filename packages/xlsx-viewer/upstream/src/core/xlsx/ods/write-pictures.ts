import type JSZip from 'jszip';
import { encodeBase64 } from '../../digest/base64';
import { EMU_PER_PIXEL, EMU_PER_POINT } from '../../units/constants';
import { cellKey, formatAddress } from '../address';
import { IMAGE_EXTENSIONS } from '../edit/images';
import { anchorToPixelBox } from '../layout/anchors';
import { createGridMetrics, type GridMetrics } from '../layout/metrics';
import type { ImageObject, Workbook, Worksheet } from '../model';
import { cellPictureInfo } from '../rich-values';
import { sheetRef } from './formula-write';
import { esc } from './odf';
import { ChartWriter } from './write-chart';

const points = (emu: number) => `${Number((emu / EMU_PER_POINT).toFixed(6))}pt`;

/** Collect each picture once, even when several sheets reference the same media part. */
export class PictureWriter {
	private readonly charts: ChartWriter;
	private embeddedBytes = 0;
	private readonly images = new Map<string, { path: string; mime: string; bytes: Uint8Array }>();

	constructor(private readonly flatLimit?: number) {
		this.charts = new ChartWriter(flatLimit !== undefined);
	}

	private image(book: Workbook, image: ImageObject, loss: Set<string>): string | undefined {
		let item = this.images.get(image.partName);
		if (!item) {
			const bytes = book.source?.parts.get(image.partName);
			const info = bytes && cellPictureInfo(bytes);
			const extension = info && IMAGE_EXTENSIONS[info.mimeType];
			if (!bytes || !info || !extension) {
				loss.add('Some pictures are missing or in a format that cannot be saved in .ods.');
				return undefined;
			}
			const path = `Pictures/image${this.images.size + 1}.${extension}`;
			item = { path, mime: info.mimeType, bytes };
			this.images.set(image.partName, item);
		}
		if (
			image.svgPartName ||
			image.crop ||
			image.flipH ||
			image.flipV ||
			image.rotation ||
			image.effects?.length ||
			image.shadow ||
			image.line ||
			image.frameFormat ||
			image.layout ||
			image.scene3d ||
			image.shape3d ||
			image.style ||
			(image.geometry && image.geometry !== 'rect')
		)
			loss.add(
				'Some pictures are saved in .ods as their original raster images without formatting.',
			);
		if (this.flatLimit !== undefined) {
			// Flat XML repeats every reference, even when the package shares one image.
			this.embeddedBytes += 4 * Math.ceil(item.bytes.length / 3);
			if (this.embeddedBytes > this.flatLimit)
				throw new Error('The inline pictures exceed the flat spreadsheet size limit.');
			return `<draw:image><office:binary-data>${encodeBase64(item.bytes)}</office:binary-data></draw:image>`;
		}
		return `<draw:image xlink:href="${item.path}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
	}

	forSheet(book: Workbook, sheet: Worksheet, loss: Set<string>): Map<number, string> {
		const frames = new Map<number, string>();
		let metrics: GridMetrics | undefined;
		for (const drawing of sheet.drawings) {
			if (drawing.kind !== 'image' && drawing.kind !== 'chart') continue;
			const { from, to } = drawing.anchor;
			metrics ??= createGridMetrics(sheet, { zoom: 100 });
			const box = anchorToPixelBox(sheet, drawing.anchor, metrics);
			const fixed = drawing.kind === 'image' && (drawing.resized ?? drawing.fixedExtent);
			const width = points(fixed ? fixed.cx : Math.max(1, box.w) * EMU_PER_PIXEL);
			const height = points(fixed ? fixed.cy : Math.max(1, box.h) * EMU_PER_PIXEL);
			const body =
				drawing.kind === 'image'
					? this.image(book, drawing, loss)
					: this.charts.object(book, sheet, drawing, width, height, loss);
			if (!body) continue;
			const name = drawing.name ? ` draw:name="${esc(drawing.name)}"` : '';
			const desc = drawing.description ? `<svg:desc>${esc(drawing.description)}</svg:desc>` : '';
			const end =
				to && !fixed
					? ` table:end-cell-address="${esc(sheetRef(sheet.name) + formatAddress(to))}" table:end-x="${points(to.colOffset)}" table:end-y="${points(to.rowOffset)}"`
					: '';
			if (drawing.hidden) loss.add('Hidden pictures and charts may become visible in .ods.');
			const frame = `<draw:frame${name}${end} svg:x="${points(from.colOffset)}" svg:y="${points(from.rowOffset)}" svg:width="${width}" svg:height="${height}">${body}${desc}</draw:frame>`;
			const key = cellKey(from.row, from.col);
			frames.set(key, (frames.get(key) ?? '') + frame);
		}
		return frames;
	}

	write(zip: JSZip, date: Date): string {
		let entries = this.charts.write(zip, date);
		for (const { path, mime, bytes } of this.images.values()) {
			zip.file(path, bytes, { date, createFolders: false });
			entries += `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${esc(mime)}"/>`;
		}
		return entries;
	}
}
