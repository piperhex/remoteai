import type { NumberFormatLocale } from './locale';

export interface NumberFormatFill {
	index: number;
	character: string;
}

/** The display result of formatting a value with a number format code. */
export interface FormattedValue {
	text: string;
	/** `#RRGGBB` from a colour token (`[Red]`, `[Color10]`) of the section that was used. */
	color?: string;
	/** Where a width-aware painter can repeat a fill character. */
	fill?: NumberFormatFill;
}

export interface FormatOptions {
	/** Workbook uses the 1904 date system (serial 0 is 1904-01-01). */
	date1904?: boolean;
	/** Calc counts days from 1899-12-30 without Excel's fictitious leap day. */
	calendar?: 'excel' | 'calc';
	/** Report the number format's fill position for layout. */
	includeFill?: boolean;
	/**
	 * Room the cell has for a number, like a column width. Without `measure` it counts characters;
	 * with `measure` it is in the units `measure` returns (for example CSS pixels). A General
	 * number that does not fit drops decimals, then switches to shorter scientific notation; any
	 * number (or date) that still does not fit shows `#` repeated across the width, as Excel does.
	 * Text, booleans and errors are never fitted. Absent: no fitting (the 11-character General).
	 */
	width?: number;
	/** Measures a candidate text in the same units as `width`. */
	measure?: (text: string) => number;
	/**
	 * Regional settings (from `numberFormatLocale`) for what Excel takes from the machine: the
	 * decimal and group separators of `.` and `,` in a format code and of General, the short date
	 * of built-in formats 14 and 22 (`m/d/yyyy`, `m/d/yyyy h:mm`) and the month and weekday names.
	 * Quoted and escaped literals are never changed. Absent: en-US, as before.
	 */
	locale?: NumberFormatLocale;
	/**
	 * The code is a `numFmt` the workbook declares, not a built-in id. Excel shows it as written,
	 * so the locale changes its separators and names but not into the regional forms of built-in
	 * formats 14 to 17 and 20 to 22, even when the code is the same text.
	 */
	declared?: boolean;
}

export type {
	Condition,
	DatePart,
	DigitChar,
	Section,
	Token,
} from '../../text/number-format/types';
