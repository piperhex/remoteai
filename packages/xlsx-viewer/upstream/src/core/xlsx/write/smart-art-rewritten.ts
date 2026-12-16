// Which SmartArt a save rewrites, without the writers (`smart-art.ts`, loaded with the SmartArt
// engine): a workbook whose SmartArt is unedited carries its parts verbatim.
import type { DrawingObject, SmartArtObject, Workbook } from '../model';

/** Whether the save writes this SmartArt's parts (edited or inserted) instead of carrying them. */
export const isRewrittenSmartArt = (object: DrawingObject): object is SmartArtObject =>
	object.kind === 'smartArt' && Boolean(object.edited || object.inserted);

/**
 * Package part names of the cached drawings edited diagrams drop. The drawing writer neither keeps
 * nor carries a relationship to one of them, unless an unedited diagram still uses it.
 */
export function droppedSmartArtDrawings(objects: readonly DrawingObject[]): Set<string> {
	const dropped = new Set<string>();
	const kept = new Set<string>();
	for (const object of objects) {
		if (object.kind !== 'smartArt' || !object.parts?.drawing) continue;
		(object.edited ? dropped : kept).add(object.parts.drawing);
	}
	for (const part of kept) dropped.delete(part);
	return dropped;
}

/** Whether saving `workbook` writes SmartArt parts (an edited or inserted diagram). */
export const workbookRewritesSmartArt = (workbook: Workbook): boolean =>
	workbook.sheets.some((sheet) => sheet.drawings.some(isRewrittenSmartArt));
