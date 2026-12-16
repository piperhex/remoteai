import type JSZip from 'jszip';
import { chartPointBudget } from '../../chart/point-limit';
import { decodeXmlBytes } from '../../xml/index';
import { decodeBase64 } from '../../digest/base64';
import { RASTER_IMAGE_LIMITS } from '../../drawingml/raster-image';
import { declaredEntrySize } from '../../opc/zip-limits';
import { EMU_PER_PIXEL, EMU_PER_POINT } from '../../units/constants';
import type { CellAddress } from '../address';
import { IMAGE_EXTENSIONS } from '../edit/images';
import { pixelBoxToAnchor } from '../layout/anchors';
import { createGridMetrics, type GridMetrics } from '../layout/metrics';
import type { ChartObject, DrawingAnchor, ImageObject, Workbook, Worksheet } from '../model';
import { isWorkbookTooLargeError, parseReadOnlyDataXml } from '../read/limits';
import { readChart } from './read-chart';
import { cellPictureInfo } from '../rich-values';
import { NS, attr, child, is, kids, lengthToPoints } from './odf';
import { readTableRange } from './ranges';

const maxBytes = RASTER_IMAGE_LIMITS.maxImageBytes;
const missing = 'Some drawings, charts or pictures could not be imported.';
interface Frame {
	sheet: Worksheet;
	frame: Element;
	image?: Element;
	object?: Element;
	at?: CellAddress;
	path?: string;
}

/** Collect references without expanding repeated rows or following links outside the package. */
export class PictureReader {
	private readonly points = chartPointBudget();
	readonly charts = new Set<string>();
	private readonly frames: Frame[] = [];
	private readonly media = new Map<Uint8Array, string>();
	private readonly metrics = new Map<Worksheet, GridMetrics>();
	constructor(private readonly warn: (message: string) => void) {}

