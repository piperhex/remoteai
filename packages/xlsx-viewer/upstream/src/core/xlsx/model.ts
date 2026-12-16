import type { SignatureSummary } from '../opc/signature/state';
import type { AppProperties, CoreProperties, CustomProperty } from '../opc/properties/types';
import type { DiagramDrawing, DiagramIssue, DiagramLayoutType } from '../diagram/types';
import type { DiagramLayoutSource } from '../diagram/layout-preview';
import type { ThemeFormatScheme } from '../drawingml/format-scheme';
import type { DiagramHostNode } from '../diagram/edit/node-edit';
import type { CellAddress, CellRange } from './address';
import type { ChartShapeAnchor, FormControlObject, ShapeNode } from './model-shapes';
import type { CustomSheetView, CustomWorkbookView } from './model-custom-views';
import type { SlicerBook, SlicerFrameObject, TableColumnFilter } from './model-slicers';
import type {
	ChartSummary,
	ChartSummarySeries,
	ChartSummaryType,
	ChartThemePalette,
} from '../chart/render/summary';
import type { ChartSpace } from '../chart/model';
import type { ChartExSpace } from '../chart/ex/model';
import type { ChartParseIssue } from '../chart/model-series';

/** Excel error values. */
export const ERROR_CODES = [
	'#NULL!',
	'#DIV/0!',
	'#VALUE!',
	'#REF!',
	'#NAME?',
	'#NUM!',
	'#N/A',
	'#GETTING_DATA',
	'#SPILL!',
	'#CONNECT!',
	'#BLOCKED!',
	'#UNKNOWN!',
	'#FIELD!',
	'#CALC!',
	'#BUSY!',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** An error cell value (`#DIV/0!`, `#N/A`, ...). */
export interface CellError {
	readonly error: ErrorCode;
	/** In-memory IMAGE result, with the error code as its scalar and file fallback. */
	readonly picture?: import('./rich-values').CellPicture;
}

export const isErrorCode = (value: string): value is ErrorCode =>
	(ERROR_CODES as readonly string[]).includes(value);
export const cellError = (error: ErrorCode): CellError => ({ error });
export const isCellError = (value: unknown): value is CellError =>
	typeof value === 'object' && value !== null && 'error' in value;

/**
 * A cell's value. Dates are numbers (serial days since the workbook epoch) whose style carries a
 * date number format, exactly as SpreadsheetML stores them.
 */
export type CellValue = number | string | boolean | CellError | null;

/** A colour as SpreadsheetML records it: explicit ARGB, a theme slot with tint, or a legacy index. */
export interface Color {
	/** `AARRGGBB` or `RRGGBB`, upper case. */
	rgb?: string;
	/** Theme colour slot (0 lt1/bg1, 1 dk1/tx1, 2 lt2, 3 dk2, 4-9 accent1-6, 10 hlink, 11 folHlink). */
	theme?: number;
	/** -1 (darker) to 1 (lighter). */
	tint?: number;
	/** Legacy palette index (64 is system foreground, 65 system background). */
	indexed?: number;
	/** `auto` colour (the system default). */
	auto?: boolean;
}

export type UnderlineStyle = 'single' | 'double' | 'singleAccounting' | 'doubleAccounting';

export interface Font {
	name?: string;
	/** Points. */
	size?: number;
	bold?: boolean;
	italic?: boolean;
	underline?: UnderlineStyle;
	strike?: boolean;
	color?: Color;
	vertAlign?: 'superscript' | 'subscript';
	/** Font family class (`2` swiss, ...), kept for round trip. */
	family?: number;
	scheme?: 'major' | 'minor';
}

export type PatternType =
	| 'none'
	| 'solid'
	| 'gray125'
	| 'gray0625'
	| 'darkGray'
	| 'mediumGray'
	| 'lightGray'
	| 'darkHorizontal'
	| 'darkVertical'
	| 'darkDown'
	| 'darkUp'
	| 'darkGrid'
	| 'darkTrellis'
	| 'lightHorizontal'
	| 'lightVertical'
	| 'lightDown'
	| 'lightUp'
	| 'lightGrid'
	| 'lightTrellis';

export interface GradientStop {
	position: number;
	color: Color;
}

export type Fill =
	| { type: 'pattern'; pattern: PatternType; fgColor?: Color; bgColor?: Color }
	| {
			type: 'gradient';
			gradient: 'linear' | 'path';
			degree?: number;
			/** Inner path rectangle, in fractions measured from the top left. */
			left?: number;
			right?: number;
			top?: number;
			bottom?: number;
			stops: GradientStop[];
	  };

export type BorderStyle =
	| 'thin'
	| 'medium'
	| 'thick'
	| 'dashed'
	| 'dotted'
	| 'double'
	| 'hair'
	| 'mediumDashed'
	| 'dashDot'
	| 'mediumDashDot'
	| 'dashDotDot'
	| 'mediumDashDotDot'
	| 'slantDashDot';

export interface BorderEdge {
	style: BorderStyle;
	color?: Color;
}

export interface Border {
	left?: BorderEdge;
	right?: BorderEdge;
	top?: BorderEdge;
	bottom?: BorderEdge;
	diagonal?: BorderEdge;
	diagonalUp?: boolean;
	diagonalDown?: boolean;
}

export type HorizontalAlignment =
	| 'general'
	| 'left'
	| 'center'
	| 'right'
	| 'fill'
	| 'justify'
	| 'centerContinuous'
	| 'distributed';
export type VerticalAlignment = 'top' | 'center' | 'bottom' | 'justify' | 'distributed';

export interface Alignment {
	horizontal?: HorizontalAlignment;
	vertical?: VerticalAlignment;
	wrapText?: boolean;
	shrinkToFit?: boolean;
	indent?: number;
	/** 0-90 counter-clockwise, 91-180 clockwise (90 + n), 255 vertical stacked text. */
	textRotation?: number;
	readingOrder?: number;
}

export interface Protection {
	locked?: boolean;
	hidden?: boolean;
}

/**
 * A fully resolved cell format (one `cellXfs` entry with its font, fill, border and number
 * format inlined). Style 0 of every workbook is the default format. Formats are immutable: an
 * edit creates or reuses another entry through {@link StyleTable}.
 */
export interface CellStyle {
	font: Font;
	fill: Fill;
	border: Border;
	/** The number format code (`General`, `0.00`, `m/d/yyyy`, ...). */
	numFmt: string;
	/**
	 * The code of the workbook's own `numFmt` this format was read with. While it equals
	 * `numFmt`, Excel shows the code as written, without the regional forms it gives built-in
	 * formats 14 to 17 and 20 to 22 (a declared `d-mmm-yy` stays `1-Feb-01` where built-in 15 shows
	 * `01-Feb-01`).
	 */
	declaredNumFmt?: string;
	alignment?: Alignment;
	protection?: Protection;
	/** Name of the cell style (`Normal`, `Heading 1`) this format derives from, if any. */
	cellStyleName?: string;
	/** Text typed with a leading apostrophe (`quotePrefix`): shown and edited as text. */
	quotePrefix?: true;
	/** The cell shows a pivot table field drop-down (`pivotButton`). */
	pivotButton?: true;
}

/** A run of rich text in a cell (`<r>` in a shared string). */
export interface RichTextRun {
	text: string;
	font?: Font;
}

/** One phonetic guide run (`rPh`): the reading of the base characters `sb` up to `eb`. */
export interface PhoneticRun {
	text: string;
	sb: number;
	eb: number;
}

/** Phonetic guide settings (`phoneticPr`), kept as read. */
export interface PhoneticProperties {
	fontId?: number;
	type?: 'halfwidthKatakana' | 'fullwidthKatakana' | 'Hiragana' | 'noConversion';
	alignment?: 'noControl' | 'left' | 'center' | 'distributed';
}

/** The phonetic guide of a string (East Asian reading runs), kept with the cell it is shown in. */
export interface PhoneticText {
	runs: PhoneticRun[];
	properties?: PhoneticProperties;
}

export interface Cell {
	value: CellValue;
	/** The formula without its leading `=`, as written in `<f>`. */
	formula?: string;
	/** Array formula range (`<f t="array" ref="...">`), when this cell anchors one. */
	arrayRange?: CellRange;
	/** Index into {@link Workbook.styles}; absent means style 0. */
	styleId?: number;
	/** Rich text runs for a string value with mixed formatting. */
	richText?: RichTextRun[];
	/** Phonetic guide runs and settings of a string (`rPh`, `phoneticPr`). */
	phonetic?: PhoneticText;
	/**
	 * The formula was stored as an Excel dynamic-array formula (`cm` pointing at `XLDAPR`
	 * cell metadata with `fDynamic`). Informational: formulas without {@link legacyFormula}
	 * are always evaluated with dynamic-array semantics, and the writer stores any formula that
	 * spills (or needs array evaluation) as a dynamic array whether or not this flag is set.
	 */
	dynamicArray?: true;
	/**
	 * The formula came from a file without dynamic-array metadata, so it uses pre-dynamic-array
	 * semantics: a range or array where one value is expected is reduced by implicit
	 * intersection (Excel shows these formulas with `@`) and the result never spills. The
	 * readers set it on plain formulas they load (not on CSE array formulas, which keep
	 * {@link arrayRange}); formulas typed in an edit session do not have it and are dynamic.
	 * Copying, filling and moving a cell keep the flag.
	 */
	legacyFormula?: true;
	/**
	 * One-based `vm` index into the source `xl/metadata.xml` value metadata (rich values: data
	 * types, pictures in cells, rich `#SPILL!`/`#CALC!` errors). Written back only while the cell
	 * still holds an error value (Excel stores those cells as `#VALUE!`) and the source metadata
	 * part is kept; a typed value drops it.
	 */
	valueMetadata?: number;
	/** A newly inserted or edited in-cell picture. Parsed pictures use valueMetadata. */
	inCellPicture?: import('./rich-values').EmbeddedCellPicture;
	/** One-based `cm` index of source cell metadata other than the dynamic-array marker. */
	cellMetadata?: number;
}

export interface RowInfo {
	/** Points. */
	height?: number;
	customHeight?: boolean;
	hidden?: boolean;
	/** Hidden by the active auto-filter, even if a later value edit would match its criteria. */
	filteredOut?: boolean;
	/** Manual hiding to restore when a row hidden for both reasons passes the filter again. */
	manuallyHidden?: boolean;
	styleId?: number;
	outlineLevel?: number;
	collapsed?: boolean;
	/** The row has a thick top / bottom border (a rendering hint Excel writes; kept as read). */
	thickTop?: boolean;
	thickBot?: boolean;
}

export interface ColumnInfo {
	/** Zero-based first and last column this entry covers. */
	min: number;
	max: number;
	/** Width in characters of the default font's maximum digit width. */
	width?: number;
	customWidth?: boolean;
	hidden?: boolean;
	styleId?: number;
	outlineLevel?: number;
	collapsed?: boolean;
	bestFit?: boolean;
}

export interface Hyperlink {
	range: CellRange;
	/** External target (URL or file); absent for in-workbook locations. */
	target?: string;
	/** In-workbook location (`Sheet2!A1`). */
	location?: string;
	tooltip?: string;
	display?: string;
}

/**
 * A mention added to a message in the editor and not yet saved: `length` UTF-16 units of the
 * message text from `start` (the `@` included). Saving writes it as a `<mention>` and a person
 * record; imported mentions stay in `threadedXml` and are not repeated here.
 */
export interface CommentMention {
	start: number;
	length: number;
	/** The mentioned person's display name. */
	name: string;
	/** The account id recorded on the person (defaults to the name). */
	userId?: string;
	/** The identity provider recorded on the person (defaults to `None`). */
	providerId?: string;
}

export interface CommentMessage {
	author: string;
	text: string;
	/** Creation timestamp of a threaded message. */
	date?: string;
	/** Source message markup; edited fields are patched over this on save. */
	threadedXml?: string;
	/** Mentions added in this session (see `CommentMention`), in order of position. */
	mentions?: CommentMention[];
}

export interface Comment extends CommentMessage {
	address: CellAddress;
	/** Formatted runs and pronunciation guides on a legacy note. */
	richText?: RichTextRun[];
	phonetic?: PhoneticText;
	/** Legacy note box, relative to its owner so it moves with a copied note. */
	noteBox?: { anchor: number[]; visible: boolean; move: boolean; size: boolean };
	/** Source person records needed by this thread, also carried by clipboard and collaboration. */
	threadedPersons?: Record<string, string>;
	/** A copied thread needs new ids; its source ids still describe parent and mention links. */
	regenerateThreadIds?: boolean;
	/** Resolution state of a threaded comment. */
	resolved?: boolean;
	/** Threaded-comment replies, oldest first (read from `threadedComments` when present). */
	replies?: CommentMessage[];
}

export type ConditionalOperator =
	| 'lessThan'
	| 'lessThanOrEqual'
	| 'equal'
	| 'notEqual'
	| 'greaterThanOrEqual'
	| 'greaterThan'
	| 'between'
	| 'notBetween';

/** Differential format applied by conditional formatting (`dxf`). */
export interface DifferentialStyle {
	font?: Font;
	fill?: Fill;
	border?: Border;
	numFmt?: string;
}

export interface CfvoThreshold {
	type: 'min' | 'max' | 'num' | 'percent' | 'percentile' | 'formula';
	value?: string;
	/**
	 * Icon sets: whether a value equal to the threshold reaches it (`>=`, the default) or must
	 * exceed it (`>`, `gte="0"`).
	 */
	gte?: boolean;
}

export type ConditionalRule =
	| {
			type: 'cellIs';
			operator: ConditionalOperator;
			formulas: string[];
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type: 'expression';
			formula: string;
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type: 'colorScale';
			thresholds: CfvoThreshold[];
			colors: Color[];
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type: 'dataBar';
			min: CfvoThreshold;
			max: CfvoThreshold;
			color: Color;
			priority: number;
			stopIfTrue?: boolean;
			showValue?: boolean;
			/** Logical bar length percentages; linked x14 values override the legacy fallback on read. */
			minLength?: number;
			maxLength?: number;
			/** GUID linking this rule to its Excel 2010 (`x14:dataBar`) extension, kept for round trip. */
			extensionId?: string;
			/** Self-contained linked x14 rule XML, retaining advanced settings and unknown fields. */
			extensionXml?: string;
	  }
	| {
			type: 'iconSet';
			iconSet: string;
			thresholds: CfvoThreshold[];
			priority: number;
			stopIfTrue?: boolean;
			reverse?: boolean;
			showValue?: boolean;
	  }
	| {
			type: 'top10';
			rank: number;
			bottom?: boolean;
			percent?: boolean;
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type: 'aboveAverage';
			below?: boolean;
			equalAverage?: boolean;
			/** Distance above or below the mean in population standard deviations. */
			stdDev?: number;
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type:
				| 'duplicateValues'
				| 'uniqueValues'
				| 'containsBlanks'
				| 'notContainsBlanks'
				| 'containsErrors'
				| 'notContainsErrors';
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			type: 'containsText' | 'notContainsText' | 'beginsWith' | 'endsWith';
			text: string;
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  }
	| {
			/** "A Date Occurring": the cell's date falls in a period relative to today. */
			type: 'timePeriod';
			timePeriod: TimePeriod;
			style: DifferentialStyle;
			priority: number;
			stopIfTrue?: boolean;
	  };

/** Periods of a `timePeriod` conditional-format rule (`ST_TimePeriod`). */
export type TimePeriod =
	| 'today'
	| 'yesterday'
	| 'tomorrow'
	| 'last7Days'
	| 'thisWeek'
	| 'lastWeek'
	| 'nextWeek'
	| 'thisMonth'
	| 'lastMonth'
	| 'nextMonth';

export const TIME_PERIODS: readonly TimePeriod[] = [
	'today',
	'yesterday',
	'tomorrow',
	'last7Days',
	'thisWeek',
	'lastWeek',
	'nextWeek',
	'thisMonth',
	'lastMonth',
	'nextMonth',
];

export interface ConditionalFormat {
	ranges: CellRange[];
	rules: ConditionalRule[];
}

export type ValidationType =
	| 'none'
	| 'whole'
	| 'decimal'
	| 'list'
	| 'date'
	| 'time'
	| 'textLength'
	| 'custom';

export interface DataValidation {
	/** Source x14 rule, retaining attributes and children outside the editable model. */
	extensionXml?: string;
	ranges: CellRange[];
	type: ValidationType;
	operator?: ConditionalOperator;
	formula1?: string;
	formula2?: string;
	allowBlank?: boolean;
	/** Show the in-cell drop-down for list validations (SpreadsheetML inverts this flag). */
	showDropDown?: boolean;
	showErrorMessage?: boolean;
	showInputMessage?: boolean;
	errorStyle?: 'stop' | 'warning' | 'information';
	errorTitle?: string;
	error?: string;
	promptTitle?: string;
	prompt?: string;
}

export interface FreezePane {
	/** Number of frozen rows at the top. */
	rows: number;
	/** Number of frozen columns on the left. */
	cols: number;
}

/**
 * A split window (`pane` with `state="split"`). Unlike a frozen pane the sizes are in twentieths of
 * a point (not rows and columns) and every pane scrolls on its own.
 */
export interface SplitPane {
	/** Width of the left panes (`xSplit`); 0 when the window is split horizontally only. */
	x: number;
	/** Height of the top panes (`ySplit`); 0 when the window is split vertically only. */
	y: number;
	/** First cell of the top-left pane (`sheetView/@topLeftCell`). */
	topLeft?: CellAddress;
	/** The pane holding the selection (`activePane`). */
	activePane?: SplitPaneName;
	/** The selection each other pane keeps (`selection pane=...`); the active pane uses `selection`. */
	paneSelections?: Partial<Record<SplitPaneName, { active: CellAddress; ranges: CellRange[] }>>;
}

export type SplitPaneName = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';

export interface AutoFilter {
	/** Revision identity referenced by named sheet views. */
	uid?: string;
	range: CellRange;
	/** Per-column filters keyed by zero-based column offset within the range. */
	columns?: AutoFilterColumn[];
	/** The sort saved with the filter. */
	sortState?: import('./model-sort').SortState;
}

export interface AutoFilterColumn {
	offset: number;
	/** Value checklist (`filters/filter`), compared with the cell's display text. */
	values?: string[];
	blank?: boolean;
	/** Date groups of the checklist (`filters/dateGroupItem`), OR-ed with `values`. */
	dateGroups?: import('./model-filter').DateGroupItem[];
	custom?: import('./model-filter').CustomFilters;
	top10?: import('./model-filter').Top10Filter;
	dynamic?: import('./model-filter').DynamicFilter;
	color?: import('./model-filter').ColorFilter;
	icon?: import('./model-filter').IconFilter;
	/** The drop-down button is hidden (`hiddenButton`). */
	hiddenButton?: true;
	/**
	 * The `<filterColumn>` XML as read. Written back, re-indexed to `offset`, while the
	 * criteria above still match it; an edit that replaces them drops it.
	 */
	sourceXml?: string;
}

/** The criteria of one auto-filter column, without its position or source XML. */
export type FilterCriteria = Omit<AutoFilterColumn, 'offset' | 'sourceXml'>;

export interface TableColumn {
	name: string;
	/** Table-column revision identity used by named sheet view filters and sorts. */
	uid?: string;
	/** Original table-column id, keeping source metadata attached through renames and shifts. */
	sourceId?: number;
	totalsRowFunction?: string;
	totalsRowLabel?: string;
	/** Custom total retained even while the totals row is hidden. */
	totalsRowFormula?: string;
	calculatedColumnFormula?: string;
	/**
	 * Value-list filter (what a slicer or the filter list sets); other criteria stay in the
	 * table part. Absent means no value-list filter.
	 */
	filter?: TableColumnFilter;
	/** Active criteria preserved only in the table part, not the value-list model. */
	hasOpaqueFilterCriteria?: true;
}

/** An Excel table (ListObject). */
export interface Table {
	id: number;
	filterUid?: string;
	name: string;
	displayName: string;
	range: CellRange;
	headerRow: boolean;
	totalsRow: boolean;
	columns: TableColumn[];
	styleName?: string;
	showRowStripes?: boolean;
	showColumnStripes?: boolean;
	showFirstColumn?: boolean;
	showLastColumn?: boolean;
	/** Package part the table was read from, reused on save. */
	partName?: string;
	/** Sheet copies inherit table metadata but own separate table and query parts. */
	copiedFrom?: string;
	/** The table part filters columns by criteria the model does not hold (custom, top 10, ...). */
	filterNotModeled?: boolean;
	/** The sort saved in the table part's `autoFilter`. */
	sortState?: import('./model-sort').SortState;
}

/** Read projection of an authored table style. The writer retains the original style XML. */
export interface TableStyleElement {
	region: string;
	size: number;
	style: DifferentialStyle;
	insideHorizontal?: BorderEdge;
	insideVertical?: BorderEdge;
}

/** Where a drawing object sits on the grid (two-cell anchor, offsets in EMU). */
export interface DrawingAnchor {
	from: CellAddress & { colOffset: number; rowOffset: number };
	to?: CellAddress & { colOffset: number; rowOffset: number };
	/** Extent in EMU for one-cell and absolute anchors. */
	ext?: { cx: number; cy: number };
}

export interface ImageObject {
	/** Assigned local procedure for a new picture. Imported pictures keep it in sourceXml. */
	localMacro?: string;
	/** DrawingML transform and visibility. */
	rotation?: number;
	flipH?: boolean;
	flipV?: boolean;
	hidden?: boolean;
	/** Authored size in EMU when a two-cell anchor moves without resizing. */
	fixedExtent?: { cx: number; cy: number };
	kind: 'image';
	anchor: DrawingAnchor;
	/** Package part of the image (`xl/media/image1.png`). */
	partName: string;
	contentType: string;
	/** Original SVG, with partName pointing at the compatible raster fallback. */
	svgPartName?: string;
	name?: string;
	description?: string;
	crop?: import('../drawingml/picture-crop').DrawingPictureCrop;
	layout?: import('../drawingml/picture-layout').DrawingPictureLayout;
	effects?: import('../drawingml/picture-effects').DrawingPictureEffect[];
	/** Effects of the frame (`spPr`), independent of the image adjustments on the blip. */
	frameEffects?: import('../drawingml/effect-model').DrawingEffect[];
	line?: import('../drawingml/types').DrawingLine;
	shadow?: import('../drawingml/effect-model').DrawingOuterShadow;
	/** The picture's `a:scene3d` (camera and light rig) and `a:sp3d` (bevel, depth, material), for
	 * drawing only; the frame XML keeps them on save. */
	scene3d?: import('../drawingml/text-3d-model').DrawingScene3D;
	shape3d?: import('../drawingml/text-3d-model').DrawingText3DValues;
	effectDag?: true;
	hasExplicitEffects?: true;
	style?: import('../drawingml/shape-style-refs').DrawingShapeStyleRefs;
	geometry?: string;
	adjustments?: Readonly<Record<string, number>>;
	/** Only the authored frame fields are applied over the original picture XML. */
	frameFormat?: import('./write/drawing-format').DrawingFrameFormat;
	resized?: { cx: number; cy: number };
	/** Original anchor keeps picture extensions through unrelated edits. */
	sourceXml?: string;
}

interface LocalAssetDrawing {
	anchor: DrawingAnchor;
	name: string;
	/** The local binary asset and the image shown when it cannot be activated. */
	partName: string;
	previewPartName: string;
	previewContentType: string;
	/** Keeps the drawing's native formatting when it is moved or saved. */
	sourceXml?: string;
}

export interface Model3DObject extends LocalAssetDrawing {
	kind: 'model3d';
}

export interface EmbeddedDocumentObject extends LocalAssetDrawing {
	kind: 'embeddedObject';
	/** Show a preview of the document contents instead of a file icon. */
	showContent?: true;
	progId: string;
	contentType: string;
}

export type ChartType = ChartSummaryType;

/** A spreadsheet chart series: the neutral summary series plus its SpreadsheetML colour. */
export interface ChartSeries extends ChartSummarySeries {
	color?: Color;
}

/** A chart anchored on a sheet: the neutral chart summary plus its anchor and package part. */
export interface ChartObject extends ChartSummary<ChartSeries> {
	kind: 'chart';
	/** Assigned local procedure for a new chart. Imported charts keep it in sourceXml. */
	localMacro?: string;
	anchor: DrawingAnchor;
	/** Original worksheet anchor, including chart macro, locks, hyperlinks and client data. */
	sourceXml?: string;
	/** Hidden in the Selection Pane (`xdr:cNvPr/@hidden`). */
	hidden?: boolean;
	/** Package part of the chart (`xl/charts/chart1.xml`), kept so unmodelled detail survives. */
	partName?: string;
	/**
	 * The source part of the chart this one was copied from (Duplicate Sheet). A
	 * copy has no part of its own to keep; a save starts from this part, as for an edited chart, and
	 * writes the result under a name of its own, with its own copy of the parts it relates to.
	 */
	copiedFrom?: string;
	name?: string;
	/**
	 * The author's alt text for the chart's frame (`xdr:cNvPr/@descr`), as an `ImageObject` keeps
	 * its own. It is the chart's accessible name, ahead of the chart title, and it is written back.
	 */
	description?: string;
	/**
	 * The chart part as the format-neutral model (`chart/parseChartSpace`): what edits change (the
	 * `chart/edit` operations, through `updateChart` or `editChart`) and what is saved, with
	 * `chart/writeChartSpace`, when it differs from the kept part. The summary fields above are
	 * derived from it after every edit. Absent on a chart built by hand; `addChart` and the reader
	 * set it.
	 */
	chartSpace?: ChartSpace;
	/**
	 * Why the chart cannot be edited, when its part holds content `ChartSpace` does not model below
	 * the top level (writing the part from the model would lose it). Such a chart is shown and saved
	 * unchanged; only reference moves are patched into its part.
	 */
	editBlocked?: string;
	/**
	 * Chart Design > Quick Layout applied in this session (1..11). The title, legend and bar spacing
	 * it sets live on the summary fields; on save the layout's axis titles, gridlines, value axis,
	 * data labels and data table are written into the part (`chart/edit` `applyChartQuickLayout`).
	 * Not read back from a file.
	 */
	quickLayout?: number;
	/**
	 * The shapes laid over the chart (`c:userShapes`), read from its drawing part so the sheet and
	 * the PDF export draw them. View only: the drawing part is kept and saved as it was read.
	 */
	userShapes?: ChartShapeAnchor[];
}

/**
 * Ink (`xdr:contentPart` naming an InkML part): the strokes, in a `width` x `height` pixel space
 * that is stretched onto the anchor's box, as Excel draws it.
 */
export interface InkObject {
	kind: 'ink';
	anchor: DrawingAnchor;
	name?: string;
	description?: string;
	/** The InkML part (`xl/ink/ink1.xml`); absent for ink drawn in this session. */
	partName?: string;
	strokes: import('../drawingml/inkml/types').InkStroke[];
	width: number;
	height: number;
	/** The anchor element as read; kept, with its fallback picture, when the ink is saved. */
	sourceXml?: string;
	/**
	 * Part of the ink could not be read (the part is over the reader's limits): it is shown as read,
	 * kept as it is on save, and the Draw tab leaves its strokes alone.
	 */
	truncated?: true;
}

/** A shape or object the model does not draw; reported so the UI can say so honestly. */
export interface UnsupportedDrawingObject {
	kind: 'unsupported';
	anchor: DrawingAnchor;
	/** A frame without a shape model hidden in the Selection Pane (also set in `sourceXml`). */
	hidden?: boolean;
	/** What it is (`shape`, `smartArt`, `ole`, `form control`, ...). */
	description: string;
	/** The anchor element's XML as read, written back verbatim when the drawing is regenerated. */
	sourceXml?: string;
	/** A DrawingML shape, connector or group the painter draws (saved from `sourceXml`). */
	shape?: ShapeNode;
	shapeEdit?: { transform?: true; text?: true; visibility?: true; extent?: true };
	/** The source-backed WordArt text and effects were edited. */
	wordArtEdited?: true;
	/**
	 * An extended chart (waterfall, histogram) the chart painter draws: its summary, read for
	 * display only. The frame is still saved from `sourceXml`.
	 */
	chartEx?: ChartObject;
	/** Editable neutral ChartEx part; the original drawing anchor remains verbatim. */
	chartExSpace?: ChartExSpace;
	chartExPartName?: string;
	chartExIssues?: ChartParseIssue[];
}

/**
 * One content node of a SmartArt data model: the host node Word and Excel share
 * (`diagram/edit/node-edit.ts`). Nodes are kept in tree order; `paragraphs` (read-only) project
 * with `projectDiagramNodeTextNeutral` from `ooxml-core/diagram`.
 */
export type SmartArtNode = DiagramHostNode;

/** Package part names of a SmartArt graphic's diagram parts, as read. */
export interface SmartArtParts {
	data?: string;
	layout?: string;
	quickStyle?: string;
	colors?: string;
	/** The cached drawing (`dsp:drawing`), when the data model names one. */
	drawing?: string;
}

/**
 * Definition XML a save writes for an inserted diagram (all three) or after Change Layout (the
 * layout), from `ooxml-core/diagram/builtin`.
 */
export interface SmartArtDefinitions {
	layout?: string;
	colors?: string;
	quickStyle?: string;
}

/**
 * A SmartArt graphic (`xdr:graphicFrame` with the DiagramML graphic). Drawn from the drawing the
 * producing application cached (`dsp:drawing`), or with an approximate layout when there is none;
 * Office's layout is not computed here. Unedited, the frame XML and every diagram part are kept
 * verbatim on save (only the anchor position is written from the model). Edited (`edited`, see
 * `edit/smart-art.ts`), the data part is rewritten and the cached drawing dropped, because Excel
 * lays an edited diagram out again (docs/shared/agnostic-core-plan.md); inserted (`inserted`), new parts
 * are written.
 */
export interface SmartArtObject {
	cacheGenerated?: true;
	layoutSource?: DiagramLayoutSource;
	kind: 'smartArt';
	anchor: DrawingAnchor;
	/** Hidden in the Selection Pane (`xdr:cNvPr/@hidden`; kept in `sourceXml` too). */
	hidden?: boolean;
	name?: string;
	/**
	 * The cached drawing, in EMU relative to the frame: what `<office-ui-smartart>` (`ooxml-ui`)
	 * takes as `drawing`. Absent when the file has none or an edit dropped it: draw the nodes with
	 * `approximateDiagramDrawingFromNodes` (`ooxml-core/diagram`).
	 */
	diagram?: DiagramDrawing;
	/** Content nodes of the data model, in tree order. */
	nodes: SmartArtNode[];
	/** `dgm:layoutDef/@uniqueId` (`urn:microsoft.com/office/officeart/2005/8/layout/default`). */
	layoutId?: string;
	/** Category of the layout (`list`, `process`...), for the approximate drawing. */
	layoutFamily?: DiagramLayoutType;
	/** `dgm:colorsDef/@uniqueId` and `dgm:styleDef/@uniqueId`. */
	colorsId?: string;
	quickStyleId?: string;
	/** The diagram parts as read; absent for an inserted diagram. */
	parts?: SmartArtParts;
	/** The nodes or layout changed since loading: the save rewrites the data part. */
	edited?: true;
	/** Created by Insert SmartArt: the save writes its parts from `nodes` and `definitions`. */
	inserted?: true;
	/** Definitions the save writes (inserted diagram, Change Layout). */
	definitions?: SmartArtDefinitions;
	/** What is and is not shown, for the UI to display honestly. */
	notice: string;
	/** Problems met reading the diagram parts; empty when everything resolved. */
	issues: DiagramIssue[];
	/** The anchor element's XML as read, written back (re-anchored) on save; empty when inserted. */
	sourceXml: string;
}

export type DrawingObject =
	| ImageObject
	| Model3DObject
	| EmbeddedDocumentObject
	| ChartObject
	| SmartArtObject
	| SlicerFrameObject
	| FormControlObject
	| InkObject
	| UnsupportedDrawingObject;

/** `sheetView/@view`: absent means Normal. */
export type SheetViewMode = 'pageLayout' | 'pageBreakPreview';
/** A sheet view: Normal, or one of the modes. */
export type SheetViewKey = 'normal' | SheetViewMode;

/** A sheet's view in another workbook window: a `sheetView` after the first. */
export interface SheetWindowView {
	/** Index of the window's `workbookView` in the workbook's `bookViews`. */
	workbookViewId: number;
	view: SheetView;
	/** The sheet is the selected tab of that window. */
	tabSelected?: true;
	/** The element as read; written unchanged while `view` still matches it. */
	sourceXml?: string;
}

/** Criteria for a range or table in a named sheet view. */
export interface SheetViewFilter {
	id: string;
	tableId?: number;
	range?: CellRange;
	columns: AutoFilterColumn[];
	/** Value sorts relative to the owning filter, independent of Default's physical order. */
	sort?: {
		caseSensitive?: boolean;
		levels: { offset: number; descending?: boolean; customList?: string }[];
	};
}

export interface SheetViewOrder {
	/** Header excluded. Each displayed row maps to its absolute row in Default. */
	range: CellRange;
	sourceRows: number[];
}

export interface NamedSheetView {
	id: string;
	name: string;
	/** Absent for preserved sorts and filters the editor cannot reproduce. */
	filters?: SheetViewFilter[];
	sourceXml?: string;
}

export interface SheetView {
	/** Page Layout or Page Break Preview (`view`); absent is Normal view. */
	mode?: SheetViewMode | undefined;
	showGridLines: boolean;
	showHeaders: boolean;
	showZeros: boolean;
	rightToLeft: boolean;
	/** Percent, of the view shown now (`zoomScale`). */
	zoom: number;
	/**
	 * Percent of the views not shown now (`zoomScaleNormal`, `zoomScalePageLayoutView`,
	 * `zoomScaleSheetLayoutView`), so switching views restores each view's own zoom as Excel does.
	 * The shown view's entry is absent: `zoom` is it.
	 */
	otherZooms?: Partial<Record<SheetViewKey, number>>;
	freeze?: FreezePane;
	/** A split window; never set together with `freeze`. */
	split?: SplitPane;
	/** Top-left visible cell of the scrollable (bottom-right) pane. */
	topLeft?: CellAddress;
	selection?: { active: CellAddress; ranges: CellRange[] };
	/** Show formula text instead of results (`showFormulas`, Ctrl+`). */
	showFormulas?: boolean;
}

/** Print options (`<printOptions>`). */
export interface PrintOptions {
	/** Print gridlines. */
	gridLines?: boolean;
	/** Print row and column headings. */
	headings?: boolean;
	horizontalCentered?: boolean;
	verticalCentered?: boolean;
}

export interface PageSetup {
	/** How cell errors appear on printed output. This does not change cell values. */
	errors?: 'displayed' | 'blank' | 'dash' | 'NA';
	/** Legacy cell notes: where they appear when printing. */
	cellComments?: 'none' | 'asDisplayed' | 'atEnd';
	firstPageNumber?: number;
	pageOrder?: 'downThenOver' | 'overThenDown';
	orientation?: 'portrait' | 'landscape';
	paperSize?: number;
	scale?: number;
	fitToWidth?: number;
	fitToHeight?: number;
	margins?: {
		left: number;
		right: number;
		top: number;
		bottom: number;
		header: number;
		footer: number;
	};
	printArea?: CellRange;
	/** Odd-page (or every-page) header and footer. */
	header?: string;
	footer?: string;
	/** Even-page header and footer, used when `differentOddEven` is set. */
	evenHeader?: string;
	evenFooter?: string;
	/** First-page header and footer, used when `differentFirst` is set. */
	firstHeader?: string;
	firstFooter?: string;
	differentFirst?: boolean;
	differentOddEven?: boolean;
	/** Absent means the Excel default (on); kept as read. */
	scaleWithDoc?: boolean;
	alignWithMargins?: boolean;
}

/** A picture of a header or footer (`&G`), from the VML drawing `legacyDrawingHF`. */
export interface HeaderFooterImage {
	/** Package part of the image (`xl/media/image1.png`). */
	partName: string;
	contentType: string;
	/** Size of the shape in points. */
	widthPt: number;
	heightPt: number;
	title?: string;
}

/** `<sheetFormatPr>` attributes besides the default row height and column width. */
export interface SheetFormat {
	/** Rows are hidden unless written (`zeroHeight`). */
	zeroHeight?: boolean;
	baseColWidth?: number;
	customHeight?: boolean;
	thickTop?: boolean;
	thickBottom?: boolean;
}

/**
 * An ECMA-376 agile password hash: digest name, base64 salt and hash, and the number of extra
 * rounds (absent when the file omits `spinCount`, so a round trip does not invent one).
 */
export interface ModernPasswordHash {
	algorithmName: string;
	hashValue: string;
	saltValue: string;
	spinCount?: number;
}

export interface SheetProtection {
	sheet: boolean;
	/** Legacy password hash (`password` attribute), kept for round trip. */
	passwordHash?: string;
	/**
	 * Excel 2013+ password hash (`algorithmName`, `hashValue`, `saltValue`, `spinCount`), which
	 * Excel writes instead of (or as well as) the legacy one. `verifySheetPassword` checks it
	 * synchronously for SHA-1, SHA-256, SHA-384 and SHA-512; the writer emits it only from here.
	 */
	modernHash?: ModernPasswordHash;
	/** Actions still allowed (`formatCells`, `insertRows`, `sort`, `autoFilter`, ...). */
	allow?: string[];
}

export type SheetState = 'visible' | 'hidden' | 'veryHidden';

export interface Worksheet {
	name: string;
	/** Placeholder for a non-worksheet part whose contents the writer carries from the source. */
	carriedSheet?: 'macro' | 'other';
	/** Known non-grid tab. Unknown or missing parts remain opaque. */
	carriedKind?: 'chart' | 'dialog' | 'macro' | 'intlMacro';
	/** VBA document module identity, independent of the visible tab name and position. */
	codeName?: string;
	/** `sheetId` from workbook.xml; unique and stable within the workbook. */
	sheetId: number;
	/** Structural edits since this worksheet's source package was loaded.
	 * Chartsheets and other verbatim dependencies still refer to these original coordinates. */
	sourceShifts?: import('./write/carried-refs').CarriedShift[];
	state: SheetState;
	/** Cells keyed by row index, then column index (both zero-based). */
	rows: Map<number, Map<number, Cell>>;
	rowInfo: Map<number, RowInfo>;
	columns: ColumnInfo[];
	/** Points. */
	defaultRowHeight: number;
	/** Characters; absent means the Excel default (8.43 plus padding). */
	defaultColWidth?: number;
	/** Other `sheetFormatPr` attributes; absent for new sheets. */
	format?: SheetFormat;
	merges: CellRange[];
	/** The view of the first workbook window (`workbookViewId="0"`), the one the editor shows. */
	view: SheetView;
	/**
	 * The sheet's views in further workbook windows (New Window in Excel), in file order. They are
	 * kept and written back; the editor shows one window.
	 */
	windowViews?: SheetWindowView[];
	namedSheetViews?: NamedSheetView[];
	namedViewsChanged?: boolean;
	/** Personal filter state is projected back to Default for file saves. */
	activeNamedView?: { id: string; defaults: SheetViewFilter[]; orders?: SheetViewOrder[] };
	hyperlinks: Hyperlink[];
	comments: Comment[];
	/** Threaded-comments container attributes and extensions, without its message elements. */
	threadedCommentsXml?: string;
	conditionalFormats: ConditionalFormat[];
	dataValidations: DataValidation[];
	tables: Table[];
	drawings: DrawingObject[];
	/** Supported worksheet PivotTables; unsupported imported parts stay in the source package. */
	pivotTables?: import('./model-pivots').PivotTable[];
	/** Local OpenDocument report definitions, including layouts kept read-only. */
	odsReports?: import('./model-pivots').OpenDocumentReport[];
	/** Source PivotTables whose cached outputs are visible but not editable. */
	carriedPivots?: { part: string; location: CellRange; pageRows: number }[];
	/** What-if data tables (`{=TABLE()}`); their result cells hold plain values. */
	dataTables?: import('./model-whatif').DataTable[];
	/** Error Checking rules the user turned off for ranges (ignoredErrors). */
	ignoredErrors?: IgnoredError[];
	/** Scenario Manager scenarios. */
	scenarios?: import('./model-whatif').ScenarioSet;
	autoFilter?: AutoFilter;
	/** The saved sort of the sheet (outside a filter or table). */
	sortState?: import('./model-sort').SortState;
	pageSetup?: PageSetup;
	/**
	 * Header and footer pictures by their VML id (`LH`, `CH`, `RH`, `LF`... with `FIRST` or `EVEN`
	 * for those pages), read for display; the VML part itself is kept verbatim.
	 */
	headerFooterImages?: Record<string, HeaderFooterImage>;
	/** Tiled worksheet background image, excluded from printing. */
	backgroundPicture?: Pick<ImageObject, 'partName' | 'contentType'>;
	/** Custom views of this sheet (`customSheetViews`); see {@link Workbook.customViews}. */
	customViews?: CustomSheetView[];
	/** Print options; absent means none set. */
	printOptions?: PrintOptions;
	protection?: SheetProtection;
	tabColor?: Color;
	/**
	 * Worksheet XML elements the model does not represent, keyed by local name and kept verbatim
	 * so a save writes them back in schema order (`printOptions`, `rowBreaks`, `extLst`, ...).
	 */
	preserved: Map<string, string[]>;
	/** Package part the sheet was read from, reused on save. */
	partName?: string;
}

export interface DefinedName {
	name: string;
	/** The reference or formula, without a leading `=`. */
	formula: string;
	/** Zero-based sheet index for a sheet-scoped name. */
	localSheet?: number;
	hidden?: boolean;
	comment?: string;
	/**
	 * Attributes of the name the model does not interpret (`function`, `vbProcedure`, `xlm`,
	 * `customMenu`, `description`, `help`, `statusBar`, `shortcutKey`, `functionGroupId`,
	 * `publishToServer`, `workbookParameter`), kept so a macro or function name saves unchanged.
	 */
	extra?: Record<string, string>;
}

/** The workbook theme's colour palette and fonts, resolved for rendering. */
export interface ThemePalette extends ChartThemePalette {
	formatScheme?: ThemeFormatScheme;
	/** System color names and their resolved RGB at load time, indexed by theme slot. */
	systemColors?: Readonly<Record<number, { name: string; rgb: string }>>;
}

/**
 * Document properties: every core (`docProps/core.xml`) and extended (`docProps/app.xml`) field
 * of the shared OPC model, plus custom properties. On save, `headingPairs` and `titlesOfParts`
 * are refreshed from the sheet names; app.xml elements the model does not know are kept.
 */
export interface WorkbookProperties extends CoreProperties, AppProperties {
	/**
	 * `docProps/custom.xml`. Absent: the source part (if any) is saved unchanged; present (even
	 * empty) it replaces the part, and an empty list removes it.
	 */
	custom?: CustomProperty[];
}

/** The ignoredError flags: which Error Checking rule is off for a range (evalError is error values). */
export const IGNORED_ERROR_FLAGS = [
	'evalError',
	'twoDigitTextYear',
	'numberStoredAsText',
	'formula',
	'formulaRange',
	'unlockedFormula',
	'emptyCellReference',
	'listDataValidation',
	'calculatedColumn',
] as const;
export type IgnoredErrorFlag = (typeof IGNORED_ERROR_FLAGS)[number];

export interface IgnoredError {
	ranges: CellRange[];
	flags: IgnoredErrorFlag[];
}

export type ReferenceStyle = 'A1' | 'R1C1';

export interface Workbook {
	/** The workbook document module name from workbookPr. */
	codeName?: string;
	/** Cached rich data indexed by worksheet value metadata. */
	richValues?: import('./rich-values').RichValueStore;
	sheets: Worksheet[];
	/** Resolved cell formats; index 0 is the default. */
	styles: CellStyle[];
	customTableStyles?: ReadonlyMap<string, readonly TableStyleElement[]>;
	/** Named cell styles (`Normal`, `Good`, `Heading 1`, ...) available for the styles gallery. */
	namedStyles: { name: string; style: CellStyle; builtinId?: number }[];
	definedNames: DefinedName[];
	theme: ThemePalette;
	/** Zero-based index of the sheet shown first. */
	activeSheet: number;
	/** Dates count from 1904-01-01 instead of 1900-01-01. */
	date1904: boolean;
	properties: WorkbookProperties;
	/**
	 * `oleSize ref`: the range shown when the workbook is embedded as an OLE object (in Visio or
	 * Word). A chart-only object sets it to the chart's cells so only the chart is visible.
	 */
	oleSize?: string;
	/**
	 * Custom views (`customWorkbookViews`). Replaced, never mutated, by the edits so history can
	 * restore them; absent when the file has none.
	 */
	customViews?: CustomWorkbookView[];
	/** Recalculate formulas when the file opens (`calcPr fullCalcOnLoad`). */
	fullCalcOnLoad?: boolean;
	/**
	 * Cached formula results may not match the cells: an edit was applied without recalculating
	 * (recalculation off, or manual calculation with pending changes). Cleared by the next full
	 * recalculation. The save then writes `calcPr fullCalcOnLoad="1"`, as it does for a formula
	 * with no cached result.
	 */
	valuesStale?: boolean;
	/** Workbook structure protection (no adding, deleting or renaming sheets). */
	structureLocked?: boolean;
	/** Legacy 16-bit hash of the structure protection password (`workbookPassword`, hex). */
	workbookPasswordHash?: string;
	/**
	 * Excel 2013+ structure protection hash (`workbookAlgorithmName`, `workbookHashValue`,
	 * `workbookSaltValue`, `workbookSpinCount`), which Excel writes instead of the legacy one.
	 */
	workbookModernHash?: ModernPasswordHash;
	/** Calculation mode (`calcPr calcMode`); absent means automatic. */
	calcMode?: 'auto' | 'manual';
	/** Reference style for viewing and editing (`calcPr refMode`); the default is A1. */
	refMode?: ReferenceStyle;
	/**
	 * Iterative calculation (`calcPr iterate`, `iterateCount`, `iterateDelta`). Present when
	 * enabled: a circular reference is then recalculated up to `count` times, stopping once no cell
	 * in it changes by more than `delta`, instead of being reported and left at 0.
	 */
	iterate?: { count: number; delta: number };
	/**
	 * The package the workbook was loaded from, kept so parts the model does not represent
	 * (charts' full detail, VBA, pivot caches, custom XML) survive a save. Absent for new workbooks.
	 */
	source?: SourcePackage;
	/** Where the workbook came from, for honest reporting in the UI. */
	format: 'xlsx' | 'xlsm' | 'xltx' | 'xltm' | 'xlam' | 'xls' | 'xlsb' | 'csv' | 'ods' | 'new';
	/** BIFF8 ADDIN marker in the original workbook stream. Independent of VBA trust. */
	legacyAddin?: boolean;
	/** A native Excel 97-2003 copy can accept edits to the original VBA project. */
	legacyVbaCopy?: true;
	/** Things the loader read but could not model, surfaced to the user. */
	warnings: string[];
	/**
	 * The VBA project the package carries (read-only; set when the package has macros). The
	 * project is kept on save, never run; `workbookVbaProject` gives its bytes and
	 * `saveXlsx(workbook, { vbaProject })` replaces, adds or removes it.
	 */
	vba?: import('../opc/vba-part').VbaDescriptor;
	/** The source package owns custom Ribbon XML, independently of a VBA project. */
	hasCustomRibbon?: true;
	/** Converting to SpreadsheetML could not preserve every macro binding or signature. */
	requiresMacroCopy?: boolean;
	/** The ODS package contains a Basic catalog. Its entries still require validation and selection. */
	hasBasicCatalog?: true;
	/**
	 * The verified state of the digital signatures, set when the package is signed. `saveXlsx`
	 * never writes them: a regenerated package invalidates them.
	 */
	signatures?: SignatureSummary;
	/** Slicers and timelines (caches, widgets); their frames are drawing objects of the sheets. */
	slicers?: SlicerBook;
	/**
	 * External workbook links as edited in this session (Data > Edit Links). Absent until the first
	 * edit: the links are then read from the source package.
	 */
	dataLinks?: import('./model-links').DataLinks;
	/**
	 * The external links read from the package (their cached values answer `[n]Sheet!A1`). Plain
	 * data, so a clone keeps them; Data > Edit Links replaces it through `dataLinks`.
	 */
	externalLinks?: import('./model-links').ExternalLink[];
	/** Data connections as edited in this session (Queries & Connections); absent until edited. */
	dataConnections?: import('./model-links').DataConnections;
}

/** Raw parts of the loaded package, keyed by part name (no leading slash). */
export interface SourcePackage {
	parts: Map<string, Uint8Array>;
	/** Identities used by pivot caches that must be copied verbatim. */
	preservedSlicerCacheIds?: number[];
	/** Indexed source ZIP archive for verbatim raw passthrough on save (absent on ZIP64 fallback). */
	archive?: import('../opc/index').ZipArchiveIndex;
}

export type {
	AppProperties,
	CoreProperties,
	CustomProperty,
	CustomPropertyType,
	HeadingPair,
} from '../opc/properties/types';
export type * from './model-sparklines';
export type * from './model-filter';
export type * from './model-sort';
export type * from './model-pivots';
export type * from './model-slicers';
export type * from './model-whatif';
export type * from './model-links';
export type * from './model-shapes';
export type * from './model-custom-views';
