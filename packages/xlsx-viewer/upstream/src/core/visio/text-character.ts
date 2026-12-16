import type { VisioTextRun } from './model';
import { number, type Cells, type Report } from './sheet';

/** `Char.Case`: Visio 16 draws no other value than these (a 3 shows plain text). */
const CASES = [undefined, 'all-caps', 'initial-caps'] as const;
/** `Char.Style` bit of Small caps (Visio 16: TEXTWIDTH and its PDF export), which wins over `Case`. */
const SMALL_CAPS_BIT = 8;
const POSITIONS = [undefined, 'superscript', 'subscript'] as const;

/** Character cells beyond font, size, colour and style bits; omitted at their defaults. */
export function characterExtras(
	cells: Cells,
	report: Report,
): Pick<VisioTextRun, 'letterSpacing' | 'position' | 'textCase' | 'language'> {
	const spacing = number(cells, 'Letterspace', 0, report);
	const textCase =
		number(cells, 'Style', 0, report) & SMALL_CAPS_BIT
			? 'small-caps'
			: CASES[number(cells, 'Case', 0, report)];
	const position = POSITIONS[number(cells, 'Pos', 0, report)];
	const language = number(cells, 'LangID', 0, report);
	return {
		...(spacing && Math.abs(spacing) <= 22 ? { letterSpacing: spacing } : {}),
		...(textCase ? { textCase } : {}),
		...(position ? { position } : {}),
		...(Number.isSafeInteger(language) && language > 0 && language <= 0xffff ? { language } : {}),
	};
}
