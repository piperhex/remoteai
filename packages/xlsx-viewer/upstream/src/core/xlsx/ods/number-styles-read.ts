// OpenDocument number:* data styles to Excel number format codes (what Excel's own .ods import
// produces for the common kinds: number, percentage, currency, scientific, fraction, date, time,
// text; conditional style:map sections become Excel sections).
import { NS, attr, intAttr, is, kids } from './odf';

const COLORS: Record<string, string> = {
	'#000000': 'Black',
	'#FF0000': 'Red',
	'#0000FF': 'Blue',
	'#00FF00': 'Green',
	'#FFFF00': 'Yellow',
	'#FF00FF': 'Magenta',
	'#00FFFF': 'Cyan',
	'#FFFFFF': 'White',
};

/** A literal in a format code: raw when it cannot be misread, quoted otherwise. */
export function formatLiteral(text: string): string {
	if (text === '') return '';
	if (/^[-+/():$,. %€£¥]+$/.test(text) && text !== '%') return text;
	return `"${text.replace(/"/g, '')}"`;
}

function digits(el: Element, grouping: boolean, text: string): string {
	const dp = attr(el, NS.number, 'decimal-places');
	const minInt = intAttr(el, NS.number, 'min-integer-digits', 1);
	if (dp === undefined && !grouping && minInt <= 1) return 'General';
	let int = '0'.repeat(Math.max(1, Math.min(minInt, 30)));
	if (grouping) int = `#,##${int}`;
	const places = Math.min(intAttr(el, NS.number, 'decimal-places', 0), 30);
	const minDec = Math.min(intAttr(el, NS.number, 'min-decimal-places', places), places);
	const dec = places ? `.${'0'.repeat(minDec)}${'#'.repeat(places - minDec)}` : '';
	return int + dec + text;
}

function scientific(el: Element): string {
	const places = Math.min(intAttr(el, NS.number, 'decimal-places', 0), 30);
	const minInt = Math.max(1, Math.min(intAttr(el, NS.number, 'min-integer-digits', 1), 30));
	const exp = Math.max(1, Math.min(intAttr(el, NS.number, 'min-exponent-digits', 2), 6));
	const sign = attr(el, NS.number, 'forced-exponent-sign') === 'true' ? '+' : '-';
	return `${'0'.repeat(minInt)}${places ? `.${'0'.repeat(places)}` : ''}E${sign}${'0'.repeat(exp)}`;
}

function fraction(el: Element): string {
	const minInt = intAttr(el, NS.number, 'min-integer-digits', 0);
	const fixed = attr(el, NS.number, 'denominator-value');
	const max = intAttr(el, NS.number, 'max-denominator-value', 9);
	const den = fixed && /^\d+$/.test(fixed) ? fixed : '?'.repeat(Math.min(String(max).length, 6));
	const num = '?'.repeat(
		Math.max(den.length, Math.min(intAttr(el, NS.number, 'min-numerator-digits', 1), 6)),
	);
	return `${minInt > 0 ? '# ' : ''}${num}/${den}`;
}

/** Date and time fields. `minutes` after hours and before seconds are minutes for Excel too. */
function dateField(el: Element, elapsed: boolean): string | undefined {
	const truncate = elapsed;
	const long = attr(el, NS.number, 'style') === 'long';
	switch (el.localName) {
		case 'year':
			return long ? 'yyyy' : 'yy';
		case 'month':
			return attr(el, NS.number, 'textual') === 'true'
				? long
					? 'mmmm'
					: 'mmm'
				: long
					? 'mm'
					: 'm';
		case 'day':
			return long ? 'dd' : 'd';
		case 'day-of-week':
			return long ? 'dddd' : 'ddd';
		case 'hours':
			return truncate ? (long ? '[hh]' : '[h]') : long ? 'hh' : 'h';
		case 'minutes':
			return truncate ? (long ? '[mm]' : '[m]') : long ? 'mm' : 'm';
		case 'seconds': {
			const places = intAttr(el, NS.number, 'decimal-places', 0);
			const base = truncate ? (long ? '[ss]' : '[s]') : long ? 'ss' : 's';
			return places ? `${base}.${'0'.repeat(Math.min(places, 6))}` : base;
		}
		case 'am-pm':
			return 'AM/PM';
		default:
			return undefined;
	}
}

