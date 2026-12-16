// The SmartArt gallery catalogue every product's Insert SmartArt dialog and SmartArt Design
// galleries share: the insertable layout presets by category, the colour schemes with the theme
// accents they fill nodes with, and the style intensities. Pure data with English names; a
// product translates the names with its own dictionary. Moved out of the PowerPoint UI
// (`src/ui/src/pptx/render/smart-art-presets.ts` and
// `render/ribbon-galleries/smartart-gallery-patch.ts`).
import type { DiagramColorScheme, DiagramLayoutType, DiagramStyleIntensity } from './types';
import type { DiagramLayoutPreset } from './model/data';
import { DIAGRAM_NATIVE_COLOR_ENTRIES, DIAGRAM_NATIVE_STYLE_ENTRIES } from './catalogue-native';
import type { DiagramNativeColorEntry, DiagramNativeStyleEntry } from './catalogue-native-types';

/** The categories of the Insert SmartArt dialog, in display order. */
export type DiagramInsertCategory = 'list' | 'process' | 'cycle' | 'hierarchy' | 'relationship';

export interface DiagramInsertCategoryEntry {
	id: DiagramInsertCategory;
	/** English name. */
	label: string;
	/** English description of what the category's layouts are for. */
	description: string;
}

export const DIAGRAM_INSERT_CATEGORIES: readonly DiagramInsertCategoryEntry[] = [
	{
		id: 'list',
		label: 'List',
		description: 'Show non-sequential or grouped blocks of information.',
	},
	{
		id: 'process',
		label: 'Process',
		description: 'Show a progression, a timeline or the sequential steps of a task.',
	},
	{
		id: 'cycle',
		label: 'Cycle',
		description: 'Show a continual process or parts around a centre.',
	},
	{
		id: 'hierarchy',
		label: 'Hierarchy',
		description: 'Show hierarchical relationships, such as an organisation chart.',
	},
	{
		id: 'relationship',
		label: 'Relationship',
		description: 'Show connections, overlaps, proportions or containment between ideas.',
	},
];

/** One insertable layout of the Insert SmartArt dialog. */
export interface DiagramInsertPreset {
	/** The layout the preset inserts. */
	layout: DiagramLayoutPreset;
	/** English name. */
	label: string;
	category: DiagramInsertCategory;
	/** The node texts a new diagram starts with. */
	defaultItems: string[];
	/** The family a gallery tile draws for the preset. */
	family: DiagramLayoutType;
}

type PresetRow = [
	DiagramLayoutPreset,
	string,
	DiagramInsertCategory,
	DiagramLayoutType,
	readonly string[],
];

// prettier-ignore
const PRESET_ROWS: readonly PresetRow[] = [
	['basicBlockList', 'Basic Block List', 'list', 'list', ['Item 1', 'Item 2', 'Item 3']],
	['stackedList', 'Stacked List', 'list', 'list', ['Item 1', 'Item 2', 'Item 3']],
	['horizontalBulletList', 'Horizontal Bullet List', 'list', 'list', ['Topic 1', 'Topic 2', 'Topic 3']],
	['tableList', 'Table List', 'list', 'matrix', ['Row 1', 'Row 2', 'Row 3']],
	['basicChevronProcess', 'Chevron Process', 'process', 'chevron', ['Step 1', 'Step 2', 'Step 3']],
	['segmentedProcess', 'Segmented Process', 'process', 'process', ['Phase 1', 'Phase 2', 'Phase 3']],
	['continuousBlockProcess', 'Continuous Block Process', 'process', 'process', ['Start', 'Middle', 'End']],
	['upwardArrow', 'Upward Arrow', 'process', 'process', ['Stage 1', 'Stage 2', 'Stage 3']],
	['basicCycle', 'Basic Cycle', 'cycle', 'cycle', ['Phase 1', 'Phase 2', 'Phase 3', 'Phase 4']],
	['basicRadial', 'Basic Radial', 'cycle', 'cycle', ['Center', 'Spoke 1', 'Spoke 2', 'Spoke 3']],
	['basicPie', 'Basic Pie', 'cycle', 'target', ['Segment 1', 'Segment 2', 'Segment 3']],
	['convergingRadial', 'Converging Radial', 'cycle', 'cycle', ['Goal', 'Input 1', 'Input 2', 'Input 3']],
	['hierarchy', 'Hierarchy', 'hierarchy', 'hierarchy', ['Manager', 'Lead A', 'Lead B']],
	['basicVenn', 'Basic Venn', 'relationship', 'venn', ['Set A', 'Set B', 'Set C']],
	['linearVenn', 'Linear Venn', 'relationship', 'relationship', ['Group 1', 'Group 2', 'Group 3']],
	['alternatingHexagons', 'Alternating Hexagons', 'relationship', 'process', ['Hex 1', 'Hex 2', 'Hex 3']],
	['trapezoidList', 'Trapezoid List', 'relationship', 'funnel', ['Level 1', 'Level 2', 'Level 3']],
	['pictureAccentList', 'Picture Accent List', 'list', 'list', ['Feature 1', 'Feature 2', 'Feature 3']],
	['verticalBlockList', 'Vertical Block List', 'list', 'list', ['Block 1', 'Block 2', 'Block 3']],
	['groupedList', 'Grouped List', 'list', 'matrix', ['Item A', 'Item B', 'Item C', 'Item D']],
	['horizontalPictureList', 'Horizontal Picture List', 'list', 'process', ['Photo 1', 'Photo 2', 'Photo 3']],
	['verticalChevronList', 'Vertical Chevron List', 'list', 'chevron', ['Priority 1', 'Priority 2', 'Priority 3']],
	['pyramidList', 'Pyramid List', 'list', 'pyramid', ['Level 1', 'Level 2', 'Level 3']],
	['stepDownProcess', 'Step Down Process', 'process', 'bending', ['Step 1', 'Step 2', 'Step 3']],
	['alternatingFlow', 'Alternating Flow', 'process', 'process', ['Stage 1', 'Stage 2', 'Stage 3', 'Stage 4']],
	['descendingProcess', 'Descending Process', 'process', 'process', ['Top', 'Middle', 'Bottom']],
	['accentProcess', 'Accent Process', 'process', 'process', ['Phase 1', 'Phase 2', 'Phase 3']],
	['basicTimeline', 'Basic Timeline', 'process', 'timeline', ['2021', '2022', '2023']],
	['bendingProcess', 'Bending Process', 'process', 'bending', ['Step 1', 'Step 2', 'Step 3', 'Step 4']],
	['basicTarget', 'Basic Target', 'relationship', 'target', ['Outer', 'Middle', 'Inner']],
	['interlockingGears', 'Interlocking Gears', 'relationship', 'gear', ['Gear 1', 'Gear 2', 'Gear 3']],
	['basicMatrix', 'Basic Matrix', 'relationship', 'matrix', ['Quadrant 1', 'Quadrant 2', 'Quadrant 3', 'Quadrant 4']],
	['basicPyramid', 'Basic Pyramid', 'relationship', 'pyramid', ['Top', 'Middle', 'Base']],
	['invertedPyramid', 'Inverted Pyramid', 'relationship', 'funnel', ['Wide', 'Narrower', 'Tip']],
	['basicFunnel', 'Basic Funnel', 'relationship', 'funnel', ['Input 1', 'Input 2', 'Input 3', 'Result']],
];

