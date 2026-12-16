import { DEFAULT_VBA_MODEL_LIMITS } from '../limits';
import type { VbaRunModule } from './protocol';
import { VBA_NAME, VbaProtocolError } from './wire';

/** Only a complete, unambiguous option header can select VBA compatibility.
 * Never look inside strings, procedure bodies or conditional branches for
 * an instruction to change the language. Plain Basic is the file default. */
export function detectedBasicModule(name: string, source: string): VbaRunModule {
	if (!VBA_NAME.test(name)) throw new VbaProtocolError('Invalid module name.');
	if (source.length > DEFAULT_VBA_MODEL_LIMITS.maxModuleChars)
		throw new VbaProtocolError('The module exceeds the source limit.');
	let directive: number | undefined;
	let compatible = false;
	let vba = false;
	let header = true;
	for (const match of source.matchAll(/^[^\r\n]+/gm)) {
		const line = match[0].trim();
		if (!line || /^(?:'|rem(?:\s|$))/i.test(line)) continue;
		if (/^option[ \t]+vbasupport\b/i.test(line)) {
			const option = /^option[ \t]+vbasupport[ \t]+([01])[ \t]*(?:'.*)?$/i.exec(line);
			if (!header || directive !== undefined || !option)
				throw new VbaProtocolError('Expected one valid Option VBASupport directive in the header.');
			directive = match.index;
			vba = option[1] === '1';
			continue;
		}
		if (/^option[ \t]+compatible\b/i.test(line)) {
			if (!header || compatible || !/^option[ \t]+compatible[ \t]*(?:'.*)?$/i.test(line))
				throw new VbaProtocolError('Expected one valid Option Compatible directive in the header.');
			compatible = true;
			continue;
		}
		if (
			!/^option[ \t]+(?:explicit|base[ \t]+[01]|compare[ \t]+(?:text|binary))[ \t]*(?:'.*)?$/i.test(
				line,
			)
		)
			header = false;
	}
	if (!vba || directive === undefined) return { name, kind: 'standard', dialect: 'basic', source };
	if (compatible)
		throw new VbaProtocolError('Option Compatible cannot be combined with Option VBASupport 1.');
	// Comment out only the recognized header for the VBA parser. Preserve
	// every line number and character offset in the original source.
	const code = source.replace(/^\ufeff/, ' ');
	return {
		name,
		kind: 'standard',
		source: code.slice(0, directive) + "'" + code.slice(directive + 1),
	};
}

/** Select the interpreter's plain Basic mode without changing the original source. */
export function plainBasicModule(name: string, source: string): VbaRunModule {
	const module = detectedBasicModule(name, source);
	if (!module.dialect) throw new VbaProtocolError('Use basicVbaModule for Option VBASupport 1.');
	return module;
}

/** Adapt explicitly supplied, VBA-compatible Basic source for the runner. */
export function basicVbaModule(name: string, source: string): VbaRunModule {
	const module = detectedBasicModule(name, source);
	if (module.dialect)
		throw new VbaProtocolError('Expected Option VBASupport 1 before module declarations.');
	return module;
}
