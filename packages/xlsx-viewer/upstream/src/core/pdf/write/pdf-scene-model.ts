import type { Rgba } from './pdf-svg-style';
import type { PdfImageResource, PdfShading } from './pdf-vector';
import type { PdfTextLink } from './pdf-text-links';

/** Maps slide-local coordinates to the current PDF drawing space. */
export type PdfSceneMatrix = readonly [number, number, number, number, number, number];

/** A clip region: SVG path data in the space `matrix` maps to the stage. */
export interface PdfClip {
	matrix: PdfSceneMatrix;
	d: string;
	evenOdd?: boolean;
}

interface ItemBase {
	matrix: PdfSceneMatrix;
	/** Clips that apply, outermost first. */
	clips: readonly PdfClip[];
	/** Accumulated opacity. */
	alpha: number;
}

export interface PathStroke {
	color: Rgba;
	width: number;
	dash: readonly number[];
	/** 0 butt, 1 round, 2 square. */
	cap: number;
	/** 0 miter, 1 round, 2 bevel. */
	join: number;
}

/** A filled and/or stroked path (box backgrounds, borders, CSS clip shapes). */
export interface PathItem extends ItemBase {
	kind: 'path';
	d: string;
	evenOdd?: boolean;
	fill?: Rgba;
	/** A gradient fill: painted inside the path after `matrices` are applied. */
	shading?: { shading: PdfShading; matrices: readonly PdfSceneMatrix[]; opacity: number };
	stroke?: PathStroke;
}

/** A picture drawn into the rectangle `x, y, width, height`. */
export interface ImageItem extends ItemBase {
	kind: 'image';
	x: number;
	y: number;
	width: number;
	height: number;
	image: PdfImageResource;
}

/** One line fragment of text, fitted to its measured width. */
export interface TextItem extends ItemBase {
	kind: 'text';
	text: string;
	x: number;
	baseline: number;
	/** The measured advance of the fragment on the slide. */
	width: number;
	size: number;
	/** The CSS `font-family` list. */
	family: string;
	bold: boolean;
	italic: boolean;
	color: Rgba;
	underline?: boolean;
	strike?: boolean;
	/** Selectable and searchable but not drawn: a picture of it is underneath. */
	invisible?: boolean;
}

/** A text hyperlink measured independently of how fragments are painted. */
export interface LinkItem extends ItemBase, PdfTextLink {
	kind: 'link';
}

/** An inline SVG drawn by the shared SVG converter, in its own user units. */
export interface SvgItem extends ItemBase {
	kind: 'svg';
	svg: Element;
	/** Keep supported top-level layers if another layer cannot be drawn. */
	omitUnsupportedLayers?: boolean;
	images: ReadonlyMap<string, PdfImageResource>;
}

export type PdfSceneItem = PathItem | ImageItem | TextItem | LinkItem | SvgItem;