/** Every insertable preset, in the order the dialog lists them within a category. */
export const DIAGRAM_INSERT_PRESETS: readonly DiagramInsertPreset[] = PRESET_ROWS.map(
	([layout, label, category, family, items]) => ({
		layout,
		label,
		category,
		family,
		defaultItems: [...items],
	}),
);

export * from './catalogue-schemes';

export { DIAGRAM_NATIVE_COLOR_ENTRIES, DIAGRAM_NATIVE_STYLE_ENTRIES };
export type { DiagramNativeColorEntry, DiagramNativeStyleEntry };

/** The sections of the full Change Colors gallery, keyed by the definitions' Office category. */
export const DIAGRAM_NATIVE_COLOR_SECTIONS: ReadonlyArray<{ id: string; title: string }> = [
	{ id: 'mainScheme', title: 'Primary Theme Colors' },
	{ id: 'colorful', title: 'Colorful' },
	...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `accent${n}`, title: `Accent ${n}` })),
];

/** The sections of the full SmartArt Styles gallery. */
export const DIAGRAM_NATIVE_STYLE_SECTIONS: ReadonlyArray<{ id: string; title: string }> = [
	{ id: 'simple', title: 'Best Match for Document' },
	{ id: '3D', title: '3-D' },
];

const byId = <T extends { id: string; uniqueId: string }>(
	entries: readonly T[],
	id: string | undefined,
): T | undefined =>
	id === undefined
		? undefined
		: entries.find((entry) => entry.uniqueId === id || entry.id === id.split('/').at(-1));

/** The built-in colour entry of a short id or `uniqueId` (an applied `colorsId`). */
export const findDiagramNativeColor = (id: string | undefined) =>
	byId(DIAGRAM_NATIVE_COLOR_ENTRIES, id);

/** The built-in quick-style entry of a short id or `uniqueId` (an applied `quickStyleId`). */
export const findDiagramNativeStyle = (id: string | undefined) =>
	byId(DIAGRAM_NATIVE_STYLE_ENTRIES, id);

/** The built-in definitions the model's colour schemes and style intensities are named after. */
export const DIAGRAM_NATIVE_COLOR_FOR_SCHEME: Readonly<Record<DiagramColorScheme, string>> = {
	colorful1: 'colorful1',
	colorful2: 'colorful2',
	colorful3: 'colorful3',
	monochromatic1: 'accent1_2',
	monochromatic2: 'accent2_2',
};
export const DIAGRAM_NATIVE_STYLE_FOR_INTENSITY: Readonly<Record<DiagramStyleIntensity, string>> = {
	flat: 'simple1',
	moderate: 'simple4',
	intense: 'simple5',
};

/**
 * The built-in entry a diagram's applied id stands for: a built-in `uniqueId`, or an id this
 * package wrote for a model scheme or intensity (`urn:ooxml-core/colors/colorful2`).
 */
export function appliedDiagramNativeId(
	kind: 'colors' | 'style',
	id: string | undefined,
): string | undefined {
	const last = id?.split('/').at(-1);
	if (!last) return undefined;
	if (kind === 'colors')
		return (
			findDiagramNativeColor(id)?.id ??
			(DIAGRAM_NATIVE_COLOR_FOR_SCHEME as Record<string, string>)[last]
		);
	return (
		findDiagramNativeStyle(id)?.id ??
		(DIAGRAM_NATIVE_STYLE_FOR_INTENSITY as Record<string, string>)[last]
	);
}

/** PowerPoint's gallery order for the built-in layouts' categories, with English headings. */
export const DIAGRAM_NAMED_LAYOUT_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
	['list', 'List'],
	['process', 'Process'],
	['cycle', 'Cycle'],
	['hierarchy', 'Hierarchy'],
	['relationship', 'Relationship'],
	['matrix', 'Matrix'],
	['pyramid', 'Pyramid'],
	['picture', 'Picture'],
	['timeline', 'Timeline'],
	['textcard', 'Text Card'],
	['meettheteam', 'Meet the Team'],
];
