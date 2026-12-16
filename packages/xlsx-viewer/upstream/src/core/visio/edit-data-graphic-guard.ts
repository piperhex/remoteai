import { editVsdxDataGraphics, type VisioSetDataGraphicEdit } from './edit-data-graphic';
import { readDataGraphicItems } from './edit-data-graphic-refresh';
import type { VisioEdit } from './edit-commands';
import { openEditablePackage } from './edit-package';
import { shapesOf } from './edit-master-add';
import type { VisioPackage } from './package';
import type { VisioPackageLimits } from './package-common';
import { visioXml } from './parts';
import { attribute } from './sheet';

const utf8 = new TextDecoder();

/** Conservative byte check: false guarantees no native data graphic exists in this page XML. */
export function bytesMayHaveDataGraphic(bytes: Uint8Array): boolean {
	if (bytes.length < 18) return false;
	// Non-UTF-8 (e.g. UTF-16 BOM or NUL-interleaved) falls back to full XML inspection.
	if (
		(bytes[0] === 0xfe && bytes[1] === 0xff) ||
		(bytes[0] === 0xff && bytes[1] === 0xfe) ||
		bytes[0] === 0 ||
		bytes[1] === 0
	)
		return true;
	const text = utf8.decode(bytes);
	return text.includes('visDGDisplayFormat') || text.includes('&#');
}

const STANDARD_NON_PAGE_XML =
	/^(\[Content_Types\]\.xml|docProps\/|visio\/(?:masters\/|theme\/|data\/|document\.xml$|windows\.xml$|comments\.xml$|pages\/pages\.xml$))/i;

/** A shape an edit acts on, and the shapes that carry its data graphic once the edit is done. */
interface Target {
	pageId: string;
	shapeId: string;
	keep: string[];
}

function targetsOf(edits: readonly VisioEdit[]): Target[] {
	const targets: Target[] = [];
	for (const edit of edits) {
		if (edit.type === 'resize-shape')
			targets.push({ pageId: edit.pageId, shapeId: edit.shapeId, keep: [edit.shapeId] });
		else if (edit.type === 'delete-shape')
			targets.push({ pageId: edit.pageId, shapeId: edit.shapeId, keep: [] });
		else if (edit.type === 'duplicate-shapes')
			for (const copy of edit.copies)
				targets.push({
					pageId: edit.pageId,
					shapeId: copy.shapeId,
					keep: [copy.shapeId, copy.newShapeId],
				});
	}
	return targets;
}

/**
 * Resizing, deleting or copying a shape that has a data graphic acts on the shape, not on the
 * callouts that follow it. The graphic is taken off the shape for the edit and written again
 * afterwards, laid out for the shape's new size, on the shape and on its copies.
 */
export async function stripDataGraphics(
	input: Uint8Array,
	edits: readonly VisioEdit[],
	limits: VisioPackageLimits,
	maxOutput: number,
	deadline: number,
	preopened?: VisioPackage,
): Promise<{ bytes: Uint8Array; restore: VisioSetDataGraphicEdit[] } | undefined> {
	const targets = targetsOf(edits);
	if (!targets.length) return undefined;
	if (preopened) {
		// Fast path: if no candidate page XML part contains `visDGDisplayFormat`, skip opening/parsing.
		let mayHave = false;
		for (const path of preopened.paths()) {
			if (!/\.xml$/i.test(path) || STANDARD_NON_PAGE_XML.test(path)) continue;
			if (bytesMayHaveDataGraphic(await preopened.readBytes(path))) {
				mayHave = true;
				break;
			}
		}
		if (!mayHave) return undefined;
	}
	const check = () => undefined;
	const { pkg, pages } = await openEditablePackage(input, limits, check);
	const strip: VisioSetDataGraphicEdit[] = [];
	const restore: VisioSetDataGraphicEdit[] = [];
	for (const target of targets) {
		const path = pages.get(target.pageId);
		if (
			!path ||
			strip.some((edit) => edit.pageId === target.pageId && edit.shapeId === target.shapeId)
		)
			continue;
		const owner = shapesOf(await visioXml(pkg, path, 'PageContents')).find(
			(shape) => attribute(shape, 'ID') === target.shapeId,
		);
		const items = owner && readDataGraphicItems(owner);
		if (!items) continue;
		strip.push({
			type: 'set-data-graphic',
			pageId: target.pageId,
			shapeId: target.shapeId,
			items: [],
		});
		for (const shapeId of target.keep)
			restore.push({ type: 'set-data-graphic', pageId: target.pageId, shapeId, items });
	}
	if (!strip.length) return undefined;
	const stripped = await editVsdxDataGraphics(input, strip, limits, maxOutput, deadline, check);
	return { bytes: stripped.bytes, restore };
}
