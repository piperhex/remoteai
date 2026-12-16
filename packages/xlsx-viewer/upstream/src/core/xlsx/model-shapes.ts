// Worksheet shapes and form controls. Both are kept verbatim for saving (`sourceXml`); the
// types here are what the painter and the form-control interactions read.
import type {
	DrawingFill,
	DrawingFrame,
	DrawingLine,
	DrawingPath,
	DrawingTextBody,
} from '../drawingml/types';
import type { ChartDrawingAnchor } from '../chart/user-shapes';
import type { ChartObject, DrawingAnchor, ImageObject } from './model';

/**
 * A DrawingML shape, connector or group of a worksheet drawing, with its `xdr:style` references.
 * A `picture` or `graphicFrame` is a group member (`xdr:pic`, a chart `xdr:graphicFrame`): its
 * `member` is the drawing object it stands for, and ungrouping lifts it back onto the sheet.
 */
export interface ShapeNode {
	kind: 'shape' | 'connector' | 'group' | 'picture' | 'graphicFrame';
	/** Assigned local procedure for a new shape. Imported shapes keep it in their frame XML. */
	localMacro?: string;
	/** The picture or chart behind a `picture` or `graphicFrame` member of a group. */
	member?: ImageObject | ChartObject;
	name?: string;
	description?: string;
	hidden?: boolean;
	/** `txBox="1"`: a text box (no style-derived fill or line). */
	textBox?: boolean;
	/** Position and size in EMU, in the coordinates of the parent (the group's child space). */
	frame: DrawingFrame;
	/** Degrees clockwise. */
	rotation?: number;
	flipH?: boolean;
	flipV?: boolean;
	/** Preset name (`rect`, `rightArrow`...) or `custom`. */
	geometry: string;
	/** Shape content retained when moving it between a group and a top-level anchor. */
	sourceShapeXml?: string;
	adjustments?: Record<string, number>;
	paths?: DrawingPath[];
	fill?: DrawingFill;
	/** The package part a picture fill (`a:blipFill`) shows, resolved from the drawing's rels. */
	fillPicture?: { partName: string; contentType: string };
	line?: DrawingLine;
	shadow?: import('../drawingml/effect-model').DrawingOuterShadow;
	/** View copy of the authored `a:effectLst` (glow, soft edges, shadows, reflection...). */
	effects?: import('../drawingml/effect-model').DrawingEffect[];
	effectDag?: true;
	hasExplicitEffects?: true;
	style?: import('../drawingml/shape-style-refs').DrawingShapeStyleRefs;
	text?: DrawingTextBody;
	/** Authored `a:bodyPr/@wrap="none"`. */
	wrapText?: false;
	/** Independent label frame in the same coordinate space as `frame`. */
	textFrame?: DrawingFrame;
	equationParagraphs?: import('./shape-equations').EquationParagraphs;
	/** The authored text body in the alternate branch for consumers that do not paint Office Math. */
	equationFallbackText?: { body: DrawingTextBody; autoFit?: true; noWrap?: true };
	wordArt?: import('../drawingml/word-art').WordArtStyle;
	/** A group's children and the child coordinate space they are drawn in. */
	children?: ShapeNode[];
	childFrame?: DrawingFrame;
}

/**
 * A shape, connector or group laid over a chart (`c:userShapes`), placed by its anchor in the
 * chart's drawing part. Read so the sheet and the PDF export draw it; the part itself is kept.
 */
export interface ChartShapeAnchor extends ChartDrawingAnchor {
	node: ShapeNode;
}

export type FormControlType =
	| 'checkbox'
	| 'radio'
	| 'dropdown'
	| 'list'
	| 'button'
	| 'spin'
	| 'scroll'
	| 'groupBox'
	| 'label'
	| 'edit'
	| 'other';

/**
 * A legacy form control: its drawing anchor (kept verbatim), the `formControlPr` part and the
 * caption of its VML text box. State changes made in the UI go through the linked cell; the
 * `formControlPr` attributes (`checked`, `sel`, `val`) are rewritten on save.
 */
export interface FormControlObject {
	kind: 'formControl';
	anchor: DrawingAnchor;
	/** An alternate anchor from the legacy VML drawing. Calc uses it to position the control. */
	legacyAnchor?: DrawingAnchor;
	name?: string;
	/** `cNvPr/@id`, which `<control shapeId>` and the VML `_x0000_s<id>` shape share. */
	shapeId: number;
	controlType: FormControlType;
	/** Local button assignment. Null means an external or conflicting assignment.
	 * Original syntax stays in the drawing, worksheet and VML fragments. */
	assignedMacro?: string | null;
	/** An explicit button edit updates the worksheet, DrawingML and VML together. */
	assignmentEdited?: true;
	/** This control has only a VML shape, with no DrawingML anchor. */
	vmlOnly?: true;
	/** Part name of the `formControlPr`, when the sheet references one. */
	partName?: string;
	caption?: string;
	/** Font metadata from the legacy VML caption. */
	captionFont?: { family?: string; sizePt?: number };
	/** Whether Excel's Print Object setting excludes the control from printed pages. */
	printObject?: false;
	/** `fmlaLink`, as written (`$C$1`, `Sheet1!$C$1`). */
	linkedCell?: string;
	/** `fmlaRange`: the list of a drop-down or list box. */
	listRange?: string;
	checked?: 'checked' | 'mixed' | 'unchecked';
	/** First option button of a group (`firstButton`). */
	firstButton?: boolean;
	/** 1-based selected list item (`sel`). */
	selected?: number;
	value?: number;
	min?: number;
	max?: number;
	step?: number;
	page?: number;
	horizontal?: boolean;
	/** `dropStyle`: `combo`, `comboedit` or `simple`. */
	dropStyle?: string;
	/** The anchor element as read (the `mc:AlternateContent` holding the control shape). */
	sourceXml: string;
	/** Linked cell or state changed since loading: the save rewrites the `formControlPr` part. */
	edited?: true;
	/** Moved or resized in the editor: the save writes `anchor` to the drawing, sheet and VML. */
	moved?: true;
	/**
	 * An ActiveX control (its `ax:ocx` part and binary persistence are kept verbatim). It is drawn
	 * from `preview` and never runs here; `controlType` stays `other`.
	 */
	activeX?: {
		classId?: string;
		/** Explicit XML properties only. Preserve duplicates, order and the
		 * producer's spelling. Other persistence formats remain opaque. */
		properties?: readonly { name: string; value: string }[];
	};
	/** The picture Excel shows for an ActiveX control that is not running (often an EMF). */
	preview?: { partName: string };
}