	collect(parent: Element, sheet: Worksheet, at?: CellAddress, repeated = false) {
		for (const frame of kids(parent)) {
			if (frame.namespaceURI !== NS.draw) continue;
			const image = child(frame, NS.draw, 'image');
			const object = child(frame, NS.draw, 'object');
			if (!is(frame, NS.draw, 'frame') || (!image && !object)) {
				this.warn(missing);
				continue;
			}
			if (repeated) this.warn('Only the first drawing in a repeated cell was imported.');
			const item: Frame = { sheet, frame };
			if (image) item.image = image;
			if (object) item.object = object;
			if (at) item.at = at;
			const path = attr(image, NS.xlink, 'href')?.replace(/^\.\//, '');
			// Desktop Excel stores its embedded ODS images under media/.
			if (path && /^(?:Pictures|ObjectReplacements|media)\/[^/\\?#]+$/.test(path)) item.path = path;
			this.frames.push(item);
		}
	}

	async fromZip(workbook: Workbook, zip: JSZip, maxNodes: number) {
		const loaded = new Map<string, Uint8Array>();
		const visited = new Set<string>();
		for (const item of this.frames) {
			const folder = attr(item.object, NS.xlink, 'href')
				?.replace(/^\.\//, '')
				.replace(/\/$/, '')
				.replace(/%20/gi, ' ');
			if (folder && /^[^./\\:?#][^/\\:?#]*$/.test(folder) && !visited.has(folder)) {
				visited.add(folder);
				const entry = zip.file(`${folder}/content.xml`);
				if (entry) {
					try {
						const xml = decodeXmlBytes(await entry.async('uint8array'));
						const root = parseReadOnlyDataXml(xml, 'OpenDocument chart', maxNodes).documentElement;
						if (is(root, NS.office, 'document-content') && this.chart(workbook, item, root)) {
							this.charts.add(folder);
							continue;
						}
					} catch (error) {
						if (isWorkbookTooLargeError(error)) throw error;
						this.warn(missing);
					}
				}
			}
			const path = item.path;
			if (path && !loaded.has(path)) {
				const entry = zip.file(path);
				if (entry && declaredEntrySize(entry) <= maxBytes)
					loaded.set(path, await entry.async('uint8array'));
			}
			this.place(workbook, item, path ? loaded.get(path) : undefined);
		}
	}

	fromFlat(workbook: Workbook) {
		for (const item of this.frames) this.place(workbook, item);
	}

	private chart(workbook: Workbook, item: Frame, root: Element): boolean {
		const chart = readChart(root, workbook, this.points, this.warn);
		if (!chart) return false;
		this.anchor(item, chart, 480, 288);
		return true;
	}

	private place(workbook: Workbook, item: Frame, bytes?: Uint8Array) {
		const { image, object } = item;
		if (object) {
			const inline = child(object, NS.office, 'document');
			if (inline && this.chart(workbook, item, inline)) return;
			this.warn('An embedded object could not be converted. Only its available preview is shown.');
		}
		if (!image) return;
		if (!bytes) {
			const data = child(image, NS.office, 'binary-data')?.textContent;
			if (data && data.length <= maxBytes * 2) bytes = decodeBase64(data);
		}
		const info = bytes && cellPictureInfo(bytes);
		if (!info || !bytes) return this.warn(missing);
		let partName = this.media.get(bytes);
		if (!partName) {
			partName = `xl/media/image${this.media.size + 1}.${IMAGE_EXTENSIONS[info.mimeType]}`;
			this.media.set(bytes, partName);
			workbook.source ??= { parts: new Map() };
			workbook.source.parts.set(partName, bytes);
		}
		this.anchor(
			item,
			{ kind: 'image', contentType: info.mimeType, partName },
			info.pixelWidth,
			info.pixelHeight,
		);
	}

	private anchor(
		{ frame, at, sheet }: Frame,
		content: Omit<ChartObject, 'anchor'> | Omit<ImageObject, 'anchor'>,
		width: number,
		height: number,
	) {
		const length = (ns: string, key: string, fallback = 0) => {
			const pt = lengthToPoints(attr(frame, ns, key));
			return pt !== undefined && Math.abs(pt) < 1e7
				? (pt * EMU_PER_POINT) / EMU_PER_PIXEL
				: fallback;
		};
		const x = length(NS.svg, 'x');
		const y = length(NS.svg, 'y');
		const w = Math.max(1, length(NS.svg, 'width', width));
		const h = Math.max(1, length(NS.svg, 'height', height));
		let anchor: DrawingAnchor;
		if (at) {
			const from = {
				...at,
				colOffset: Math.round(x * EMU_PER_PIXEL),
				rowOffset: Math.round(y * EMU_PER_PIXEL),
			};
			const end = readTableRange(attr(frame, NS.table, 'end-cell-address') ?? '');
			anchor =
				end?.sheet === sheet.name
					? {
							from,
							to: {
								...end.range.end,
								colOffset: Math.round(length(NS.table, 'end-x') * EMU_PER_PIXEL),
								rowOffset: Math.round(length(NS.table, 'end-y') * EMU_PER_PIXEL),
							},
						}
					: { from, ext: { cx: Math.round(w * EMU_PER_PIXEL), cy: Math.round(h * EMU_PER_PIXEL) } };
		} else {
			let grid = this.metrics.get(sheet);
			if (!grid) this.metrics.set(sheet, (grid = createGridMetrics(sheet, { zoom: 100 })));
			anchor = pixelBoxToAnchor(sheet, { x, y, w, h }, grid);
		}
		const drawing = { ...content, anchor };
		const name = attr(frame, NS.draw, 'name');
		const description = child(frame, NS.svg, 'desc')?.textContent;
		if (name) drawing.name = name;
		if (description) drawing.description = description;
		if (attr(frame, NS.draw, 'transform') || attr(frame, NS.draw, 'style-name'))
			this.warn('Some drawing effects or transforms may differ.');
		sheet.drawings.push(drawing);
	}
}
