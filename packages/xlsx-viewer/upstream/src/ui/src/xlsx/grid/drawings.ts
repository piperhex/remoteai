import { needsPicturePixels } from '../../picture-pixels';
import { parseSvgPreview } from '../../ribbon/safe-svg';
import { drawingHidden } from 'ooxml-core/xlsx/ui';
import { selectedDrawings, selectDrawing } from '../drawing-selection';
import { imageContentType, inspectRasterImage } from 'ooxml-core/drawingml';
import { pictureUrl } from 'ooxml-core/opc';
import { pictureEffectFilter } from '../../picture-effects';
import { imageRectFromCrop } from 'ooxml-core/geometry';
// Pictures, charts and SmartArt over the grid, positioned from their anchors in the quadrant of their
// top-left cell. Pictures come from the package parts as object URLs; charts are drawn by the core
// (`chartView` + `renderChartSvg`) from live cell values. When editing, objects can be selected,
// moved and resized (the anchor change is one undoable edit). The selected object lives in the
// shared selection model (`selection.drawing`), so the Chart Design tab and Delete follow it.
import {
	anchorToPixelBox,
	createRefEvaluator,
	currentXlsxGeometryKit,
	drawingMacro,
	drawingNeedsGeometry,
	loadXlsxGeometryEngine,
	loadXlsxShapePaintEngine,
	currentXlsxShapePaintKit,
	pixelBoxToAnchor,
	CHART_FILL_PARTS,
	controlPreviewDataUrl,
	withChartUserShapes,
	type ChartFillPart,
	type ChartObject,
	type DrawingObject,
	type ImageObject,
	type ShapeNode,
	type SmartArtObject,
} from 'ooxml-core/xlsx';
import { h, place, viewOf } from './dom';
import { QUADRANTS, type Box } from 'ooxml-core/xlsx/ui';
import type { GridView } from './grid-view';
import { paintTimeline, periodAt, timelineOf } from './timeline';
import { paintSlicer, slicerClickResult, slicerOf, type SlicerUiState } from './slicer';
import { loadSmartArtKit, loadedSmartArtKit } from '../smartart-loader';
import { paintFormControl, paintShape, pressFormControl } from './shapes';
import { paintDrawingMacro } from './macro-button';
import { loadChartPainter, loadedChartPainter, type ChartPainter } from './chart-painter';
import { selectionOfPeriods } from 'ooxml-core/xlsx';
import { applyDragDelta, applyResize, type ResizeHandleId } from 'ooxml-core/geometry';
import { trackPointerGesture } from '../../pointer-gesture';
import {
	paintPictureFrame,
	pictureArt,
	pictureNeedsStyleSvg,
	pictureStyleMarkup,
} from './picture-frame';
import { paintInk } from './ink';
import { paintPivotChartButtons } from './pivot-chart-buttons';

type Picture3d = typeof import('./picture-3d');
let picture3d: Picture3d | undefined;
let picture3dLoad: Promise<Picture3d> | undefined;

const bevelled = (type: string | undefined) => type !== undefined && type !== 'none';
/** Whether a picture carries Picture Style 3-D (a camera or a bevel) the grid draws. */
export const pictureHas3d = (picture: ImageObject): boolean =>
	!!picture.scene3d ||
	bevelled(picture.shape3d?.bevelTopType) ||
	bevelled(picture.shape3d?.bevelBottomType);

interface ObjectNode extends HTMLDivElement {
	xgSig?: string | undefined;
	xgActions?: NodeListOf<HTMLButtonElement> | undefined;
	xgSeriesHit?: number | undefined;
	xgChartPart?: ChartFillPart | undefined;
}

export class DrawingLayer {
	#view: GridView;
	#nodes = new Map<string, ObjectNode>();
	#urls = new Map<string, string>();
	/** ActiveX preview pictures by part: a data URL, or empty while it is replayed or unreadable. */
	#previews = new Map<string, string>();
	#generation = 0;
	#cancelDrag: (() => void) | undefined;
	#slicerStates = new Map<string, SlicerUiState>();
	/** Index of the form control drop-down whose list is open. */
	#openDrop: number | undefined;
	#closeDrop: (() => void) | undefined;
	/** The chart engine's load, while a chart waits for it. */
	#chartWait: Promise<void> | undefined;
	/** The shape geometry's load, while a shape waits for it. */
	#geometryWait: Promise<void> | undefined;

	constructor(view: GridView) {
		this.#view = view;
		view.hooks.add(() => this.render());
	}

