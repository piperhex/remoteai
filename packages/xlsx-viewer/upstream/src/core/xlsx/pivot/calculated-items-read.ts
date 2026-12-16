import { NS, elements, first, type XmlElement } from '../../xml/index';
import type { CellValue, PivotCalculatedItem } from '../model';
import { att, decodeEscapes } from '../read/xml-util';

const flagged = (node: XmlElement) => node.localName === 's' && att(node, 'f') === '1';

/**
 * The calculated items of a cache (`calculatedItems`): each names its own item, a text shared
 * item flagged `f="1"` that follows the field's source items. Extra cache references
 * restrict an override to particular values on the other axes.
 * Returns the items and, per field, how many shared items are source items.
 */
export function readCalculatedItems(
	cache: XmlElement,
	fields: readonly XmlElement[],
	names: readonly string[],
	shared: readonly CellValue[][],
): { items: PivotCalculatedItem[]; sourceCounts: number[] } {
	const sharedNodes = fields.map((field) =>
		first(field, 'sharedItems', NS.x) ? elements(first(field, 'sharedItems', NS.x)!) : [],
	);
	const sourceCounts = sharedNodes.map(
		(nodes) => nodes.length - nodes.filter((node) => flagged(node)).length,
	);
	let flags = 0;
	const count = (node: XmlElement): void => {
		if (node.hasAttribute('f')) flags++;
		for (const child of elements(node)) count(child);
	};
	count(cache);
	const list = first(cache, 'calculatedItems', NS.x);
	if (!list) {
		if (flags) throw new Error('Calculated item flags without calculated items');
		return { items: [], sourceCounts };
	}
	const entries = elements(list);
	if (
		att(list, 'count') !== String(entries.length) ||
		!entries.length ||
		entries.length < flags ||
		entries.length > 4096 ||
		entries.some((entry) => entry.localName !== 'calculatedItem')
	)
		throw new Error('Unsupported calculated items');
	// Flagged items close their field's shared items.
	sharedNodes.forEach((nodes, field) => {
		if (nodes.slice(sourceCounts[field]).some((node) => !flagged(node)))
			throw new Error('Calculated items must follow the source items');
	});
	const base = new Map<string, PivotCalculatedItem>();
	const overrides = new Map<string, NonNullable<PivotCalculatedItem['overrides']>>();
	for (const entry of entries) {
		const [area, extra] = elements(entry);
		const [references, more] = area ? elements(area) : [];
		const list = references ? elements(references) : [];
		const declared = att(entry, 'field');
		const formula = decodeEscapes(att(entry, 'formula') ?? '');
		if (
			!area ||
			extra ||
			area.localName !== 'pivotArea' ||
			att(area, 'cacheIndex') !== '1' ||
			(att(area, 'outline') ?? '0') !== '0' ||
			(att(area, 'fieldPosition') ?? '0') !== '0' ||
			!references ||
			more ||
			references.localName !== 'references' ||
			att(references, 'count') !== String(list.length) ||
			!list.length ||
			list.length > names.length ||
			!formula
		)
			throw new Error('Unsupported calculated item');
		const seen = new Set<number>();
		const when: { field: string; item: CellValue }[] = [];
		let target: { key: string; field: string; name: string } | undefined;
		for (const reference of list) {
			const xs = elements(reference);
			const field = Number(att(reference, 'field'));
			const index = Number(att(xs[0], 'v'));
			const node = sharedNodes[field]?.[index];
			const name = names[field];
			if (
				reference.localName !== 'reference' ||
				xs.length !== 1 ||
				xs[0]?.localName !== 'x' ||
				(att(reference, 'count') ?? '1') !== '1' ||
				!node ||
				!name ||
				seen.has(field)
			)
				throw new Error('Unsupported calculated item reference');
			seen.add(field);
			if (flagged(node)) {
				if (target || (declared !== undefined && Number(declared) !== field))
					throw new Error('Ambiguous calculated item');
				target = {
					key: `${field} ${index}`,
					field: name,
					name: decodeEscapes(att(node, 'v') ?? ''),
				};
			} else {
				const item = shared[field]?.[index];
				if (item === undefined) throw new Error('Unknown calculated item intersection');
				when.push({ field: name, item });
			}
		}
		if (!target) throw new Error('Missing calculated item');
		const { key, field, name } = target;
		if (when.length) {
			const cases = overrides.get(key) ?? [];
			cases.push({ when, formula });
			overrides.set(key, cases);
		} else {
			if (base.has(key)) throw new Error('Duplicate calculated item');
			base.set(key, { field, name, formula });
		}
	}
	if (base.size !== flags) throw new Error('Missing calculated item formula');
	for (const [key, cases] of overrides) base.get(key)!.overrides = cases;
	return { items: [...base.values()], sourceCounts };
}