function body(style: Element): string {
	const kind = style.localName;
	const isDate = kind === 'date-style' || kind === 'time-style';
	let truncate = isDate && attr(style, NS.number, 'truncate-on-overflow') === 'false';
	let out = '';
	for (const part of kids(style)) {
		if (part.namespaceURI !== NS.number) continue;
		switch (part.localName) {
			case 'number': {
				const grouping = attr(part, NS.number, 'grouping') === 'true';
				const embedded = kids(part)
					.filter((e) => is(e, NS.number, 'embedded-text'))
					.map((e) => formatLiteral(e.textContent ?? ''))
					.join('');
				const factor = Number(attr(part, NS.number, 'display-factor') ?? 1);
				const scale =
					factor >= 1000 ? ','.repeat(Math.min(Math.round(Math.log10(factor) / 3), 4)) : '';
				const code = digits(part, grouping, scale + embedded);
				out += code === 'General' && embedded ? `0${embedded}` : code;
				break;
			}
			case 'scientific-number':
				out += scientific(part);
				break;
			case 'fraction':
				out += fraction(part);
				break;
			case 'text': {
				const text = part.textContent ?? '';
				out += text === '%' && kind === 'percentage-style' ? '%' : formatLiteral(text);
				break;
			}
			case 'currency-symbol':
				out += formatLiteral(part.textContent ?? '');
				break;
			case 'text-content':
				out += '@';
				break;
			default: {
				const field = isDate ? dateField(part, truncate) : undefined;
				if (field) {
					out += field;
					// Only the leading field of an elapsed time counts past its range.
					truncate = false;
				}
			}
		}
	}
	if (kind === 'boolean-style') return 'General';
	return out || 'General';
}

function colorOf(style: Element): string {
	const props = kids(style).find((e) => is(e, NS.style, 'text-properties'));
	const hex = attr(props, NS.fo, 'color')?.toUpperCase();
	const name = hex ? COLORS[hex] : undefined;
	return name && name !== 'Black' ? `[${name}]` : '';
}

/** The condition of a `style:map` as an Excel bracket, `''` for the usual positional sections. */
function condition(raw: string | undefined, index: number): string {
	const m = /^value\(\)\s*(>=|<=|<>|>|<|=)\s*(-?[\d.]+)$/.exec(
		(raw ?? '').replace(/&gt;|&lt;/g, ''),
	);
	if (!m) return '';
	const [, op, value] = m;
	if (index === 0 && (op === '>=' || op === '>') && value === '0') return '';
	if (index === 1 && op === '<' && value === '0') return '';
	return `[${op}${value}]`;
}

/** Excel format codes of every number style in `roots`, by style name. */
export function readNumberStyles(roots: readonly Element[]): Map<string, string> {
	const styles = new Map<string, Element>();
	for (const root of roots)
		for (const container of kids(root))
			for (const el of kids(container))
				if (el.namespaceURI === NS.number && /-style$/.test(el.localName)) {
					const name = attr(el, NS.style, 'name');
					if (name) styles.set(name, el);
				}
	const codes = new Map<string, string>();
	const resolve = (name: string, depth = 0): string => {
		const known = codes.get(name);
		if (known !== undefined) return known;
		const el = styles.get(name);
		if (!el || depth > 4) return 'General';
		const maps = kids(el).filter((e) => is(e, NS.style, 'map'));
		const own = colorOf(el) + body(el);
		let code = own;
		if (maps.length) {
			const sections = maps.slice(0, 2).map((map, i) => {
				const target = attr(map, NS.style, 'apply-style-name');
				return `${condition(attr(map, NS.style, 'condition'), i)}${target ? resolve(target, depth + 1) : 'General'}`;
			});
			code = [...sections, own].join(';');
		}
		codes.set(name, code);
		return code;
	};
	for (const name of styles.keys()) resolve(name);
	return codes;
}
