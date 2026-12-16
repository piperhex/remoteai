/**
 * ECMA-376 / SpreadsheetML number-format codes, applied to chart labels.
 *
 * A chart's value axis and its data labels both carry a `c:numFmt/@formatCode`
 * (or inherit one from the series' `c:numCache/c:formatCode` when
 * `@sourceLinked="1"`). Ignoring it is what made a percentage chart render its
 * axis as `0.1 0.2 0.3` and its bars as `0.52` where PowerPoint shows `10% 20%
 * 30%` and `52%`: the cached values ARE fractions, and the format code is the
 * only thing that says so.
 *
 * This covers the codes charts actually use - literal text, digit placeholders,
 * thousands separators, percent, scientific notation, and
 * conditional or positive/negative/zero sections - and stops short of a
 * full Excel format engine. Anything it does not recognise falls back to the
 * caller's default rendering, so an exotic code degrades to today's output
 * rather than to a wrong number. The numeric-placeholder pattern engine itself
 * lives in `chart-number-format-pattern.ts`.
 */
import { applyPattern, parsePattern } from './number-format-pattern';
import {
	chooseNumberFormatSection,
	numberFormatCondition,
} from '../text/number-format/section-choice';
import { splitSections } from '../text/number-format/tokenizer';

/** Format codes that mean "no explicit format"; the caller's default wins. */
const GENERAL = new Set(['', 'general', '@']);

/** A formatted number, plus a colour from its section's `[Red]`/`[Blue]`/etc. token, when present. */
export interface FormattedChartNumber {
	text: string;
	color?: string | undefined;
}

/**
 * Format `value` with an ECMA-376 number-format code, also surfacing a
 * `[Red]`/`[Blue]`/etc. section colour when the code declares one.
 *
 * Returns `undefined` when the code is absent, `General`, or beyond this
 * subset, which tells the caller to keep its own default formatting.
 */
export function formatChartNumberWithColor(
	value: number,
	formatCode?: string,
): FormattedChartNumber | undefined {
	if (!Number.isFinite(value)) {
		return undefined;
	}
	const code = (formatCode ?? '').trim();
	if (GENERAL.has(code.toLowerCase())) {
		return undefined;
	}
	// Date/time codes are the province of `chart-date-axis`; a value axis never
	// carries one, and mistaking `d` for a digit would corrupt the label.
	if (/(?:^|[^\\"])(?:yy|mm?m|dd?|hh|ss)/iu.test(code) && !/[0#?]/u.test(code)) {
		return undefined;
	}
	const sections = splitSections(code)
		.slice(0, 3)
		.map((part) => {
			const prefix = /^(?:\[[^\]]*\])*/u.exec(part)?.[0] ?? '';
			for (const [, token] of prefix.matchAll(/\[([^\]]*)\]/gu)) {
				const condition = numberFormatCondition(token ?? '');
				if (condition) return { part, prefix, condition };
			}
			return { part, prefix };
		});
	const conditional = sections.some((section) => section.condition !== undefined);
	const choice = chooseNumberFormatSection(sections, value, conditional);
	if (!choice) return undefined;
	const { part, prefix } = choice.section;
	const literal = part.slice(prefix.length);
	if (literal === '' || literal === '""') return { text: '' };
	const pattern = parsePattern(part);
	if (!pattern) {
		return undefined;
	}
	try {
		return { text: applyPattern(value, pattern, choice.abs), color: pattern.color };
	} catch {
		return undefined;
	}
}

/**
 * Format `value` with an ECMA-376 number-format code.
 *
 * Returns `undefined` when the code is absent, `General`, or beyond this
 * subset, which tells the caller to keep its own default formatting.
 */
export function formatChartNumber(value: number, formatCode?: string): string | undefined {
	return formatChartNumberWithColor(value, formatCode)?.text;
}
