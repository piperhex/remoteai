// Excel number format codes to OpenDocument number:* data styles. Sections become the base style
// plus `style:map` conditions as Excel's own .ods export writes them; colours and conditions
// beyond the positive/negative/zero sections are not written.
import { splitSections, tokenizeSection } from '../../text/number-format/tokenizer';
import type { Section, Token } from '../numfmt/types';
import { esc } from './odf';

const text = (value: string): string => (value ? `<number:text>${esc(value)}</number:text>` : '');

function numberElement(tokens: readonly Token[], from: number): { xml: string; end: number } {
	let i = from;
	let minInt = 0;
	let grouping = false;
	let places = 0;
	let minDec = 0;
	let seenPoint = false;
	let scale = 0;
	for (; i < tokens.length; i++) {
		const t = tokens[i] as Token;
		if (t.t === 'digit') {
			if (seenPoint) {
				places++;
				if (t.c === '0') minDec++;
			} else if (t.c === '0') minInt++;
		} else if (t.t === 'point') seenPoint = true;
		else if (t.t === 'comma') {
			// A comma after the last digit scales by a thousand; inside the digits it groups.
			if (tokens.slice(i + 1).some((x) => x.t === 'digit' || x.t === 'point')) grouping = true;
			else scale++;
		} else break;
	}
	const factor = scale ? ` number:display-factor="${10 ** (3 * scale)}"` : '';
	const attrs = `number:decimal-places="${places}" number:min-decimal-places="${minDec}" number:min-integer-digits="${minInt}"${grouping ? ' number:grouping="true"' : ''}${factor}`;
	return { xml: `<number:number ${attrs}/>`, end: i };
}

function fractionElement(
	tokens: readonly Token[],
	slash: number,
): { xml: string; start: number; end: number } {
	let start = slash;
	while (start > 0 && tokens[start - 1]?.t === 'digit') start--;
	const numerator = slash - start;
	let hasInt = false;
	for (let i = start - 1; i >= 0; i--) if (tokens[i]?.t === 'digit') hasInt = true;
	let end = slash + 1;
	let fixed = '';
	let denominator = 0;
	for (; end < tokens.length; end++) {
		const t = tokens[end] as Token;
		if (t.t === 'num') fixed += t.v;
		else if (t.t === 'digit') denominator++;
		else break;
	}
	const den = fixed
		? `number:denominator-value="${fixed}"`
		: `number:max-denominator-value="${'9'.repeat(Math.max(1, denominator))}"`;
	return {
		xml: `<number:fraction number:min-integer-digits="${hasInt ? 1 : 0}" number:min-numerator-digits="${Math.max(1, numerator)}" number:min-denominator-digits="${Math.max(1, denominator)}" ${den}/>`,
		start: hasInt ? 0 : start,
		end,
	};
}

function dateXml(tokens: readonly Token[]): { xml: string; kind: 'date' | 'time' } {
	let xml = '';
	let kind: 'date' | 'time' = 'time';
	const elapsed = tokens.some((t) => t.t === 'elapsed');
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i] as Token;
		if (t.t === 'lit') xml += text(t.v);
		else if (t.t === 'ampm') xml += '<number:am-pm/>';
		else if (t.t === 'elapsed') {
			const el = t.unit === 'h' ? 'hours' : t.unit === 'm' ? 'minutes' : 'seconds';
			xml += `<number:${el}${t.width > 1 ? ' number:style="long"' : ''}/>`;
		} else if (t.t === 'subsec')
			xml = xml.replace(
				/<number:seconds([^>]*)\/>$/,
				`<number:seconds$1 number:decimal-places="${t.digits}"/>`,
			);
		else if (t.t === 'date') {
			const long = (s: string) => ` number:style="${s}"`;
			switch (t.part) {
				case 'y':
				case 'yyyy':
				case 'e':
					kind = 'date';
					xml += `<number:year${t.part === 'y' ? '' : long('long')}/>`;
					break;
				case 'm':
				case 'mm':
				case 'mmm':
				case 'mmmm':
				case 'mmmmm':
					kind = 'date';
					xml += `<number:month${t.part === 'mm' || t.part === 'mmmm' ? long('long') : ''}${t.part.length >= 3 ? ' number:textual="true"' : ''}/>`;
					break;
				case 'd':
				case 'dd':
					kind = 'date';
					xml += `<number:day${t.part === 'dd' ? long('long') : ''}/>`;
					break;
				case 'ddd':
				case 'dddd':
					kind = 'date';
					xml += `<number:day-of-week${t.part === 'dddd' ? long('long') : ''}/>`;
					break;
				case 'h':
				case 'hh':
					xml += `<number:hours${t.part === 'hh' ? long('long') : ''}/>`;
					break;
				case 'min':
				case 'mmin':
					xml += `<number:minutes${t.part === 'mmin' ? long('long') : ''}/>`;
					break;
				case 's':
				case 'ss':
					xml += `<number:seconds${t.part === 'ss' ? long('long') : ''}/>`;
					break;
				default:
			}
		}
	}
	return { xml: elapsed ? xml : xml, kind };
}

