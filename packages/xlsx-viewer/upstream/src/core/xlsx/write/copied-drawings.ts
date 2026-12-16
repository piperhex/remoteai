import { allocatePartName, relativePartTarget } from '../../opc/clone-part-graph';
import { buildContentTypesXml, parseContentTypes } from '../../opc/content-types';
import { partNameKey } from '../../opc/part-names';
import { ownsRelationshipTarget } from '../../opc/part-ownership';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import { buildRelationshipsXml, relationshipsPartFor } from '../../opc/relationships';
import type { Workbook, Worksheet } from '../model';
import { mapCharts } from '../drawing-charts';
import { DeferredPartMap } from '../read/deferred-parts';
import { SourceIndex } from '../read/source-index';
import { sourceRelIds } from './source-rel-ids';

/** Keep copied frame ids local to a new drawing. Work in a temporary source
 * index so a subsequent edit, undo or save still sees the original paths. */
export function projectCopiedDrawings(source: SourceIndex, workbook: Workbook) {
	const sheets = new Map<Worksheet, { sheet: Worksheet; drawing: string }>();
	const parts =
		source.parts instanceof DeferredPartMap ? source.parts.copy(true) : new Map(source.parts);
	const types = parseContentTypes(source.text('[Content_Types].xml'));
	const used = new Set([...parts.keys()].map(partNameKey));
	const encoder = new TextEncoder();
	for (const sheet of workbook.sheets) {
		const from = sheet.preserved.get('source:copiedSheet')?.[0];
		if (!from || sheet.partName) continue;
		const id = sourceRelIds(source, from).drawing;
		const link = id ? source.rels(from).get(id) : undefined;
		if (!link || link.type !== REL.drawing) continue;
		const drawing = source.target(from, link);
		if (!drawing || !source.has(drawing))
			throw new Error(`The source drawing of "${sheet.name}" is missing.`);
		const copies = new Map<string, string>();
		const pending: string[] = [];
		const copy = (path: string) => {
			const previous = copies.get(path);
			if (previous) return previous;
			const bytes = source.bytes(path);
			const type = source.contentType(path);
			if (!bytes || !type) throw new Error(`Cannot copy missing drawing part ${path}.`);
			let name = allocatePartName(used, path, partNameKey);
			while (used.has(partNameKey(relationshipsPartFor(name))))
				name = allocatePartName(used, path, partNameKey);
			used.add(partNameKey(relationshipsPartFor(name)));
			copies.set(path, name);
			parts.set(name, bytes);
			types.overrides.set(`/${name}`, type);
			pending.push(path);
			return name;
		};
		const copyPath = copy(drawing);
		for (const path of pending) {
			const destination = copies.get(path)!;
			const links = new Map(source.rels(path));
			if (!links.size) continue;
			for (const [key, rel] of links) {
				const original = source.target(path, rel);
				if (!original) continue;
				const target =
					copies.get(original) ?? (ownsRelationshipTarget(path, rel) ? copy(original) : original);
				links.set(key, { ...rel, target: relativePartTarget(destination, target) });
			}
			parts.set(relationshipsPartFor(destination), encoder.encode(buildRelationshipsXml(links)));
		}
		const drawings = sheet.drawings.map((frame) => {
			if (frame.kind === 'smartArt' && frame.parts) {
				const parts = { ...frame.parts };
				for (const key of ['data', 'layout', 'colors', 'quickStyle', 'drawing'] as const) {
					const original = parts[key];
					if (original) parts[key] = copies.get(original) ?? original;
				}
				return { ...frame, parts };
			}
			if (frame.kind === 'unsupported' && frame.chartExPartName) {
				const part = copies.get(frame.chartExPartName);
				if (part) return { ...frame, chartExPartName: part };
			}
			return mapCharts(frame, (chart) => {
				const name = chart.copiedFrom && copies.get(chart.copiedFrom);
				return name ? { ...chart, partName: name } : chart;
			});
		});
		sheets.set(sheet, { sheet: { ...sheet, drawings }, drawing: copyPath });
	}
	if (!sheets.size) return { source, sheets };
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
	return { source: new SourceIndex(parts, source.archive), sheets };
}
