import { compileFraction, type FractionPlan, fractionSlash } from './fraction';
import { compileNumber, type NumberPlan } from './number';
import { numberFormatSections } from '../../text/number-format/sections';
import { chooseNumberFormatSection } from '../../text/number-format/section-choice';
import type { Section } from './types';

export interface CompiledSection extends Section {
	number?: NumberPlan;
	fraction?: FractionPlan;
}

export interface Compiled {
	/** Sections used for numbers (1-3; a lone conditional section gets a General fallback). */
	numeric: CompiledSection[];
	/** Section used for text values, if the format has one. */
	text?: CompiledSection;
	conditional: boolean;
	isDate: boolean;
}

const CACHE_LIMIT = 2000;
const cache = new Map<string, Compiled>();

function compileSection(section: CompiledSection): CompiledSection {
	if (section.kind === 'number') {
		const slash = fractionSlash(section.tokens);
		if (slash >= 0) section.fraction = compileFraction(section.tokens, slash);
		else section.number = compileNumber(section.tokens, section.fill);
	}
	return section;
}

const generalSection = (): CompiledSection => ({ tokens: [{ t: 'general' }], kind: 'general' });

/** Parses a format code once; results are cached by code. */
export function compileFormat(format: string): Compiled {
	const hit = cache.get(format);
	if (hit) return hit;
	const sections = numberFormatSections(format);
	const numeric = sections.numeric.map(compileSection);
	if (numeric.length === 0) numeric.push(generalSection());
	const conditional = numeric.some((s) => s.condition !== undefined);
	if (conditional && numeric.length === 1) numeric.push(generalSection());
	const compiled: Compiled = {
		numeric,
		conditional,
		isDate: numeric.some((s) => s.kind === 'date'),
	};
	if (sections.text) compiled.text = compileSection(sections.text);
	if (cache.size >= CACHE_LIMIT) cache.clear();
	cache.set(format, compiled);
	return compiled;
}

/** Picks the section for a number the way Excel does (`undefined`: no section applies, `####`). */
export function chooseSection(c: Compiled, v: number) {
	return chooseNumberFormatSection(c.numeric, v, c.conditional);
}