/** The elements of one section (without its wrapper), and the style kind that fits. */
function sectionXml(section: Section): { kind: string; xml: string; elapsed: boolean } {
	const tokens = section.tokens;
	const color = section.color ? `<style:text-properties fo:color="${esc(section.color)}"/>` : '';
	if (section.kind === 'date') {
		const { xml, kind } = dateXml(tokens);
		return {
			kind: kind === 'date' ? 'date-style' : 'time-style',
			xml: color + xml,
			elapsed: tokens.some((t) => t.t === 'elapsed'),
		};
	}
	if (section.kind === 'text') {
		let xml = '';
		for (const t of tokens)
			xml += t.t === 'text' ? '<number:text-content/>' : t.t === 'lit' ? text(t.v) : '';
		return { kind: 'text-style', xml: color + xml, elapsed: false };
	}
	if (section.kind === 'general')
		return {
			kind: 'number-style',
			xml: color + '<number:number number:min-integer-digits="1"/>',
			elapsed: false,
		};
	const slash = tokens.findIndex((t) => t.t === 'slash');
	let xml = '';
	let kind = 'number-style';
	if (slash >= 0) {
		const f = fractionElement(tokens, slash);
		for (const t of tokens.slice(0, f.start)) if (t.t === 'lit') xml += text(t.v);
		xml += f.xml;
		for (const t of tokens.slice(f.end)) if (t.t === 'lit') xml += text(t.v);
		return { kind, xml: color + xml, elapsed: false };
	}
	const expAt = tokens.findIndex((t) => t.t === 'exp');
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i] as Token;
		if (expAt >= 0 && i < expAt && (t.t === 'digit' || t.t === 'point' || t.t === 'comma'))
			continue;
		if (t.t === 'lit') xml += text(t.v);
		else if (t.t === 'percent') {
			kind = 'percentage-style';
			xml += text('%');
		} else if (t.t === 'exp') {
			const places = tokens
				.slice(0, i)
				.filter((x, j, a) => x.t === 'digit' && a.slice(0, j).some((y) => y.t === 'point')).length;
			const expDigits = tokens.slice(i + 1).filter((x) => x.t === 'digit').length;
			const minInt =
				tokens.slice(0, i).filter((x) => x.t === 'digit' && x.c === '0').length - places;
			xml += `<number:scientific-number number:decimal-places="${places}" number:min-integer-digits="${Math.max(1, minInt)}" number:min-exponent-digits="${Math.max(1, expDigits)}"${t.plus ? ' number:forced-exponent-sign="true"' : ''}/>`;
			i = tokens.length;
			break;
		} else if (t.t === 'digit' || t.t === 'point' || t.t === 'comma') {
			const n = numberElement(tokens, i);
			xml += n.xml;
			i = n.end - 1;
		}
	}
	return { kind, xml: color + xml, elapsed: false };
}

/** Allocates the data styles of a document; call `emit` for the markup. */
export class NumberStyleWriter {
	constructor(private readonly prefix = 'N') {}

	private readonly names = new Map<string, string>();
	readonly xml: string[] = [];
	private counter = 0;

	private wrap(name: string, section: Section, extra = ''): string {
		const body = sectionXml(section);
		const overflow = body.elapsed ? ' number:truncate-on-overflow="false"' : '';
		this.xml.push(
			`<number:${body.kind} style:name="${name}"${overflow}>${body.xml}${extra}</number:${body.kind}>`,
		);
		return body.kind;
	}

	/** The data style name of `code`, undefined for General. The kind of its first section is returned too. */
	styleFor(
		code: string,
	): { name: string; kind: 'date' | 'time' | 'percent' | 'number' | 'text' } | undefined {
		if (code === 'General' || code.trim() === '') return undefined;
		const known = this.names.get(code);
		const sections = splitSections(code)
			.slice(0, 4)
			.map((s) => tokenizeSection(s));
		const first = sections[0];
		if (!first) return undefined;
		const kind =
			first.kind === 'date'
				? first.tokens.some(
						(t) =>
							t.t === 'date' &&
							/^(?:y|m{1,5}|d{1,4}|e)/.test(t.part) &&
							t.part !== 'min' &&
							t.part !== 'mmin',
					)
					? 'date'
					: 'time'
				: first.kind === 'text'
					? 'text'
					: first.tokens.some((t) => t.t === 'percent')
						? 'percent'
						: 'number';
		if (known) return { name: known, kind };
		const name = `${this.prefix}${++this.counter}`;
		this.names.set(code, name);
		const numeric = sections.filter((s) => s.kind !== 'text').slice(0, 3);
		if (numeric.length <= 1) this.wrap(name, numeric[0] ?? first);
		else {
			const [pos, neg, zero] = numeric as [Section, Section, Section | undefined];
			const maps: string[] = [];
			const base = zero ?? neg;
			const posName = `${name}P0`;
			this.wrap(posName, pos);
			if (zero) {
				const negName = `${name}P1`;
				this.wrap(negName, neg);
				maps.push(
					`<style:map style:condition="value()&gt;0" style:apply-style-name="${posName}"/>`,
					`<style:map style:condition="value()&lt;0" style:apply-style-name="${negName}"/>`,
				);
			} else
				maps.push(
					`<style:map style:condition="value()&gt;=0" style:apply-style-name="${posName}"/>`,
				);
			this.wrap(name, base, maps.join(''));
		}
		return { name, kind };
	}
}
