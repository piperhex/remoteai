import { elements, parseXml } from '../xml/index';
import { partNameKey } from './part-names';
import { relationshipSource, resolvePartPath } from './relationships';
import type { VbaPackageReader } from './vba-part';

/**
 * A part being removed or overwritten must not serve another purpose. Inspect every
 * incoming internal relationship, including duplicate ids a map would collapse. A
 * fragment selects content inside the same part and still counts as a reference.
 */
export async function assertExclusiveTargets(
	reader: VbaPackageReader,
	targetKeys: ReadonlySet<string>,
	owns: (type: string, targetKey: string, sourceKey: string) => boolean,
): Promise<void> {
	if (!targetKeys.size) return;
	const seen = new Set<string>();
	for (const name of reader.names) {
		const key = partNameKey(name);
		if (targetKeys.has(key)) {
			if (seen.has(key) || key === '[content_types].xml' || key === '_rels/.rels')
				throw new Error(`Cannot safely change ambiguous package part ${name}.`);
			seen.add(key);
		}
		const source = relationshipSource(name);
		if (source === undefined) continue;
		const xml = await reader.text(name);
		if (xml === undefined) continue;
		for (const node of elements(parseXml(xml).documentElement)) {
			if (node.localName !== 'Relationship' || node.getAttribute('TargetMode') === 'External')
				continue;
			const target = node.getAttribute('Target');
			if (!target) continue;
			const path = target.split(/[?#]/u, 1)[0]!;
			const targetKey = partNameKey(path ? resolvePartPath(source, path) : source);
			if (
				targetKeys.has(targetKey) &&
				!owns(node.getAttribute('Type') ?? '', targetKey, partNameKey(source))
			)
				throw new Error(`Cannot change ${targetKey}. It is also referenced by ${name}.`);
		}
	}
}
