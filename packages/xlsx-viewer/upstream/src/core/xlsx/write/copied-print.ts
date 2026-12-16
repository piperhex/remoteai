import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import { relativePartTarget } from '../../opc/clone-part-graph';
import { buildXml, NS, parseXml, relAttr } from '../../xml/index';
import type { Worksheet } from '../model';
import type { SaveContext } from './sheet-parts';
import type { RelationshipSet } from './package-writer';
import { vmlAllocatorFor } from './vml-ids';

/** Never reuse a relationship id from the original sheet in a new sheet.
 * Header pictures have a separate VML drawing, independent of notes. */
export function copyPrintParts(
	ctx: SaveContext,
	sheet: Worksheet,
	part: string,
	rels: RelationshipSet,
	index: number,
	page: { setup: string },
	blocks: Map<string, string>,
): void {
	const from = sheet.preserved.get('source:copiedSheet')?.[0];
	if (!from) return;
	const { writer, source } = ctx;
	function original(id: string, type: string) {
		const link = source?.rels(from!).get(id);
		const path = link?.type === type && source?.target(from!, link);
		if (!path || !source?.has(path))
			throw new Error(`Cannot copy missing print settings on "${sheet.name}".`);
		return path;
	}
	page.setup = page.setup.replace(/\sr:id="([^"]*)"/, (_, id: string) => {
		const path = original(id, REL.printerSettings);
		const target = writer.uniqueName(
			(n) => `xl/printerSettings/printerSettings${n}.bin`,
			ctx.reserved,
		);
		writer.carry(path, target);
		const ref = rels.add(REL.printerSettings, relativePartTarget(part, target));
		return ` r:id="${ref}"`;
	});
	const fragment = sheet.preserved.get('legacyDrawingHF')?.[0];
	if (!fragment) return;
	const id = relAttr(parseXml(fragment).documentElement, 'id');
	const path = original(id ?? '', REL.vmlDrawing);
	const xml = source?.text(path);
	if (!xml) throw new Error(`Cannot copy missing header pictures on "${sheet.name}".`);
	const doc = parseXml(xml);
	const shapes = Array.from(doc.getElementsByTagNameNS(NS.v, 'shape'));
	const allocated = vmlAllocatorFor(ctx, source).allocate(shapes.length, index + 1);
	shapes.forEach((shape, i) => {
		// The id (LH, RH, ...) names the header slot. Only the numeric spid changes.
		shape.setAttributeNS(NS.o, 'o:spid', `_x0000_s${allocated.ids[i]}`);
	});
	const map = doc.getElementsByTagNameNS(NS.o, 'idmap')[0];
	if (map) map.setAttribute('data', allocated.blocks.join(','));
	const target = writer.uniqueName((n) => `xl/drawings/vmlDrawing${n}.vml`, ctx.reserved);
	writer.carry(path, target);
	writer.replace(target, buildXml(doc));
	const ref = rels.add(REL.vmlDrawing, relativePartTarget(part, target));
	blocks.set('legacyDrawingHF', `<legacyDrawingHF r:id="${ref}"/>`);
}
