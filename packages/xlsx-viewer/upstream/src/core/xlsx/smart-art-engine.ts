// Excel edits and saves SmartArt with the shared diagram engine, which a workbook without an edited
// or inserted diagram never downloads: unedited diagrams are read by the light reader and saved
// verbatim. `saveXlsx` loads it before it writes a rewritten diagram, and the editor before it
// inserts or edits one. The published Excel entries import the kit statically
// (`xlsx-engine-inline` in tsup.config.ts), so there it is always registered.
import type { XlsxSmartArtKit } from './smart-art-kit';
import type { Workbook } from './model';
import { engine } from './engine-registry';
import { smartArtEngineState } from './engine-state';
import { workbookRewritesSmartArt } from './write/smart-art-rewritten';

export type { XlsxSmartArtKit } from './smart-art-kit';

const smartArtEngine = engine(
	smartArtEngineState,
	() => import('./smart-art-kit').then(({ XLSX_SMART_ART_KIT }) => XLSX_SMART_ART_KIT),
	'The Excel SmartArt engine has not loaded (await loadXlsxSmartArtEngine()).',
);

/** Loads the SmartArt engine (and the shape geometry) once; a failed load is retried. */
export const loadXlsxSmartArtEngine: () => Promise<void> = smartArtEngine.load;

/** The loaded SmartArt engine; a caller that edits or saves a diagram has loaded it. */
export const xlsxSmartArtKit: () => XlsxSmartArtKit = smartArtEngine.kit;

/** Loads the SmartArt engine when saving `workbook` rewrites a diagram. */
export async function prepareXlsxSmartArtEngine(workbook: Workbook): Promise<void> {
	if (!smartArtEngineState.kit && workbookRewritesSmartArt(workbook)) await smartArtEngine.load();
}
