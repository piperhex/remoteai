import type JSZip from 'jszip';
import { partNameKey } from '../../opc/part-names';
import { assertExclusiveTargets } from '../../opc/part-references';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import {
	isRelationshipsItem,
	parseRelationshipsPart,
	relationshipsPartFor,
	resolvePartPath,
} from '../../opc/relationships';
import { zipPackageReader } from '../../opc/vba-reader';
import { NS, buildXml, elements, parseXml } from '../../xml/index';
import { normalizeNamespaceUri } from '../../xml/strict-namespace-map';
import { RT } from './ids';
import { readRecords } from './records';

const CHAIN = 'application/vnd.ms-excel.calcchain';

function refuse(): never {
	throw new Error('The binary workbook calculation chain cannot be removed safely.');
}

/** [MS-XLSB] 2.1.7.4. A dependency edit invalidates this optional cache. Only
 * remove a single, explicitly typed cache belonging exclusively to the workbook.
 * Keep the original XML trees so unknown declarations survive the change. */
export async function invalidateCalculationChain(
	zip: JSZip,
	main: string,
	changed: Map<string, Uint8Array>,
	maxRecords: number,
): Promise<string | undefined> {
	const reader = zipPackageReader(zip);
	const find = (path: string) => {
		const key = partNameKey(path);
		const matches = reader.names.filter((name) => partNameKey(name) === key);
		if (matches.length > 1) refuse();
		return matches[0];
	};
	const rels = find(relationshipsPartFor(main));
	if (!rels) return undefined;
	const xml = (await reader.text(rels)) ?? refuse();
	const links = parseRelationshipsPart(xml).filter(
		(link) => normalizeNamespaceUri(link.type) === RELATIONSHIP_TYPES.calcChain,
	);
	if (!links.length) return undefined;
	const link = links[0]!;
	if (links.length !== 1 || link.mode !== 'Internal' || !link.target || /[?#]/u.test(link.target))
		refuse();
	const path = find(resolvePartPath(main, link.target)) ?? refuse();
	const key = partNameKey(path);
	if (
		isRelationshipsItem(path) ||
		key === partNameKey(main) ||
		find(relationshipsPartFor(path)) ||
		changed.has(path)
	)
		refuse();
	const types = find('[Content_Types].xml') ?? refuse();
	if (changed.has(rels) || changed.has(types)) refuse();
	const manifest = parseXml((await reader.text(types)) ?? refuse());
	const root = manifest.documentElement;
	if (root.namespaceURI !== NS.contentTypes || root.localName !== 'Types') refuse();
	const declarations = elements(root).filter(
		(node) =>
			partNameKey(node.getAttribute('PartName') ?? '') === key ||
			node.getAttribute('ContentType')?.toLowerCase() === CHAIN,
	);
	const entry = declarations[0];
	if (
		!entry ||
		declarations.length !== 1 ||
		entry.localName !== 'Override' ||
		entry.namespaceURI !== NS.contentTypes ||
		entry.getAttribute('ContentType')?.toLowerCase() !== CHAIN ||
		partNameKey(entry.getAttribute('PartName') ?? '') !== key ||
		elements(entry).length
	)
		refuse();

	await assertExclusiveTargets(
		reader,
		new Set([key, partNameKey(rels)]),
		(type, target, parent) => target === key && parent === partNameKey(main) && type === link.type,
	);
	// A producer may place the chain away from xl/calcChain.bin. Verify the
	// replacement target's BIFF12 record sequence before discarding it.
	if (key !== partNameKey(resolvePartPath(main, 'calcChain.bin'))) {
		const data = (await zip.file(path)?.async('uint8array')) ?? refuse();
		const records = readRecords(data, path, maxRecords);
		if (
			records.length < 2 ||
			records.some(({ type, data }, i) => {
				if (i === 0) return type !== RT.beginCalcChain || data.length !== 0;
				if (i === records.length - 1) return type !== RT.endCalcChain || data.length !== 0;
				return type !== RT.calcChainItem || data.length !== 13;
			})
		)
			refuse();
	}
	const relationships = parseXml(xml);
	const node = elements(relationships.documentElement).find(
		(child) => child.getAttribute('Id') === link.id,
	);
	if (!node || elements(node).length) refuse();
	relationships.documentElement.removeChild(node);
	root.removeChild(entry);
	const encoder = new TextEncoder();
	changed.set(rels, encoder.encode(buildXml(relationships)));
	changed.set(types, encoder.encode(buildXml(manifest)));
	return path;
}
