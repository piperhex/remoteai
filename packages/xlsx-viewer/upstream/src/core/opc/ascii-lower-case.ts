function isUpperAscii(code: number): boolean {
	if (code >= 65) return code <= 90;
	return false;
}

/** Maps A-Z only. `toLowerCase` also folds non-ASCII letters, which OPC keeps distinct. */
export function asciiLowerCase(value: string): string {
	let i = 0;
	while (i < value.length) {
		if (isUpperAscii(value.charCodeAt(i))) break;
		i += 1;
	}
	if (i === value.length) return value;

	let out = value.slice(0, i);
	while (i < value.length) {
		const code = value.charCodeAt(i);
		out += isUpperAscii(code) ? String.fromCharCode(code + 32) : value.charAt(i);
		i += 1;
	}
	return out;
}
