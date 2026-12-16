// The colour schemes and style intensities of the SmartArt Design galleries, apart from the rest of
// the catalogue (`catalogue.ts` re-exports them), so the format edits that read them do not bring
// the native gallery definitions into every bundle that edits a diagram.
import type { DiagramColorScheme, DiagramStyleIntensity } from './types';

/** A colour scheme of the SmartArt Design > Change Colors gallery. */
export interface DiagramColorEntry {
	id: DiagramColorScheme;
	section: 'colorful' | 'accent1' | 'accent2';
	/** PowerPoint's gallery name. */
	name: string;
	/** Theme accents the scheme fills nodes with, in cycle order. */
	accents: ReadonlyArray<'accent1' | 'accent2' | 'accent3' | 'accent4' | 'accent5' | 'accent6'>;
}

export const DIAGRAM_COLOR_SECTIONS: ReadonlyArray<{
	id: DiagramColorEntry['section'];
	title: string;
}> = [
	{ id: 'colorful', title: 'Colorful' },
	{ id: 'accent1', title: 'Accent 1' },
	{ id: 'accent2', title: 'Accent 2' },
];

export const DIAGRAM_COLOR_ENTRIES: readonly DiagramColorEntry[] = [
	{
		id: 'colorful1',
		section: 'colorful',
		name: 'Colorful - Accent Colors',
		accents: ['accent1', 'accent2', 'accent3'],
	},
	{
		id: 'colorful2',
		section: 'colorful',
		name: 'Colorful Range - Accent Colors 2 to 3',
		accents: ['accent2', 'accent3', 'accent4'],
	},
	{
		id: 'colorful3',
		section: 'colorful',
		name: 'Colorful Range - Accent Colors 3 to 4',
		accents: ['accent3', 'accent4', 'accent5'],
	},
	{
		id: 'monochromatic1',
		section: 'accent1',
		name: 'Colored Fill - Accent 1',
		accents: ['accent1'],
	},
	{
		id: 'monochromatic2',
		section: 'accent2',
		name: 'Colored Fill - Accent 2',
		accents: ['accent2'],
	},
];

/** `{{from}}`/`{{to}}` of a "Colorful Range" name, or `{{accent}}` of a "Colored Fill" one. */
export function diagramColorLabelParams(
	entry: DiagramColorEntry,
): Record<string, number> | undefined {
	const match = /(\d) to (\d)$/u.exec(entry.name) ?? /Accent (\d)$/u.exec(entry.name);
	if (!match) return undefined;
	return match[2] ? { from: Number(match[1]), to: Number(match[2]) } : { accent: Number(match[1]) };
}

/** A style intensity of the SmartArt Styles gallery, named after its PowerPoint entry. */
export interface DiagramStyleEntry {
	id: DiagramStyleIntensity;
	name: string;
}

export const DIAGRAM_STYLE_ENTRIES: readonly DiagramStyleEntry[] = [
	{ id: 'flat', name: 'Simple Fill' },
	{ id: 'moderate', name: 'Moderate Effect' },
	{ id: 'intense', name: 'Intense Effect' },
];
