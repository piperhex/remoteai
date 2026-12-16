// The relationship ids by which a source worksheet part points at its drawing and its legacy
// (VML) drawing, found once per part without searching the cell data.
import type { SourceIndex } from '../read/package';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';

/** The relationship ids a source worksheet part's `<drawing>` and `<legacyDrawing>` use. */
export interface SourceRelIds {
	drawing?: string;
	legacy?: string;
}

/** By source package and part: the source never changes, and every save asks again. */
const relIdCache = new WeakMap<SourceIndex, Map<string, Readonly<SourceRelIds>>>();

export function sourceRelIds(source: SourceIndex, partName: string): SourceRelIds {
	let byPart = relIdCache.get(source);
	if (!byPart) relIdCache.set(source, (byPart = new Map()));
	let ids = byPart.get(partName);
	if (!ids) {
		ids = scanRelIds(source.text(partName) ?? '');
		byPart.set(partName, ids);
	}
	return { ...ids };
}

/** A worksheet can relate two VML drawings. Only legacyDrawing owns
 * controls and notes. legacyDrawingHF belongs to headers and footers. */
export function sourceVmlPart(source: SourceIndex, part: string): string | undefined {
	const id = sourceRelIds(source, part).legacy;
	const rel = id && source.rels(part).get(id);
	return rel && rel.type === RELATIONSHIP_TYPES.vmlDrawing ? source.target(part, rel) : undefined;
}

const DRAWING = /<(?:\w+:)?drawing\b[^>]*\br:id\s*=\s*["']([^"']+)["']/;
const LEGACY_DRAWING = /<(?:\w+:)?legacyDrawing\b[^>]*\br:id\s*=\s*["']([^"']+)["']/;

/**
 * Finds the ids in the part's markup without searching its cell data, nearly all of a large
 * part: both elements follow `<sheetData>` (CT_Worksheet), so the search skips from the first
 * `sheetData` to the first `sheetData>` after it (its end tag, or earlier text, which only makes
 * the skipped stretch shorter).
 */
export function scanRelIds(xml: string): SourceRelIds {
	const open = xml.indexOf('sheetData');
	const close = open < 0 ? -1 : xml.indexOf('sheetData>', open + 'sheetData'.length);
	const find = (pattern: RegExp): string | undefined => {
		if (open < 0) return pattern.exec(xml)?.[1];
		return (
			pattern.exec(xml.slice(0, open))?.[1] ??
			pattern.exec(xml.slice(close < 0 ? open : close))?.[1]
		);
	};
	const out: SourceRelIds = {};
	const drawing = find(DRAWING);
	if (drawing) out.drawing = drawing;
	const legacy = find(LEGACY_DRAWING);
	if (legacy) out.legacy = legacy;
	return out;
}
