// What Excel takes from the machine's regional settings when it shows a number format: the
// digit group and decimal separators of `#,##0.00`, the short date and time of built-in formats
// 14 to 17 and 20 to 22, and the month and weekday names of `mmm`, `mmmm`, `ddd` and `dddd`. These are
// derived from `Intl` (CLDR) for any BCP 47 tag, so they can differ from a Windows locale in
// small ways (CLDR abbreviates German March as `Mär` where Windows writes `Mrz`).

/** The regional settings a number format reads. Resolve one with {@link numberFormatLocale}. */
export interface NumberFormatLocale {
	/** The BCP 47 tag the settings were resolved from. */
	tag: string;
	/** Decimal separator (`.` in en-US, `,` in de-DE). */
	decimal: string;
	/** Digit group separator (`,` in en-US, `.` in de-DE). */
	group: string;
	/** The short date as a format code (`m/d/yyyy` in en-US, `dd"."mm"."yyyy` in de-DE). */
	shortDate: string;
	/**
	 * Hours and minutes as a format code: `h:mm` in en-US, `hh:mm` where the hour is padded.
	 * Defaults to `h:mm`.
	 */
	shortTime?: string;
	/** Month names, January first. */
	months: readonly string[];
	/** Abbreviated month names (`mmm`), January first. */
	monthsShort: readonly string[];
	/** Weekday names, Sunday first. */
	days: readonly string[];
	/** Abbreviated weekday names (`ddd`), Sunday first. */
	daysShort: readonly string[];
}

const cache = new Map<string, NumberFormatLocale | undefined>();

/** A literal of a date format code, quoted unless it is a separator the format reads as-is. */
const literal = (text: string): string =>
	/^[/\- ]*$/.test(text) ? text : `"${text.replaceAll('"', '')}"`;

function shortDatePattern(tag: string): string {
	const format = new Intl.DateTimeFormat(tag, {
		dateStyle: 'short',
		timeZone: 'UTC',
		calendar: 'gregory',
		numberingSystem: 'latn',
	});
	// February 3rd shows whether the day and month are padded to two digits.
	let code = '';
	for (const part of format.formatToParts(Date.UTC(2026, 1, 3))) {
		if (part.type === 'year') code += 'yyyy';
		else if (part.type === 'month')
			code += /^\d+$/.test(part.value) ? 'm'.repeat(part.value.length) : 'mmm';
		else if (part.type === 'day') code += part.value.length > 1 ? 'dd' : 'd';
		else if (part.type === 'literal') code += literal(part.value);
	}
	return code;
}

/** `hh:mm` when the locale pads the hour of its short time (`08:05`), `h:mm` otherwise. */
function shortTimePattern(tag: string): string {
	const format = new Intl.DateTimeFormat(tag, {
		timeStyle: 'short',
		timeZone: 'UTC',
		numberingSystem: 'latn',
	});
	const hour = format
		.formatToParts(Date.UTC(2026, 1, 3, 8, 5))
		.find((part) => part.type === 'hour');
	return hour && hour.value.length > 1 ? 'hh:mm' : 'h:mm';
}

function names(
	tag: string,
	key: 'month' | 'weekday',
	width: 'long' | 'short',
	count: number,
	at: (index: number) => number,
): string[] {
	const format = new Intl.DateTimeFormat(tag, {
		[key]: width,
		timeZone: 'UTC',
		calendar: 'gregory',
	});
	return Array.from({ length: count }, (_, index) => format.format(at(index)));
}

// The locales whose short names Excel was seen to show without the full stop CLDR closes them with
// (`févr.` and `jeu.` in fr-FR show as `févr` and `jeu`, `fev.` in pt-BR as `fev`). Windows keeps
// the stop in its own data, and Excel keeps it for a name chosen by a tag in the format
// (`[$-40C]mmm` shows `févr.`), so other locales keep the CLDR name until measured.
const DROPS_STOP = new Set(['de-de', 'de-ch', 'fr-fr', 'pl-pl', 'pt-br']);
// The locales whose formats 15 to 17 Excel was seen to separate with something other than `-`:
// the full stops of the short date in pl-PL (`1.lut.01`), slashes in pt-BR (`01/fev/01`).
const SEPARATORS = new Map([
	['fi-fi', '"."'],
	['pl-pl', '"."'],
	['pt-br', '/'],
]);
// The locales whose formats 15 to 17 Excel was seen to show as `01. Feb 01`, `01. Feb` and
// `Feb 01`, although their short date separates with full stops too.
const GERMAN = new Set(['de-de', 'de-ch']);

function resolve(tag: string): NumberFormatLocale {
	const parts = new Intl.NumberFormat(tag, { numberingSystem: 'latn' }).formatToParts(1234567.5);
	const decimal = parts.find((part) => part.type === 'decimal')?.value ?? '.';
	const group = parts.find((part) => part.type === 'group')?.value ?? (decimal === ',' ? '.' : ',');
	// 2026-02-01 is a Sunday.
	const month = (index: number) => Date.UTC(2026, index, 1);
	const day = (index: number) => Date.UTC(2026, 1, 1 + index);
	const short = (name: string) =>
		DROPS_STOP.has(tag.toLowerCase()) ? name.replace(/\.$/u, '') : name;
	return {
		tag,
		decimal,
		group,
		shortDate: shortDatePattern(tag),
		shortTime: shortTimePattern(tag),
		months: names(tag, 'month', 'long', 12, month),
		monthsShort: names(tag, 'month', 'short', 12, month).map(short),
		days: names(tag, 'weekday', 'long', 7, day),
		daysShort: names(tag, 'weekday', 'short', 7, day).map(short),
	};
}

/**
 * The separators, short date and names Excel would take from a machine set to `tag` (any BCP 47
 * tag). `undefined` for a tag `Intl` does not accept, so a caller keeps the en-US defaults.
 */
export function numberFormatLocale(tag: string): NumberFormatLocale | undefined {
	if (cache.has(tag)) return cache.get(tag);
	let resolved: NumberFormatLocale | undefined;
	try {
		resolved = resolve(tag);
	} catch {
		resolved = undefined;
	}
	cache.set(tag, resolved);
	return resolved;
}

/**
 * Built-in formats that Excel shows in the machine's locale instead of their en-US code: the
 * short date for id 14, short time for ids 20 and 21, both for id 22, and for the day and
 * month formats 15 to 17 the day
 * padding and separator of the short date (`dd-mmm-yy` where the short date pads the day,
 * `d.mmm.yy` or `dd/mmm/yy` in the measured locales that separate it so, `dd. mmm yy` in German).
 */
export function localizedBuiltin(format: string, locale: NumberFormatLocale): string {
	switch (format) {
		case 'm/d/yyyy':
			return locale.shortDate;
		case 'h:mm':
			return locale.shortTime ?? 'h:mm';
		case 'h:mm:ss':
			return `${locale.shortTime ?? 'h:mm'}:ss`;
		case 'm/d/yyyy h:mm':
			return `${locale.shortDate} ${locale.shortTime ?? 'h:mm'}`;
		case 'd-mmm-yy':
		case 'd-mmm':
		case 'mmm-yy': {
			const day = locale.shortDate.includes('dd') ? 'dd' : 'd';
			if (GERMAN.has(locale.tag.toLowerCase()))
				return format.replace('d-', `${day}". "`).replace('-', ' ');
			const separator = SEPARATORS.get(locale.tag.toLowerCase()) ?? '-';
			return format.replace('d', day).replaceAll('-', separator);
		}
		default:
			return format;
	}
}
