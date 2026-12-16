import type { Condition } from './types';

export function numberFormatCondition(content: string): Condition | undefined {
	const match = /^(<=|>=|<>|<|>|=)\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)$/i.exec(content);
	const op = match?.[1];
	switch (op) {
		case '<':
		case '<=':
		case '>':
		case '>=':
		case '=':
		case '<>':
			return { op, value: Number(match?.[2]) };
	}
	return undefined;
}

function matches(c: Condition, value: number): boolean {
	switch (c.op) {
		case '<':
			return value < c.value;
		case '<=':
			return value <= c.value;
		case '>':
			return value > c.value;
		case '>=':
			return value >= c.value;
		case '=':
			return value === c.value;
		case '<>':
			return value !== c.value;
	}
}

/** A section that only matches negative numbers supplies its own sign. */
const onlyNegative = (c: Condition): boolean =>
	(c.op === '<' && c.value <= 0) || (c.op === '<=' && c.value < 0) || (c.op === '=' && c.value < 0);

/** Picks a numeric section. An undefined result means that no section applies. */
export function chooseNumberFormatSection<T extends { condition?: Condition | undefined }>(
	[s1, s2, s3]: readonly T[],
	value: number,
	conditional: boolean,
): { section: T; abs: boolean } | undefined {
	if (!s1) return undefined;
	if (!conditional) {
		if (value > 0 || !s2) return { section: s1, abs: false };
		if (value < 0) return { section: s2, abs: true };
		return { section: s3 ?? s1, abs: false };
	}
	const c1 = s1.condition;
	const c2 = s2?.condition;
	if (!c1 || matches(c1, value)) return { section: s1, abs: c1 ? onlyNegative(c1) : false };
	if (!s2) return undefined;
	if (c2) {
		if (matches(c2, value)) return { section: s2, abs: onlyNegative(c2) };
		return s3 ? { section: s3, abs: false } : undefined;
	}
	if (s3) return value < 0 ? { section: s2, abs: true } : { section: s3, abs: false };
	return { section: s2, abs: value < 0 && c1.op !== '=' && c1.value <= 0 };
}
