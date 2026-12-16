// Excel draws shapes, connectors, SmartArt and picture outlines with the preset shape geometry,
// which a workbook without them never downloads. `loadXlsx` loads it before it returns a workbook
// that holds one, the PDF export before it paints, and the editor before it inserts a shape; a
// shape met before it has loaded (a collaborator's insert) is drawn as its box, and
// `onXlsxGeometryEngine` tells the view to paint again. The published Excel entries import the
// kit statically (`xlsx-engine-inline` in tsup.config.ts), so there it is always registered.
import type { XlsxGeometryKit } from './geometry-kit';
import type { DrawingObject, Workbook } from './model';
import { engine } from './engine-registry';
import { geometryEngineState } from './engine-state';

export type { XlsxGeometryKit } from './geometry-kit';

const geometryEngine = engine(
	geometryEngineState,
	() => import('./geometry-kit').then(({ XLSX_GEOMETRY_KIT }) => XLSX_GEOMETRY_KIT),
	'The Excel shape geometry has not loaded (await loadXlsxGeometryEngine()).',
);

/** Loads the shape geometry once; a failed load is retried by the next call. */
export const loadXlsxGeometryEngine: () => Promise<void> = geometryEngine.load;

/** Calls `listener` once the shape geometry has loaded; returns the unsubscribe function. */
export const onXlsxGeometryEngine: (listener: () => void) => () => void = geometryEngine.on;

/** The shape geometry when it has loaded, else undefined (and the load is started). */
export const loadedXlsxGeometryKit: () => XlsxGeometryKit | undefined = geometryEngine.loaded;

/**
 * The shape geometry when it has loaded, else undefined; unlike `loadedXlsxGeometryKit`, it never
 * starts the load.
 */
export const currentXlsxGeometryKit = (): XlsxGeometryKit | undefined => geometryEngineState.kit;

/** Whether a sheet of `workbook` holds a shape, a SmartArt graphic or a shaped picture. */
export function workbookNeedsGeometry(workbook: Workbook): boolean {
	return workbook.sheets.some((sheet) => sheet.drawings.some(drawingNeedsGeometry));
}

/** Whether `drawing` is drawn with the shape geometry (a shape, SmartArt or a shaped picture). */
export const drawingNeedsGeometry = (drawing: DrawingObject): boolean =>
	drawing.kind === 'smartArt' ||
	(drawing.kind === 'unsupported' && drawing.shape !== undefined) ||
	(drawing.kind === 'image' && !!drawing.geometry && drawing.geometry !== 'rect');

/** Loads the shape geometry when `workbook` draws with it. */
export async function prepareXlsxGeometryEngine(workbook: Workbook): Promise<void> {
	if (!geometryEngineState.kit && workbookNeedsGeometry(workbook)) await geometryEngine.load();
}
