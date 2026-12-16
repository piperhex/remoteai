import type { SheetPrefix } from '../formula/ast';
import { formatRefSpec, prefixText } from '../formula/ref-text';
import type { ExternalDefinedName, ExternalLink, Workbook } from '../model';
import { externalNameKey, fixedTarget, nameKey } from './external-names';

/** Resolve only names actually requested. Stage name moves with their cell values so
 * a failed update cannot leave yesterday's cache paired with today's address. */
export function prepareNameRefresh(link: ExternalLink, source: Workbook, book: number) {
	const entries = new Map<string, ExternalDefinedName | undefined>();
	const formulas = new Map<string, string | undefined>();
	const replacements = new Map<ExternalDefinedName, ExternalDefinedName>();
	const targets = new Map<string, NonNullable<ReturnType<typeof fixedTarget>>>();
	let indexed = false;
	function indexNames() {
		for (const entry of link.definedNames ?? []) {
			const key = externalNameKey(link, entry);
			if (key) entries.set(key, entries.has(key) ? undefined : entry);
		}
		for (const name of source.definedNames) {
			const sheet = name.localSheet === undefined ? '' : source.sheets[name.localSheet]?.name;
			if (sheet === undefined) continue;
			const key = nameKey(sheet, name.name);
			formulas.set(key, formulas.has(key) ? undefined : name.formula);
		}
		indexed = true;
	}
	function resolve(prefix: SheetPrefix, name: string) {
		if (Number(prefix.book) !== book) return;
		if (!indexed) indexNames();
		const key = nameKey(prefix.sheet, name);
		const known = targets.get(key);
		if (known) return known;
		const entry = entries.get(key);
		const formula = formulas.get(key);
		const target = formula ? fixedTarget(formula) : undefined;
		if (!entry || !target || prefix.sheet2 !== undefined || target.prefix.book !== undefined)
			throw new RangeError('A linked name could not be resolved. The saved values were kept.');
		const refersTo =
			prefixText({ ...target.prefix, book: String(book) }) + formatRefSpec(target.ref);
		if (entry.refersTo !== refersTo) replacements.set(entry, { ...entry, refersTo, changed: true });
		targets.set(key, target);
		return target;
	}
	return {
		resolve,
		updated: () =>
			replacements.size
				? link.definedNames?.map((entry) => replacements.get(entry) ?? entry)
				: undefined,
	};
}
