// The whole-pixel advances Excel measures wrapped text with, on screen and on the printer (#752).
//
// The table (`hinted-advances.generated.ts`, about 18 KiB gzipped) and its reader
// (`hinted-faces.ts`) are loaded on demand: the PDF export waits for them, an edit session asks
// for them when its workbook wraps text, and the first wrap rule that finds them missing asks for
// them too. Until they arrive the rules measure with the font's own advances scaled to the pixel
// em.
import type { Workbook } from '../model';
import type { Device, HintedFace } from './hinted-faces';

export type { Device, HintedFace } from './hinted-faces';

let reader: typeof import('./hinted-faces') | undefined;
let loading: Promise<void> | undefined;

/**
 * Whether any cell format of `workbook` wraps its text (as `cellView` decides it), so that its
 * rows need the measured advances.
 */
export const workbookWrapsText = (workbook: Workbook): boolean =>
	workbook.styles.some(
		({ alignment: a }) =>
			a?.wrapText === true || a?.horizontal === 'justify' || a?.horizontal === 'distributed',
	);

/** Loads Excel's measured advances, once; resolves when the wrap rules use them. */
export function loadHintedAdvances(): Promise<void> {
	loading ??= import('./hinted-faces').then(
		(module) => {
			reader = module;
		},
		() => {
			// Offline or in a host that cannot load the chunk: keep the scaled advances.
			loading = undefined;
		},
	);
	return loading;
}

/**
 * The measured advances of `family` in the face of `bold` and `italic` at pixel em `em` on
 * `device`, or undefined when the table is not loaded or does not have the face.
 */
export const hintedFace = (
	family: string,
	bold: boolean,
	italic: boolean,
	em: number,
	device: Device,
): HintedFace | undefined => reader?.hintedFace(family, bold, italic, em, device);

/**
 * Excel's allowance for italic text, `floor(ascent / 5)` px, for a face without a measured
 * ascent: most text faces' ascents are about 0.9 em.
 */
export const fallbackSlant = (em: number): number => Math.floor(Math.round(em * 0.9) / 5);
