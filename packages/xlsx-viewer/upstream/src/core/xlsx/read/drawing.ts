import { NS, elements, first, parseXml, type XmlElement } from '../../xml/index';
import type { DrawingAnchor, DrawingObject } from '../model';
import { readChartExFrame } from './chart-ex';
import { readChartUserShapesPart } from './chart-user-shapes';
import type { SourceIndex } from './package';
import { readSlicerFrame } from '../slicer/frame';
import { SMART_ART_GRAPHIC_URI, smartArtFrame } from './smart-art';
import { readFormControlFrame } from './form-control';
import { readModel3D, type EmbeddedObjectDeclarations } from './local-object';
import { nonVisual, readChartFrame, readPictureFrame, type FrameContext } from './drawing-frames';
import { readShapeNode } from './shape';
import { readInkFrame } from './ink';
import { att, boolAttr, selfContainedXml } from './xml-util';

const xdr = (parent: ParentNode | null | undefined, local: string) => first(parent, local, NS.xdr);
const int = (parent: XmlElement | undefined, local: string): number =>
	Math.round(Number(xdr(parent, local)?.textContent ?? 0)) || 0;

function marker(node: XmlElement | undefined) {
	return {
		col: int(node, 'col'),
		colOffset: int(node, 'colOff'),
		row: int(node, 'row'),
		rowOffset: int(node, 'rowOff'),
	};
}

export function readAnchor(anchor: XmlElement): DrawingAnchor {
	if (anchor.localName === 'absoluteAnchor') {
		const pos = xdr(anchor, 'pos');
		const result: DrawingAnchor = {
			from: {
				row: 0,
				col: 0,
				colOffset: Number(att(pos, 'x') ?? 0),
				rowOffset: Number(att(pos, 'y') ?? 0),
			},
		};
		const ext = xdr(anchor, 'ext');
		if (ext) result.ext = { cx: Number(att(ext, 'cx') ?? 0), cy: Number(att(ext, 'cy') ?? 0) };
		return result;
	}
	const result: DrawingAnchor = { from: marker(xdr(anchor, 'from')) };
	const to = xdr(anchor, 'to');
	if (to) result.to = marker(to);
	const ext = xdr(anchor, 'ext');
	if (ext) result.ext = { cx: Number(att(ext, 'cx') ?? 0), cy: Number(att(ext, 'cy') ?? 0) };
	return result;
}

const ANCHOR_PARTS = new Set(['from', 'to', 'ext', 'pos', 'clientData']);

/** Shared with the writer so an opaque sibling is never mistaken for a deleted object. */
export function drawingContent(anchor: XmlElement): XmlElement | undefined {
	if (!['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor'].includes(anchor.localName ?? ''))
		return undefined;
	return elements(anchor).find((node) => !ANCHOR_PARTS.has(node.localName ?? ''));
}

function describe(content: XmlElement): string {
	switch (content.localName) {
		case 'sp':
			return xdr(content, 'nvSpPr') && att(xdr(xdr(content, 'nvSpPr'), 'cNvSpPr'), 'txBox') === '1'
				? 'text box'
				: 'shape';
		case 'grpSp':
			return 'group';
		case 'cxnSp':
			return 'connector';
		case 'contentPart':
			return 'ink';
		case 'AlternateContent':
			return 'form control or extended object';
		default:
			return content.localName ?? 'object';
	}
}

/**
 * Reads a drawing part (`xdr:wsDr`) into drawing objects. Pictures, charts and SmartArt frames
 * are modelled (SmartArt parts are read later by `resolveSmartArt`); everything else becomes an unsupported object that keeps its anchor XML.
 */
export function parseDrawing(
	source: SourceIndex,
	partName: string,
	warn: (message: string) => void,
	embedded?: EmbeddedObjectDeclarations,
): DrawingObject[] {
	const xml = source.text(partName);
	if (!xml) return [];
	const root = parseXml(xml, { label: 'XLSX drawing' }).documentElement;
	const rels = source.rels(partName);
	const out: DrawingObject[] = [];
	const frameCtx: FrameContext = { source, partName, rels, embedded, warn };
	for (const anchorEl of elements(root)) {
		if (anchorEl.localName === 'AlternateContent') {
			const control = readFormControlFrame(anchorEl, readAnchor);
			if (control) out.push(control);
			continue;
		}
		const content = drawingContent(anchorEl);
		if (!content) continue;
		const anchor = readAnchor(anchorEl);
		const hiddenFrame = boolAttr(nonVisual(content), 'hidden');
		const unsupported = (description: string, hidden = hiddenFrame): DrawingObject => ({
			kind: 'unsupported',
			anchor,
			description,
			sourceXml: selfContainedXml(anchorEl),
			...(hidden ? { hidden: true } : {}),
		});
		const ink = readInkFrame(source, partName, anchorEl, content, anchor);
		if (ink === null) {
			out.push(unsupported('ink'));
			continue;
		}
		if (ink) {
			out.push(ink);
			continue;
		}
		const name = att(nonVisual(content), 'name');
		if (content.localName === 'pic') {
			const image = readPictureFrame(
				frameCtx,
				content,
				anchor,
				selfContainedXml(anchorEl),
				att(anchorEl, 'editAs'),
			);
			out.push(image ?? unsupported('linked picture'));
			continue;
		}
		if (content.localName === 'graphicFrame') {
			const chart = readChartFrame(frameCtx, content, anchor);
			if (chart === 'unreadable') {
				out.push(unsupported('chart'));
				continue;
			}
			if (chart) {
				chart.sourceXml = selfContainedXml(anchorEl);
				const userShapes = chart.partName && readChartUserShapesPart(source, chart.partName, warn);
				if (userShapes) chart.userShapes = userShapes;
				out.push(chart);
				continue;
			}
			const data = first(first(content, 'graphic', NS.a), 'graphicData', NS.a);
			const uri = att(data, 'uri') ?? '';
			if (data && uri === SMART_ART_GRAPHIC_URI) {
				const frame = smartArtFrame(data, anchor, name, selfContainedXml(anchorEl), partName);
				if (hiddenFrame) frame.hidden = true;
				out.push(frame);
				continue;
			}
			out.push(
				unsupported(
					uri.includes('diagram')
						? 'smartArt'
						: uri.includes('chartex')
							? 'chart (newer type)'
							: 'graphic frame',
				),
			);
			continue;
		}
		if (content.localName === 'AlternateContent') {
			const model = readModel3D(source, partName, content, anchorEl, anchor);
			if (model) {
				out.push(model);
				continue;
			}
			const frame = readSlicerFrame(content, anchor, selfContainedXml(anchorEl));
			if (frame) {
				out.push(frame);
				continue;
			}
			const extended = readChartExFrame(
				source,
				partName,
				content,
				anchor,
				selfContainedXml(anchorEl),
				name,
			);
			if (extended) {
				out.push(extended);
				continue;
			}
		}
		const shape = readShapeNode(content, frameCtx);
		out.push({
			...unsupported(describe(content), !shape && hiddenFrame),
			...(shape ? { shape } : {}),
		});
	}
	return out;
}
