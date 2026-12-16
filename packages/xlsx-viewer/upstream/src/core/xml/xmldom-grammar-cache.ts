// @xmldom/xmldom rebuilds `new RegExp(...)` from its grammar pieces for every end tag it parses
// (`g.reg("^", g.QName_group, g.S_OPT, "$")`): the large Unicode name classes are recompiled once
// per closing tag, which was over a third of the time to parse a big part. `reg` is a pure
// combinator and these expressions carry no `g` or `y` flag (so no `lastIndex` state), so equal
// arguments can share one RegExp. This installs that cache once; if the library's internals are
// not as expected the parser is left as it is.
// @ts-expect-error the library ships no declarations for its internal grammar module
import grammar from '@xmldom/xmldom/lib/grammar.js';

type Reg = (...parts: (string | RegExp)[]) => RegExp;
interface Grammar {
	reg?: Reg;
}

const INSTALLED = Symbol.for('ooxml-core.xmldomGrammarCache');
const MAX_ENTRIES = 64;

interface Entry {
	readonly parts: readonly (string | RegExp)[];
	readonly regex: RegExp;
}

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

/**
 * Makes `grammar.reg` return one shared RegExp per distinct argument list. Arguments are compared
 * by identity (strings by value): the library passes the same grammar RegExp objects every time,
 * so a lookup is a handful of comparisons, not a join of the large expression sources.
 */
export function cacheXmldomGrammar(target: Grammar & { [INSTALLED]?: true }): boolean {
	const original = target.reg;
	if (typeof original !== 'function' || target[INSTALLED]) return false;
	const entries: Entry[] = [];
	const cached: Reg = function (this: unknown, ...parts) {
		// Called as a plain function (`this` undefined) `reg` refuses a bare `|`; keep that.
		if (this !== undefined && this !== target) return original.apply(this, parts);
		for (const part of parts)
			if (typeof part !== 'string' && (!(part instanceof RegExp) || part.global || part.sticky))
				return original.apply(this, parts);
		for (const entry of entries) if (same(entry.parts, parts)) return entry.regex;
		const regex = original.apply(this, parts);
		if (entries.length >= MAX_ENTRIES) entries.shift();
		entries.push({ parts, regex });
		return regex;
	};
	target.reg = cached;
	target[INSTALLED] = true;
	return true;
}

/** Installs the cache on the library; called by `xml.ts` (a bare import would be tree-shaken). */
export function installXmldomGrammarCache(): boolean {
	try {
		return cacheXmldomGrammar(grammar as unknown as Grammar);
	} catch {
		// A different xmldom layout: parse as before.
		return false;
	}
}
