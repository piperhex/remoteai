// Header and footer pictures (`&G`) in Excel's PDF export. The picture of a section comes from
// the sheet's `legacyDrawingHF` VML (`LH`, `CF`, `RHFIRST`...). Sizes and offsets were measured
// from PDFs Excel exports (`__fixtures__/generate-excel-rich-print.ps1`) on its 600 dpi device:
// a picture authored at w x h points prints 40/39 w wide and 41/39 h high, in whole device
// units (72 x 36 pt prints as 73.8 x 37.8 pt, 45 x 22.5 pt as 46.2 x 23.64 pt). A picture alone
// in its section sits on the header margin (or ends on the footer margin); next to text, its
// bottom drops below the text baseline by about 0.17 of the text size.
import { pdfPictureResource, type PdfImageResource, type PdfVectorPage } from '../../pdf/write';
import { headerFooterImageKey, type HeaderFooterSection } from '../layout/header-footer';
import type { HeaderFooterImage, PageSetup } from '../model';

const DEVICE_POINT = 72 / 600;
const WIDTH_RATIO = 40 / 39;
const HEIGHT_RATIO = 41 / 39;
/** Drop of a picture's bottom below the baseline of the text it shares a line with, in ems. */
export const HEADER_PICTURE_DROP = 0.17;

const resources = new WeakMap<Uint8Array, PdfImageResource | null>();

export interface HeaderPicture {
	resource: PdfImageResource;
	/** Printed size in pixels at the header scale. */
	width: number;
	height: number;
}

/** Which header and footer set a page prints: the same choice as `pageHeaderFooter`. */
export function headerFooterVariant(
	setup: PageSetup,
	physicalPage: number,
	pageNumber: number,
): 'default' | 'first' | 'even' {
	if (physicalPage === 1 && setup.differentFirst) return 'first';
	if (pageNumber % 2 === 0 && setup.differentOddEven) return 'even';
	return 'default';
}

function printedPixels(points: number, ratio: number, scale: number): number {
	const device = Math.round((points * ratio) / DEVICE_POINT);
	return ((device * DEVICE_POINT * 96) / 72) * scale;
}

/** The picture a header or footer section prints, or undefined when it cannot be drawn. */
export function headerPicture(
	images: Readonly<Record<string, HeaderFooterImage>> | undefined,
	parts: ReadonlyMap<string, Uint8Array> | undefined,
	kind: 'header' | 'footer',
	section: HeaderFooterSection,
	variant: 'default' | 'first' | 'even',
	scale: number,
	metafiles?: import('./metafile-pictures').WorksheetMetafiles,
): HeaderPicture | undefined {
	const image = images?.[headerFooterImageKey(kind, section, variant)];
	const bytes = image && parts?.get(image.partName);
	if (!image || !bytes || !(image.widthPt > 0) || !(image.heightPt > 0)) return undefined;
	let resource = resources.get(bytes);
	if (resource === undefined) {
		resource = pdfPictureResource(bytes) ?? null;
		resources.set(bytes, resource);
	}
	resource ??= metafiles?.get(bytes);
	if (!resource) return undefined;
	return {
		resource,
		width: printedPixels(image.widthPt, WIDTH_RATIO, scale),
		height: printedPixels(image.heightPt, HEIGHT_RATIO, scale),
	};
}

export function paintHeaderPicture(
	page: PdfVectorPage,
	{ resource, width, height }: HeaderPicture,
	x: number,
	y: number,
): void {
	page.save();
	page.concat([width, 0, 0, -height, x, y + height]);
	page.drawImage(resource);
	page.restore();
}
