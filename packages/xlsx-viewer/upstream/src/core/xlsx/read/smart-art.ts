// SmartArt (DiagramML) in a worksheet drawing: the `xdr:graphicFrame` whose `a:graphicData` uses
// the diagram namespace. The frame is read synchronously with the drawing part; the five diagram
// parts are read afterwards (`smart-art-resolve.ts`, loaded only for a workbook with SmartArt).
// Deep imports: the diagram barrel would put the whole SmartArt area (catalogue, UI strings) in
// every chunk the workbook entry loads.
import { attributeReader } from '../../drawingml/dom';
import { parseRelationshipIdAttributes } from '../../diagram/attributes';
import type { DiagramRelationshipIds } from '../../diagram/types';
import { NS, first } from '../../xml/index';
import type { DrawingAnchor, SmartArtObject, Worksheet } from '../model';
import type { SourceIndex } from './package';
import { SMART_ART_NOTICES } from '../smart-art-notices';

/** The `a:graphicData/@uri` of a SmartArt graphic. */
export const SMART_ART_GRAPHIC_URI = NS.dgm;

const NOTICES = SMART_ART_NOTICES;

export interface PendingSmartArt {
	hostPart: string;
	relationshipIds: DiagramRelationshipIds;
}

/** SmartArt objects read from a drawing whose diagram parts are not loaded yet. */
const pending = new WeakMap<SmartArtObject, PendingSmartArt>();

/** The frame of a SmartArt graphic, before its diagram parts are read. */
export function smartArtFrame(
	graphicData: Element,
	anchor: DrawingAnchor,
	name: string | undefined,
	sourceXml: string,
	hostPart: string,
): SmartArtObject {
	const relIds = first(graphicData, 'relIds', NS.dgm);
	const relationshipIds = relIds ? parseRelationshipIdAttributes(attributeReader(relIds)) : {};
	const object: SmartArtObject = {
		kind: 'smartArt',
		anchor,
		...(name ? { name } : {}),
		nodes: [],
		notice: NOTICES.placeholder,
		issues: relIds
			? []
			: [
					{
						code: 'DIAGRAM_RELIDS_MISSING',
						message: 'The graphic has no dgm:relIds, so no diagram part can be located.',
					},
				],
		sourceXml,
	};
	pending.set(object, { hostPart, relationshipIds });
	return object;
}

/** Takes the pending part references of `object`, once. */
export function takePendingSmartArt(object: SmartArtObject): PendingSmartArt | undefined {
	const info = pending.get(object);
	pending.delete(object);
	return info;
}

/**
 * Loads the diagram parts of every SmartArt object read from `sheets`' drawings: node text,
 * layout id and the cached drawing. The diagram reader loads only when there is one to read.
 */
export async function resolveSmartArt(
	sheets: readonly Worksheet[],
	source: SourceIndex,
	warn: (message: string) => void,
): Promise<void> {
	if (
		!sheets.some((sheet) =>
			sheet.drawings.some((drawing) => pending.has(drawing as SmartArtObject)),
		)
	)
		return;
	const { resolveSmartArtParts } = await import('./smart-art-resolve');
	await resolveSmartArtParts(sheets, source, warn);
}
