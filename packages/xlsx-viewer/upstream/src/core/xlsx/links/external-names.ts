import type { RefSpec, SheetPrefix } from '../formula/ast';
import { fixedTarget } from '../named-range';
export { fixedTarget };
import type { ExternalDefinedName, ExternalLink } from '../model';

type Target = { prefix: SheetPrefix; ref: RefSpec };
const targets = new WeakMap<ExternalLink, Map<string, Target | undefined>>();

export const nameKey = (sheet: string, name: string): string =>
	`${sheet.toLowerCase()}:${name.toLowerCase()}`;

export function externalNameKey(
	link: ExternalLink,
	entry: ExternalDefinedName,
): string | undefined {
	const sheet = entry.sheetId === undefined ? '' : link.sheetNames[entry.sheetId];
	return sheet === undefined ? undefined : nameKey(sheet, entry.name);
}

export function externalNameTarget(
	link: ExternalLink | undefined,
	prefix: SheetPrefix,
	name: string,
): Target | undefined {
	if (!link?.definedNames || prefix.sheet2 !== undefined || !prefix.book) return;
	let index = targets.get(link);
	if (!index) {
		index = new Map();
		for (const entry of link.definedNames) {
			const key = externalNameKey(link, entry);
			if (!key) continue;
			const target = index.has(key) || !entry.refersTo ? undefined : fixedTarget(entry.refersTo);
			index.set(key, target);
		}
		targets.set(link, index);
	}
	const target = index.get(nameKey(prefix.sheet, name));
	if (
		!target ||
		(target.prefix.book !== undefined &&
			target.prefix.book !== '0' &&
			target.prefix.book !== prefix.book)
	)
		return;
	return { prefix: { ...target.prefix, book: prefix.book }, ref: target.ref };
}
