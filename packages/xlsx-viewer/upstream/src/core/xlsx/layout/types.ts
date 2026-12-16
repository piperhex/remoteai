import type { CellRange } from '../address';
import type { DifferentialStyle, PatternType } from '../model';
import type { SparklineView } from './sparkline-view';

/** A font ready to paint. */
export interface FontView {
	family: string;
	/** CSS pixels at 100% zoom (points * 4/3). */
	sizePx: number;
	bold: boolean;
	italic: boolean;
	underline?: 'single' | 'double';
	strike: boolean;
	/** `#RRGGBB`. */
	color: string;
	vertAlign?: 'super' | 'sub';
}

export interface EdgeView {
	widthPx: number;
	style: 'solid' | 'dashed' | 'dotted' | 'double';
	color: string;
}

export interface CellGradient {
	stops: { position: number; color: string }[];
	degree: number;
	path?: { left: number; top: number; right: number; bottom: number };
}

export type FillView =
	| { background: string }
	| { gradient: string /* css */; paint?: CellGradient }
	| { pattern: PatternType; fg: string; bg: string };

export interface BordersView {
	top?: EdgeView;
	right?: EdgeView;
	bottom?: EdgeView;
	left?: EdgeView;
	diagonalUp?: EdgeView;
	diagonalDown?: EdgeView;
}

export type HAlignView =
	| 'left'
	| 'center'
	| 'right'
	| 'justify'
	| 'fill'
	| 'centerContinuous'
	| 'distributed';
export type VAlignView = 'top' | 'center' | 'bottom' | 'justify' | 'distributed';

export interface DataBarView {
	/** 0..1 bar length relative to the cell's width. */
	fraction: number;
	/** Left edge in normalized cell coordinates, after rule-direction mirroring. */
	start?: number;
	axis?: { fraction: number; color: string };
	color: string;
	negative?: boolean;
	/** Solid when false; gradient when true (the legacy default). */
	gradient?: boolean;
	/** Rendered growth direction, including negative-axis reversal. */
	direction?: 'leftToRight' | 'rightToLeft';
	/** Absent means no outline. */
	borderColor?: string;
}

export interface IconView {
	/** Icon set name (`3TrafficLights1`, `5Arrows`, ...). */
	set: string;
	/** 0 is the lowest bucket. */
	index: number;
}

export interface CellView {
	picture?: import('../rich-values').CellPicture;
	linkedData?: import('../rich-values').LinkedDataCard;
	/** Display text (number formats applied; empty when a CF rule hides the value). */
	text: string;
	/** Tooltip: the hyperlink's tooltip or target. */
	title?: string;
	font: FontView;
	fill?: FillView;
	borders: BordersView;
	hAlign: HAlignView;
	vAlign: VAlignView;
	wrap: boolean;
	shrink: boolean;
	indentPx: number;
	/** Degrees counter-clockwise, -90..90 (0 for vertical stacked text, see `verticalText`). */
	rotation: number;
	/** Stacked vertical text (`textRotation` 255). */
	verticalText?: boolean;
	isNumber: boolean;
	/** Unformatted General value for print layout that uses measured text widths. */
	generalValue?: number;
	/** The decimal separator `generalValue` shows with, when it is not `.`. */
	generalDecimal?: string;
	/** Width-dependent fill of a printed number format. */
	numberFill?: import('../numfmt/types').NumberFormatFill;
	/** Text may spill into empty neighbours (see `overflowExtent`). */
	overflow: boolean;
	dataBar?: DataBarView;
	icon?: IconView;
	/** A sparkline hosted in the cell, drawn behind its content. */
	sparkline?: SparklineView;
	hasComment: boolean;
	hasHyperlink: boolean;
	/** A list data validation with an in-cell drop-down covers the cell. */
	validationList: boolean;
	isError: boolean;
	/** Rich text runs, each with its fully resolved font. */
	rich?: { text: string; font: FontView }[];
}

/** What conditional formatting contributes to one cell. */
export interface ConditionalFormatResult {
	/** Merged differential format of every matching rule (higher priority wins per property). */
	style?: DifferentialStyle;
	dataBar?: DataBarView;
	/** Colour-scale background, `#RRGGBB`. */
	colorScale?: string;
	icon?: IconView;
	/** A data bar or icon set with `showValue="0"` hides the cell text. */
	hideValue?: boolean;
}

export interface ConditionalFormatEvaluator {
	at(row: number, col: number): ConditionalFormatResult | undefined;
}

export interface MergeView {
	/** The cell is the top-left cell of a merge. */
	anchor: boolean;
	/** The cell is covered by a merge it does not anchor (paint nothing). */
	hidden: boolean;
	range?: CellRange;
}
