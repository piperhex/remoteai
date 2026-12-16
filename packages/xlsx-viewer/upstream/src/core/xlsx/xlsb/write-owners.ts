import type JSZip from 'jszip';
import { partNameKey } from '../../opc/part-names';
import { assertExclusiveTargets } from '../../opc/part-references';
import { RELATIONSHIP_TYPES as rel } from '../../opc/relationship-types';
import { isRelationshipsItem } from '../../opc/relationships';
import { zipPackageReader } from '../../opc/vba-reader';
import { normalizeNamespaceUri } from '../../xml/strict-namespace-map';
import type { BinaryPackage } from './source';

/** A native copy patches the original entries, including indirect changes to
 * indexes and shared strings. A part with another incoming relationship could
 * also be a macro, drawing, attachment or another sheet's data. */
export async function requireBinaryOwners(
	zip: JSZip,
	source: BinaryPackage,
	changed: ReadonlyMap<string, Uint8Array>,
	project: string | undefined,
	ribbonOwners: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
	const expected = new Map<string, { parent: string; type: string }>();
	const targets = new Set([...changed.keys()].map(partNameKey));
	const refuse = (): never => {
		throw new Error(
			'An edited binary workbook part has no unique owner. Keep the original .xlsb file.',
		);
	};
	if (targets.size !== changed.size) refuse();
	const expect = (path: string | undefined, type: string, parent = source.main) => {
		if (!path) return;
		const key = partNameKey(path);
		if (!targets.has(key)) return;
		if (expected.has(key) || !changed.has(path) || isRelationshipsItem(path)) refuse();
		expected.set(key, { parent: partNameKey(parent), type });
	};
	expect(source.main, rel.officeDocument, '');
	expect(source.styles, rel.styles);
	expect(source.strings, rel.sharedStrings);
	expect(project, rel.vbaProject);
	for (const [path, type] of ribbonOwners) expect(path, type, '');
	for (const path of source.worksheets.values()) expect(path, rel.worksheet);
	for (const path of source.chartSheets?.values() ?? []) expect(path, rel.chartsheet);
	for (const [tab, paths] of source.actions ?? []) {
		const owner = source.worksheets.get(tab);
		if (!owner) refuse();
		expect(paths.drawing, rel.drawing, owner);
		expect(paths.vml, rel.vmlDrawing, owner);
	}
	for (const [owner, path] of source.indexes) {
		if (path) expect(path, 'xlBinaryIndex', owner);
	}
	if (expected.size !== targets.size) refuse();
	await assertExclusiveTargets(zipPackageReader(zip), targets, (type, key, parent) => {
		const owner = expected.get(key);
		if (!owner || parent !== owner.parent) return false;
		expected.delete(key);
		return owner.type === 'xlBinaryIndex'
			? type.endsWith('/xlBinaryIndex')
			: owner.type === normalizeNamespaceUri(type);
	});
	if (expected.size) refuse();
}