	/** The selected drawing of the shown sheet, from the selection model. */
	get #selected(): number | undefined {
		const selection = this.#view.ctx.selection.get();
		return selection.sheet === this.#view.sheetIndex() ? selection.drawing : undefined;
	}

	/** Charts depend on cell values: bump after model changes so they redraw. */
	invalidate(): void {
		this.#cancelDrag?.();
		this.#generation++;
	}

	/** Redraws every drawing on the next paint (text measured again) without ending a drag. */
	redraw(): void {
		this.#generation++;
	}

	#url(partName: string, contentType: string): string | undefined {
		const cached = this.#urls.get(partName);
		if (cached) return cached;
		const bytes = this.#view.workbook()?.source?.parts.get(partName);
		const win = viewOf(this.#view.root);
		if (!bytes || !win?.URL?.createObjectURL) return undefined;
		// An SVG picture gets an opaque-origin data: URL, so opening it in a tab runs nothing here.
		const url = pictureUrl(bytes, contentType, (blob) => win.URL.createObjectURL(blob));
		this.#urls.set(partName, url);
		return url;
	}

	/**
	 * An ActiveX control's preview picture as a URL once it is ready; the first request replays
	 * the picture (a metafile loads its converter) and draws the sheet again when it is done.
	 */
	#controlPreview(partName: string, box: { w: number; h: number }): string | undefined {
		const cached = this.#previews.get(partName);
		if (cached !== undefined) return cached || undefined;
		const bytes = this.#view.workbook()?.source?.parts.get(partName);
		if (!bytes) return undefined;
		this.#previews.set(partName, '');
		const scale = (viewOf(this.#view.root)?.devicePixelRatio ?? 1) * 2;
		void controlPreviewDataUrl(partName, bytes, box.w * scale, box.h * scale)
			.catch(() => undefined)
			.then((url) => {
				if (!url) return;
				this.#previews.set(partName, url);
				this.redraw();
				this.render();
			});
		return undefined;
	}

	/** A shape's picture fill: its URL and, for tiling, its pixel size. */
	#fillPicture(
		partName: string,
		contentType: string,
	): { href: string; width?: number; height?: number } | undefined {
		const href = this.#url(partName, contentType);
		if (!href) return undefined;
		const bytes = this.#view.workbook()?.source?.parts.get(partName);
		try {
			const info = bytes && inspectRasterImage(bytes);
			return info ? { href, width: info.pixelWidth, height: info.pixelHeight } : { href };
		} catch {
			return { href };
		}
	}

	render(): void {
		const view = this.#view;
		const sheet = view.sheet();
		const keep = new Set<string>();
		const g = view.geometry;
		const actions =
			view.ctx.runAssignedMacro &&
			!view.ctx.readOnly() &&
			!view.ctx.collaborationActive?.() &&
			!view.ctx.host.hasAttribute('disable-macros') &&
			(view.workbook()?.vba?.trusted || view.ctx.hasVbaEdits?.());
		sheet?.drawings.forEach((drawing, index) => {
			if (drawingHidden(drawing)) return;
			const macro =
				drawing.kind === 'formControl'
					? drawing.assignedMacro
					: actions
						? drawingMacro(drawing)
						: undefined;
			const box = anchorToPixelBox(sheet, drawing.anchor, view.metrics);
			// An object may cross the frozen-pane split: paint it in every pane (each clips its part).
			for (const quadrant of QUADRANTS) {
				const pane = g.box(quadrant);
				if (pane.w <= 0 || pane.h <= 0) continue;
				const key = `${view.sheetIndex()}:${index}:${quadrant}`;
				keep.add(key);
				const parent = view.quads[quadrant].drawings;
				let node = this.#nodes.get(key);
				if (!node) {
					node = h(view.doc, 'div', 'xg-obj') as ObjectNode;
					node.dataset.index = String(index);
					node.addEventListener('pointerdown', (event) => this.#press(event, index));
					node.addEventListener('change', (event) => {
						const frame = view.sheet()?.drawings[index];
						const list = (event.target as Element).closest<HTMLSelectElement>(
							'[data-timeline-action=level]',
						);
						const session = view.ctx.session();
						if (list && frame?.kind === 'timeline' && session && !view.ctx.readOnly())
							this.#guard(() => session.updateTimeline(frame.name, { level: Number(list.value) }));
					});
					// Enter or Space on a focused slicer button arrives as a click without a pointer.
					node.addEventListener('click', (event) => {
						const frame = view.sheet()?.drawings[index];
						if (event.detail === 0 && frame?.kind === 'slicer')
							this.#pressSlicer(event, index, frame, false);
					});
					node.addEventListener('dblclick', (event) => {
						// Pointer capture retargets dblclick to the drawing container. Keep the
						// actual hit from pointerdown so a background click stays distinct.
						const frame = view.sheet()?.drawings[index];
						if (
							frame?.kind === 'unsupported' &&
							frame.shape?.kind === 'group' &&
							view.ctx.selection.get().drawing === index &&
							view.ctx.selection.get().groupChild?.length &&
							view.ctx.commands.isEnabled('drawing.edit-equation')
						) {
							event.stopPropagation();
							void view.ctx.commands.run('drawing.edit-equation');
							return;
						}
						if (frame?.kind === 'unsupported' && frame.shape?.wordArt) {
							event.stopPropagation();
							view.ctx.selection.set({ drawing: index });
							void view.ctx.commands.run('drawing.edit-word-art');
							return;
						}
						if (frame?.kind === 'unsupported' && frame.shape?.textBox && !frame.shape.wordArt) {
							event.stopPropagation();
							view.ctx.selection.set({ drawing: index });
							void view.ctx.commands.run(
								frame.shape.equationParagraphs ? 'drawing.edit-equation' : 'drawing.edit-text-box',
							);
							return;
						}
						if (frame?.kind === 'unsupported' && frame.chartExSpace) {
							event.stopPropagation();
							view.ctx.selection.set({ drawing: index });
							void view.ctx.commands.run('chart.format-area');
							return;
						}
						if (frame?.kind === 'smartArt') {
							// Excel opens the text pane on a double-click into a SmartArt graphic.
							event.stopPropagation();
							view.ctx.selection.set({ drawing: index });
							const textPane = view.ctx.commands.get('smartart.textPane');
							if (textPane && !textPane.checked?.(view.ctx))
								void view.ctx.commands.run('smartart.textPane');
							return;
						}
						const series = (event.currentTarget as ObjectNode).xgSeriesHit;
						const part = (event.currentTarget as ObjectNode).xgChartPart;
						if (series === undefined && part === undefined) return;
						event.stopPropagation();
						view.ctx.selection.set({ drawing: index });
						if (series !== undefined) void view.ctx.commands.run('chart.format-series', series);
						else void view.ctx.commands.run('chart.format-area', part);
					});
					this.#nodes.set(key, node);
				}
				if (node.parentNode !== parent) parent.append(node);
				place(node, box.x, box.y, box.w, box.h);
				const open = drawing.kind === 'formControl' && this.#openDrop === index;
				// The popup is inside its drawing's stacking context. Raise it while open.
				node.style.zIndex = String(open ? sheet.drawings.length : index);
				node.style.transform =
					drawing.kind === 'image' && (drawing.rotation || drawing.flipH || drawing.flipV)
						? `rotate(${drawing.rotation ?? 0}deg) scale(${drawing.flipH ? -1 : 1}, ${drawing.flipV ? -1 : 1})`
						: '';
				const multi = drawing.kind === 'slicer' && this.#slicerState(drawing.name).multi;
				const groupActions =
					!!actions && drawing.kind === 'unsupported' && drawing.shape?.kind === 'group';
				const sig = `${drawing.kind}:${Math.round(box.w)}x${Math.round(box.h)}:${this.#generation}:${multi}:${open}:${macro ?? ''}:${groupActions}`;
				if (node.xgSig !== sig) {
					node.xgSig = sig;
					this.#paint(node, drawing, box, groupActions);
					if (macro && drawing.kind !== 'formControl')
						paintDrawingMacro(view, node, drawing, macro);
					node.xgActions =
						groupActions || macro
							? node.querySelectorAll<HTMLButtonElement>('.xg-drawing-action')
							: undefined;
				}
				this.#selection(node, index);
			}
		});
		for (const [key, node] of this.#nodes)
			if (!keep.has(key)) {
				node.remove();
				this.#nodes.delete(key);
			}
	}

	#paint(node: HTMLElement, drawing: DrawingObject, box: Box, groupActions: boolean): void {
		if (
			drawingNeedsGeometry(drawing) ||
			(drawing.kind === 'image' && pictureNeedsStyleSvg(drawing))
		)
			this.#awaitGeometry();
		const view = this.#view;
		const doc = view.doc;
		node.replaceChildren();
		node.className = 'xg-obj';
		delete node.dataset.ink;
		node.style.boxShadow = '';
		node.style.filter = '';
		node.style.overflow = '';
		// Its description target went with the children; a kind that has none must not keep it.
		node.removeAttribute('aria-describedby');
		node.removeAttribute('role');
		node.removeAttribute('aria-label');
		// A picture is one image, named by its alt text, else its name.
		const alt =
			(drawing.kind === 'image' && (drawing.description || drawing.name)) || view.ctx.t('Picture');
		const surface =
			drawing.kind === 'image'
				? paintPictureFrame(node, drawing, box, view.zoom() / 100, view.workbook()?.theme)
				: node;
		if (
			drawing.kind === 'image' &&
			(surface.hasAttribute('data-picture-art') ||
				needsPicturePixels(drawing.effects ?? []) ||
				drawing.layout?.tile ||
				Object.values(drawing.layout?.fillRect ?? {}).some((value) => value !== 0))
		) {
			const url =
				(drawing.svgPartName && this.#url(drawing.svgPartName, 'image/svg+xml')) ||
				this.#url(drawing.partName, drawing.contentType);
			if (url) surface.append(pictureArt(doc, drawing, url, box));
			node.setAttribute('role', 'img');
			node.setAttribute('aria-label', alt);
		} else if (drawing.kind === 'image') {
			const img = h(doc, 'img', '', {
				alt,
				draggable: 'false',
			});
			const url = this.#url(drawing.partName, drawing.contentType);
			if (url) img.src = url;
			const rect = imageRectFromCrop(
				{ x: 0, y: 0, width: box.w, height: box.h },
				{ cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, ...drawing.crop },
			);
			Object.assign(img.style, {
				position: 'absolute',
				left: `${rect.x}px`,
				top: `${rect.y}px`,
				width: `${rect.width}px`,
				height: `${rect.height}px`,
				maxWidth: 'none',
			});
			if (drawing.effects?.length) {
				const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
				svg.setAttribute('width', '0');
				svg.setAttribute('height', '0');
				svg.setAttribute('aria-hidden', 'true');
				const defs = doc.createElementNS(svg.namespaceURI, 'defs') as SVGDefsElement;
				svg.append(defs);
				const effects = pictureEffectFilter(doc, defs, drawing.effects);
				if (effects.filter) img.style.filter = effects.filter;
				node.dataset.unappliedPictureEffects = effects.unapplied.join(', ');
				surface.append(svg);
			}
			surface.append(img);
		} else if (drawing.kind === 'model3d' || drawing.kind === 'embeddedObject') {
			const img = h(doc, 'img', '', {
				alt:
					drawing.name || view.ctx.t(drawing.kind === 'model3d' ? '3D Models' : 'Embedded Object'),
				draggable: 'false',
			});
			const url = this.#url(drawing.previewPartName, drawing.previewContentType);
			if (url) img.src = url;
			img.style.objectFit = 'contain';
			node.append(img);
		} else if (drawing.kind === 'chart') {
			this.#paintChart(node, drawing, box);
		} else if (drawing.kind === 'slicer') {
			paintSlicer(node, drawing, box.w, box.h, {
				ctx: view.ctx,
				workbook: view.workbook(),
				state: this.#slicerState(drawing.name),
			});
		} else if (drawing.kind === 'timeline') {
			paintTimeline(node, drawing, box.w, box.h, view.ctx, view.workbook());
		} else if (drawing.kind === 'smartArt') {
			this.#paintSmartArt(node, drawing, box);
		} else if (drawing.kind === 'formControl') {
			paintFormControl(
				view,
				node,
				drawing,
				box,
				this.#openDrop === Number(node.dataset.index),
				(part) => this.#controlPreview(part, box),
			);
		} else if (drawing.kind === 'ink') {
			paintInk(view, node, drawing, box);
		} else if (drawing.kind === 'unsupported' && drawing.shape) {
			const pictures: SVGSVGElement[] = [];
			paintShape(
				view,
				node,
				drawing.shape,
				box,
				`xs${view.sheetIndex()}_${node.dataset.index}_`,
				(member, at) => this.#memberSvg(member, at, pictures),
				(partName, contentType) => this.#fillPicture(partName, contentType),
				groupActions ? drawing : undefined,
			);
			if (pictures.length)
				node.querySelectorAll('[data-picture-art]').forEach((slot, i) => {
					const picture = pictures[i];
					if (picture) slot.append(picture);
				});
		} else if (drawing.chartEx) {
			// An extended chart (waterfall, histogram) the core painter draws; the frame is read-only.
			this.#paintChart(node, drawing.chartEx, box);
		} else {
			node.classList.add('xg-obj-unsupported');
			node.textContent = view.ctx.t('{name} (not shown)', { name: drawing.description });
		}
		if (drawing.kind === 'image' && pictureHas3d(drawing)) this.#paint3d(node, drawing, box);
	}

	/**
	 * A workbook with a shape has loaded the shape geometry before it is shown, so this only waits
	 * for a shape that arrived another way (a collaborator's insert): it is drawn as its box until
	 * the geometry has loaded and the sheet repaints. The wait is a pending load, not a listener, so
	 * nothing global holds the layer once the load has settled.
	 */
	#awaitGeometry(): void {
		if ((currentXlsxGeometryKit() && currentXlsxShapePaintKit()) || this.#geometryWait) return;
		// Shape effects and gradient, pattern and picture fills load alongside the geometry.
		this.#geometryWait = Promise.all([loadXlsxGeometryEngine(), loadXlsxShapePaintEngine()]).then(
			() => {
				this.redraw();
				this.render();
			},
			() => (this.#geometryWait = undefined),
		);
	}

	/** SmartArt, from the SmartArt UI loaded the first time a sheet shows a diagram. */
	#paintSmartArt(node: HTMLElement, drawing: SmartArtObject, box: Box): void {
		const view = this.#view;
		const kit = loadedSmartArtKit();
		if (kit) {
			kit.paintSmartArt(view.ctx, node, drawing, view.workbook()?.theme, box, (part) =>
				this.#url(part, imageContentType(part)),
			);
			return;
		}
		node.classList.add('xg-smartart');
		node.setAttribute('role', 'img');
		node.setAttribute('aria-label', drawing.name || view.ctx.t('SmartArt graphic'));
		void loadSmartArtKit().then(
			() => {
				this.redraw();
				this.render();
			},
			() => undefined,
		);
	}

	/** Picture Style 3-D, from a module loaded the first time a sheet shows such a picture. */
	#paint3d(node: HTMLElement, picture: ImageObject, box: Box): void {
		if (picture3d) {
			picture3d.paintPicture3d(node, picture, box, this.#view.zoom() / 100);
			return;
		}
		picture3dLoad ??= import('./picture-3d');
		void picture3dLoad.then((module) => {
			picture3d = module;
			this.redraw();
			this.render();
		});
	}

	/** A picture or chart inside a group, drawn into the group's SVG at its box. */
	#memberSvg(
		node: ShapeNode,
		at: { x: number; y: number; w: number; h: number },
		pictures: SVGSVGElement[],
	): string | undefined {
		const member = node.member;
		const w = Math.max(1, at.w);
		const h = Math.max(1, at.h);
		if (member?.kind === 'image') {
			const url =
				(member.svgPartName && this.#url(member.svgPartName, 'image/svg+xml')) ||
				this.#url(member.partName, member.contentType);
			if (!url) return '';
			const style = pictureStyleMarkup(
				member,
				{ w, h },
				this.#view.zoom() / 100,
				this.#view.workbook()?.theme,
			);
			if (style) {
				pictures.push(pictureArt(this.#view.doc, member, url, { w, h }));
				return `<g transform="translate(${at.x} ${at.y})">${style}</g>`;
			}
			const rect = imageRectFromCrop(
				{ x: 0, y: 0, width: w, height: h },
				{ cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, ...member.crop },
			);
			const escaped = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
			return `<svg x="${at.x}" y="${at.y}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:hidden"><image href="${escaped}" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="none"/></svg>`;
		}
		const workbook = this.#view.workbook();
		if (member?.kind !== 'chart' || !workbook) return '';
		const kit = this.#chartKit();
		if (!kit) return '';
		const { chartView, renderChartSvg } = kit;
		try {
			const evaluate = createRefEvaluator(workbook, this.#view.ctx.session()?.calc, {
				sheet: this.#view.sheetIndex(),
			});
			const model = chartView(workbook, this.#view.sheetIndex(), member, evaluate);
			const view = this.#view;
			const markup = renderChartSvg(model, Math.max(10, w), Math.max(10, h), {
				measureText: (content, font) => view.measurer.measure(content, font),
				measureFont: (font) => view.measurer.fontMetrics(font),
			});
			return `<g transform="translate(${at.x} ${at.y})">${markup}</g>`;
		} catch {
			return '';
		}
	}

	/**
	 * The chart painter, or undefined while it loads: a workbook with a chart has loaded it before it
	 * is shown, so this only waits for a chart that arrived another way (a collaborator's insert).
	 * The chart shows its labelled frame until the painter is ready and the sheet repaints.
	 */
	#chartKit(): ChartPainter | undefined {
		const kit = loadedChartPainter();
		if (!kit && !this.#chartWait)
			this.#chartWait = loadChartPainter().then(
				() => {
					this.redraw();
					this.render();
				},
				() => (this.#chartWait = undefined),
			);
		return kit;
	}

	#paintChart(node: HTMLElement, drawing: ChartObject, box: Box): void {
		const view = this.#view;
		const doc = view.doc;
		node.classList.add('xg-chart');
		const workbook = view.workbook();
		const kit = workbook && this.#chartKit();
		let readout = '';
		if (workbook && kit) {
			const { chartDataDescription, chartView, renderChartSvg } = kit;
			try {
				const evaluate = createRefEvaluator(workbook, view.ctx.session()?.calc, {
					sheet: view.sheetIndex(),
				});
				const model = chartView(workbook, view.sheetIndex(), drawing, evaluate);
				readout = chartDataDescription(model);
				const w = Math.max(10, box.w);
				const height = Math.max(10, box.h);
				const chartSvg = renderChartSvg(model, w, height, {
					...(drawing.description ? { altText: drawing.description } : {}),
					measureText: (content, font) => view.measurer.measure(content, font),
					measureFont: (font) => view.measurer.fontMetrics(font),
				});
				// The shapes laid over the chart (`c:userShapes`): callouts, text boxes, arrows.
				const overlay = withChartUserShapes(chartSvg, drawing.userShapes, w, height, {
					theme: workbook.theme,
					scale: view.zoom() / 100,
					idPrefix: `xcu${view.sheetIndex()}_${node.dataset.index}_`,
				});
				const chartNode = parseSvgPreview(doc, overlay);
				if (!chartNode) throw new Error('Cannot parse the rendered chart SVG');
				node.append(chartNode);
			} catch {
				node.textContent = view.ctx.t('This chart could not be displayed.');
			}
		}
		node.setAttribute('role', 'img');
		// The name the engine gives a chart (its alt text, else its title); a frame met before the
		// engine has loaded is named by the same rule.
		const name = kit
			? kit.chartAccessibleName(drawing, drawing.description)
			: drawing.description?.trim() || drawing.title?.trim();
		node.setAttribute('aria-label', name || view.ctx.t('Chart'));
		// `role="img"` prunes the SVG, so its own `<desc>` never reaches a reader: the frame carries
		// the data readout itself. A description target may be hidden and is still announced.
		if (readout) {
			const id = `xs${view.sheetIndex()}_${node.dataset.index}_desc`;
			const description = h(doc, 'span', 'xg-obj-desc', { id, hidden: '' });
			description.textContent = readout;
			node.append(description);
			node.setAttribute('aria-describedby', id);
		}
		if (drawing.chartSpace?.pivotSource) paintPivotChartButtons(view, node, drawing);
	}

	#selection(node: ObjectNode, index: number): void {
		const indices = selectedDrawings(this.#view.ctx);
		const selected = indices.includes(index);
		node.classList.toggle('xg-obj-sel', selected);
		for (const action of node.xgActions ?? [])
			if (action.disabled !== selected) action.disabled = selected;
		if (!selected || indices.length > 1) {
			for (const grip of node.querySelectorAll('.xg-grip')) grip.remove();
		} else if (!node.querySelector('.xg-grip')) {
			for (const pos of ['nw', 'ne', 'sw', 'se']) {
				const grip = h(this.#view.doc, 'div', 'xg-grip', { 'data-grip': pos });
				grip.style.left = pos.includes('w') ? '-4px' : 'calc(100% - 4px)';
				grip.style.top = pos.includes('n') ? '-4px' : 'calc(100% - 4px)';
				grip.style.cursor = pos === 'nw' || pos === 'se' ? 'nwse-resize' : 'nesw-resize';
				node.append(grip);
			}
		}
	}

	deselect(): void {
		if (this.#selected === undefined) return;
		this.#view.ctx.selection.set({ drawing: undefined });
	}

	#press(event: PointerEvent, index: number): void {
		const view = this.#view;
		event.stopPropagation();
		if (event.button !== 0) return;
		this.#cancelDrag?.();
		// The timeline's level list must keep its native pointer behaviour (it opens on mousedown).
		if (!(event.target as Element).closest?.('select')) event.preventDefault();
		const sheet = view.sheet();
		const drawing = sheet?.drawings[index];
		if (!sheet || !drawing) return;
		const node = event.currentTarget as ObjectNode;
		if (drawing.kind === 'slicer' && this.#pressSlicer(event, index, drawing)) return;
		if (drawing.kind === 'timeline' && this.#pressTimeline(event, index, drawing, node)) return;
		// After the slicer and timeline: their own modifier clicks extend the filter.
		if (event.ctrlKey || event.metaKey || event.shiftKey) {
			selectDrawing(view.ctx, index, true);
			view.ctx.grid()?.focus();
			return;
		}
		// As in Excel, a press works a control; once Ctrl+click has selected it, a press moves it.
		if ((event.target as Element).closest('.xg-drawing-action')) return;
		if (
			drawing.kind === 'formControl' &&
			this.#selected !== index &&
			pressFormControl(view, event, drawing, node, {
				isOpen: () => this.#openDrop === index,
				toggleOpen: (open) => this.#setOpen(open ? index : undefined),
				refresh: () => {
					this.invalidate();
					this.render();
				},
			})
		)
			return;
		const series = (event.target as Element).closest<SVGElement>('[data-chart-series]')?.dataset
			.chartSeries;
		node.xgSeriesHit = series === undefined ? undefined : Number(series);
		const part = (event.target as Element).closest<SVGElement>('[data-chart-part]')?.dataset
			.chartPart;
		node.xgChartPart = CHART_FILL_PARTS.includes(part as ChartFillPart)
			? (part as ChartFillPart)
			: undefined;
		const equationPath =
			drawing.kind === 'unsupported' && drawing.shape?.kind === 'group'
				? (event.target as Element).closest<SVGElement>('[data-equation-path]')?.dataset
						.equationPath
				: undefined;
		view.ctx.selection.set({
			drawing: index,
			...(equationPath && { groupChild: equationPath.split('.').map(Number) }),
		});
		view.ctx.grid()?.focus();
		const session = view.ctx.session();
		if (view.ctx.readOnly() || !session) return;
		const grip = (event.target as Element).closest<HTMLElement>('[data-grip]')?.dataset.grip as
			| ResizeHandleId
			| undefined;
		const start = view.clientToView(event.clientX, event.clientY);
		const origin = anchorToPixelBox(sheet, drawing.anchor, view.metrics);
		let box = origin;
		const move = (e: PointerEvent) => {
			const p = view.clientToView(e.clientX, e.clientY);
			const dx = p.x - start.x;
			const dy = p.y - start.y;
			const startBox = { x: origin.x, y: origin.y, width: origin.w, height: origin.h };
			const next = grip
				? applyResize(startBox, grip, dx, dy, 1, { minSize: 8 })
				: applyDragDelta(startBox, dx, dy, 1);
			box = { x: Math.max(0, next.x), y: Math.max(0, next.y), w: next.width, h: next.height };
			place(node, box.x, box.y, box.w, box.h);
		};
		const up = () => {
			this.#cancelDrag = undefined;
			if (box.x !== origin.x || box.y !== origin.y || box.w !== origin.w || box.h !== origin.h)
				session.setDrawingAnchor(
					view.sheetIndex(),
					index,
					pixelBoxToAnchor(sheet, box, view.metrics, drawing.anchor),
				);
		};
		this.#cancelDrag = trackPointerGesture(node, event.pointerId, {
			move,
			commit: up,
			cancel: () => {
				this.#cancelDrag = undefined;
				place(node, origin.x, origin.y, origin.w, origin.h);
			},
		});
	}

	/** Closes an open form control drop-down list. */
	closeDropDown(): void {
		this.#setOpen(undefined);
	}

	/** Opens or closes a form control drop-down list; a press anywhere else closes it. */
	#setOpen(index: number | undefined): void {
		if (this.#openDrop === index) return;
		this.#closeDrop?.();
		this.#closeDrop = undefined;
		this.#openDrop = index;
		if (index !== undefined) {
			const doc = this.#view.doc;
			const close = (event: Event) => {
				if ((event.target as Element | null)?.closest?.('.xg-formcontrol')) return;
				this.#setOpen(undefined);
			};
			doc.addEventListener('pointerdown', close, true);
			this.#closeDrop = () => doc.removeEventListener('pointerdown', close, true);
		}
		this.render();
	}

	/** Runs an edit from a timeline or slicer control and reports a refusal as a toast. */
	#guard(run: () => void): void {
		try {
			run();
		} catch (error) {
			this.#view.ctx.toast(
				this.#view.ctx.t(error instanceof Error ? error.message : String(error)),
				'warning',
			);
		}
	}

	/** Handles a press on a timeline control; false lets the press move or resize the frame. */
	#pressTimeline(
		event: PointerEvent,
		index: number,
		frame: Extract<DrawingObject, { kind: 'timeline' }>,
		node: ObjectNode,
	): boolean {
		const target = event.target as Element;
		const view = this.#view;
		const list = target.closest('[data-timeline-action=level]');
		const clear = target.closest('[data-timeline-action=clear]');
		const cell = target.closest<HTMLElement>('[data-period]');
		if (!list && !clear && !cell) return false;
		view.ctx.selection.set({ drawing: index });
		if (list) return true;
		view.ctx.grid()?.focus();
		const found = timelineOf(view.workbook(), frame, view.ctx.locale());
		const session = view.ctx.session();
		if (!found || !session || view.ctx.readOnly()) return true;
		if (clear) {
			this.#guard(() => session.setTimelineSelection(found.cache.name, null));
			return true;
		}
		const track = cell!.closest<HTMLElement>('.xg-tl-track');
		if (!track) return true;
		const last = found.view.periods.length - 1;
		const start = Number(cell!.dataset.period);
		const anchor = event.shiftKey && found.view.selected ? found.view.selected[0] : start;
		let current = start;
		const cells = [...track.querySelectorAll<HTMLElement>('[data-period]')];
		const preview = () => {
			const [from, to] = [Math.min(anchor, current), Math.max(anchor, current)];
			for (const el of cells) {
				const i = Number(el.dataset.period);
				el.classList.toggle('xg-tl-on', i >= from && i <= to);
			}
		};
		preview();
		node.setPointerCapture?.(event.pointerId);
		trackPointerGesture(node, event.pointerId, {
			move: (move) => {
				current = Math.max(0, Math.min(last, periodAt(track, move.clientX)));
				preview();
			},
			commit: () => {
				const only = found.view.selected;
				const same = only && only[0] === start && only[1] === start && anchor === current;
				const selection = same ? null : selectionOfPeriods(found.view.periods, anchor, current);
				this.#guard(() => session.setTimelineSelection(found.cache.name, selection ?? null));
				this.invalidate();
				this.render();
			},
			cancel: () => {
				this.invalidate();
				this.render();
			},
		});
		return true;
	}

	#slicerState(name: string): SlicerUiState {
		let state = this.#slicerStates.get(name);
		if (!state) this.#slicerStates.set(name, (state = { multi: false }));
		return state;
	}

	/** Handles a press on a slicer button; false lets the press move or resize the slicer. */
	#pressSlicer(
		event: MouseEvent,
		index: number,
		frame: Extract<DrawingObject, { kind: 'slicer' }>,
		pointer = true,
	): boolean {
		const target = event.target as Element;
		const view = this.#view;
		const item = target.closest<HTMLElement>('[data-slicer-item]');
		const tool = target.closest<HTMLElement>('[data-slicer-action]');
		if (!item && !tool) return false;
		view.ctx.selection.set({ drawing: index });
		if (pointer) view.ctx.grid()?.focus();
		const found = slicerOf(view.workbook(), frame);
		const session = view.ctx.session();
		const state = this.#slicerState(frame.name);
		if (!found || !session || view.ctx.readOnly()) return true;
		try {
			if (tool?.dataset.slicerAction === 'multi') {
				state.multi = !state.multi;
				this.invalidate();
				this.render();
			} else if (tool?.dataset.slicerAction === 'clear') {
				delete state.anchor;
				session.setSlicerSelection(found.cache.name, null);
			} else if (item?.dataset.slicerItem !== undefined) {
				const key = item.dataset.slicerItem;
				const keys = slicerClickResult(found.items, key, event, state);
				state.anchor = key;
				session.setSlicerSelection(found.cache.name, keys);
			}
		} catch (error) {
			view.ctx.toast(view.ctx.t(error instanceof Error ? error.message : String(error)), 'warning');
		}
		return true;
	}

	/** Moves the selected drawing by a few pixels (arrow keys); false when nothing is selected. */
	nudge(dx: number, dy: number): boolean {
		const view = this.#view;
		const index = this.#selected;
		const sheet = view.sheet();
		const drawing = index === undefined ? undefined : sheet?.drawings[index];
		const session = view.ctx.session();
		if (index === undefined || !sheet || !drawing) return false;
		if (!session || view.ctx.readOnly()) return true;
		const box = anchorToPixelBox(sheet, drawing.anchor, view.metrics);
		const next = { ...box, x: Math.max(0, box.x + dx), y: Math.max(0, box.y + dy) };
		session.setDrawingAnchor(
			view.sheetIndex(),
			index,
			pixelBoxToAnchor(sheet, next, view.metrics, drawing.anchor),
		);
		return true;
	}

	destroy(): void {
		this.#cancelDrag?.();
		this.#closeDrop?.();
		const win = viewOf(this.#view.root);
		for (const url of this.#urls.values()) win?.URL?.revokeObjectURL?.(url);
		this.#urls.clear();
		for (const node of this.#nodes.values()) node.remove();
		this.#nodes.clear();
	}
}
