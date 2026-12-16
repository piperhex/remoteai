import { VbaModelError } from './errors';
import { normalizeVbaCode } from './source';

export interface ExcelMacroOptions {
	readonly description?: string;
	/** Empty clears the shortcut. Case distinguishes Ctrl from Ctrl+Shift. */
	readonly shortcut?: string;
}

const DECLARATION =
	/^[ \t]*(?:(?:Public|Private|Friend)[ \t]+)?(?:Static[ \t]+)?(Sub|Function|Property[ \t]+(?:Get|Let|Set))\b[ \t]*(?:([\p{L}_][\p{L}\p{N}_]*)|(?=\(|$))/iu;
const END = /^[ \t]*End[ \t]+(Sub|Function|Property)\b/i;

function declaration(text: string) {
	const match = DECLARATION.exec(text);
	if (!match) return;
	const kind = match[1]!.toLowerCase().replace(/[ \t]+/g, ' ');
	return { kind, name: match[2] };
}

const keyOf = (kind: string, name: string) => kind + ':' + name.toLowerCase();
const ATTRIBUTE =
	/^([ \t]*Attribute[ \t]+)([\p{L}_][\p{L}\p{N}_]*)\.(VB_\w+(?:\.\w+)*)[ \t]*=([^\r\n]*)$/iu;
const DESCRIPTION = 'vb_description';
const INVOKE = 'vb_procdata.vb_invoke_func';
const INVOCATION = /^"(\p{L}| )?(\\n\d+)"$/u;
const STRING = /^"((?:[^"]|"")*)"$/;

interface Block {
	readonly kind: string;
	readonly name: string;
	readonly lines: readonly string[];
}

/** The editor supplies one opaque identity per undo step, never the module text. */
export interface ProcedureEdit {
	readonly token: object;
	readonly undo: boolean;
}

/** Keep only the deleted attributes. An unrelated new procedure, even with
 * the same name, must never inherit a shortcut or a default-member id. */
export class ProcedureHistory {
	readonly #deleted = new WeakMap<object, Map<number, Block>>();

	remember(token: object, line: number, block: Block): void {
		const removed = this.#deleted.get(token) ?? new Map<number, Block>();
		if (!removed.has(line)) removed.set(line, block);
		this.#deleted.set(token, removed);
	}

	restoring(edit?: ProcedureEdit): ReadonlyMap<number, Block> | undefined {
		return edit?.undo ? this.#deleted.get(edit.token) : undefined;
	}
}

function invalid(message: string): never {
	throw new VbaModelError('invalid-argument', message);
}

function declarationEnd(lines: readonly string[], index: number): number {
	while (index + 1 < lines.length && /[ \t]_[ \t]*$/.test(lines[index]!)) index++;
	return index;
}

/** An ordinary Delete removes the procedure and its attributes. A partial replacement of
 * the declaration must not silently discard the attributes of a body that is still present. */
function removed(lines: readonly string[], start: number, limit: number, kind: string): boolean {
	for (let i = start + 1; i < limit; i++) {
		if (declaration(lines[i]!)) return false;
		const end = END.exec(lines[i]!);
		if (end) return end[1]!.toLowerCase() === kind.split(' ')[0];
	}
	return limit === lines.length;
}

function values(block: Block, key: string): string[] {
	return block.lines.flatMap((line) => {
		const match = ATTRIBUTE.exec(line);
		return match?.[3]?.toLowerCase() === key ? [match[4]!.trim()] : [];
	});
}

function options(block: Block): ExcelMacroOptions {
	const descriptions = values(block, DESCRIPTION);
	const invocations = values(block, INVOKE);
	const description =
		descriptions.length === 1
			? STRING.exec(descriptions[0]!)?.[1]?.replaceAll('""', '"')
			: undefined;
	const shortcut =
		invocations.length === 1 ? INVOCATION.exec(invocations[0]!)?.[1]?.trim() : undefined;
	return { ...(description ? { description } : {}), ...(shortcut ? { shortcut } : {}) };
}

function update(block: Block, change: ExcelMacroOptions): string[] {
	const current = options(block);
	const lines = [...block.lines];
	const replace = (key: string, attribute: string, value: string | undefined) => {
		const index = lines.findIndex((line) => ATTRIBUTE.exec(line)?.[3]?.toLowerCase() === key);
		const entry = `Attribute ${block.name}.${attribute} = "${value}"`;
		if (index < 0) {
			if (value !== undefined) lines.push(entry);
		} else if (value === undefined) lines.splice(index, 1);
		else lines[index] = entry;
	};
	const { description, shortcut } = change;
	if (description !== undefined && description !== (current.description ?? '')) {
		const old = values(block, DESCRIPTION);
		if (old.length > 1 || (old.length && !STRING.test(old[0]!)))
			invalid('The existing description cannot be edited safely.');
		if (typeof description !== 'string' || /[\r\n\0]/.test(description))
			invalid('A macro description must be a single line of text.');
		replace(
			DESCRIPTION,
			'VB_Description',
			description ? description.replaceAll('"', '""') : undefined,
		);
	}
	if (shortcut !== undefined && shortcut !== (current.shortcut ?? '')) {
		if (typeof shortcut !== 'string' || (shortcut && !/^\p{L}$/u.test(shortcut)))
			invalid('A macro shortcut must be one letter.');
		const old = values(block, INVOKE);
		const category = old.length ? INVOCATION.exec(old[0]!)?.[2] : '\\n14';
		if (old.length > 1 || !category) invalid('The existing shortcut cannot be edited safely.');
		replace(INVOKE, 'VB_ProcData.VB_Invoke_Func', (shortcut || ' ') + category);
	}
	return lines;
}

/** VBA stores procedure attributes immediately after the declaration. Keep each group
 * together, including attributes we do not interpret. Keys are visible declaration lines. */
export class VbaProcedureAttributes {
	readonly #blocks = new Map<number, Block>();
	readonly code: string;

	constructor(body: string) {
		if (!/^[ \t]*Attribute[ \t]/im.test(body)) {
			this.code = body;
			return;
		}
		const lines = body.split(/\r\n|\r|\n/);
		const shown: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!;
			shown.push(line);
			// During a rename the user can erase the last letter before typing the new name.
			const item = declaration(line);
			if (!item) continue;
			const end = declarationEnd(lines, i);
			const name = item.name ?? ATTRIBUTE.exec(lines[end + 1] ?? '')?.[2];
			if (!name) continue;
			const start = shown.length;
			while (i < end) shown.push(lines[++i]!);
			const attributes: string[] = [];
			while (i + 1 < lines.length) {
				const match = ATTRIBUTE.exec(lines[i + 1]!);
				if (match?.[2]?.toLowerCase() !== name.toLowerCase()) break;
				attributes.push(lines[++i]!);
			}
			if (attributes.length) this.#blocks.set(start, { kind: item.kind, name, lines: attributes });
		}
		this.code = this.#blocks.size ? shown.join('\r\n') : body;
	}

	optionsAt(line: number): ExcelMacroOptions {
		const block = this.#blocks.get(line);
		return block ? options(block) : {};
	}

	/** Change only this declaration's attributes. Unrelated source stays byte-for-byte intact. */
	withOptions(body: string, line: number, name: string, change: ExcelMacroOptions): string {
		const lines = this.code.split(/\r\n|\r|\n/);
		const item = declaration(lines[line - 1] ?? '');
		if (item?.kind !== 'sub' || item.name?.toLowerCase() !== name.toLowerCase())
			invalid('This macro has an unsupported declaration.');
		const old = this.#blocks.get(line) ?? { kind: item.kind, name, lines: [] };
		const next = update(old, change);
		if (next.length === old.lines.length && next.every((text, i) => text === old.lines[i]))
			return body;
		let after = declarationEnd(lines, line - 1) + 1;
		for (let i = line - 1; i < after; i++) {
			if (lines[i]!.split("'", 1)[0]!.includes(':'))
				invalid('Put the Sub declaration on its own line before changing macro options.');
		}
		for (const [start, block] of this.#blocks) if (start < line) after += block.lines.length;
		const breaks = /\r\n|\r|\n/g;
		let from = 0;
		for (let i = 0; i < after; i++) {
			if (!breaks.exec(body)) invalid('This macro has no separate declaration line.');
			from = breaks.lastIndex;
		}
		let to = from;
		for (let i = 0; i < old.lines.length; i++)
			to = breaks.exec(body) ? breaks.lastIndex : body.length;
		return body.slice(0, from) + normalizeVbaCode(next.join('\r\n')) + body.slice(to);
	}

	/** Match by name when procedures move. An edit confined to one declaration can rename it.
	 * Refuse ambiguous matches instead of copying a shortcut onto another procedure. */
	withCode(code: string, limit: number, history: ProcedureHistory, edit?: ProcedureEdit): string {
		const restoring = history.restoring(edit);
		if (!this.#blocks.size && !restoring?.size) return code;
		const before = this.code.split(/\r\n|\r|\n/);
		const after = code.split('\r\n');
		const declarations = new Map<string, number[]>();
		for (const [index, text] of after.entries()) {
			const item = declaration(text);
			if (!item?.name) continue;
			const key = keyOf(item.kind, item.name);
			const positions = declarations.get(key) ?? [];
			positions.push(index);
			declarations.set(key, positions);
		}
		let first = 0;
		while (first < before.length && before[first] === after[first]) first++;
		let tail = 0;
		while (
			tail < Math.min(before.length, after.length) - first &&
			before[before.length - 1 - tail] === after[after.length - 1 - tail]
		)
			tail++;
		const previous = new Set<string>();
		for (const text of before) {
			const item = declaration(text);
			if (item?.name) previous.add(keyOf(item.kind, item.name));
		}
		const replacementKinds = new Set<string>();
		for (const key of declarations.keys())
			if (!previous.has(key)) replacementKinds.add(key.split(':')[0]!);
		const inserts = new Map<number, string>();
		let length = code.length;
		for (const [line, block] of this.#blocks) {
			const positions = declarations.get(keyOf(block.kind, block.name)) ?? [];
			let at = positions[0];
			if (positions.length > 1) invalid('A procedure with hidden attributes has a duplicate name.');
			if (at === undefined) {
				const start = line - 1;
				const changed = start >= first && start < before.length - tail;
				const entry = declaration(after[start] ?? '');
				if (changed && before.length === after.length && entry?.kind === block.kind) at = start;
				else if (changed && removed(before, start, before.length - tail, block.kind)) {
					if (replacementKinds.has(block.kind))
						invalid('Rename the procedure separately to preserve its hidden attributes.');
					if (edit && !edit.undo) history.remember(edit.token, line, block);
					continue;
				} else
					invalid('Finish renaming or removing the procedure before changing its other lines.');
			}
			const name = declaration(after[at]!)?.name ?? block.name;
			const end = declarationEnd(after, at);
			if (inserts.has(end) || ATTRIBUTE.test(after[end + 1] ?? ''))
				invalid('This edit would overwrite hidden procedure attributes.');
			for (const text of block.lines) {
				length += text.length + 2 + name.length - block.name.length;
				if (length > limit)
					throw new VbaModelError('limit-exceeded', 'The edited module exceeds the source limit.');
			}
			inserts.set(
				end,
				block.lines
					.map((text) =>
						name === block.name
							? text
							: text.replace(
									ATTRIBUTE,
									(whole: string, prefix: string, old: string) =>
										prefix + name + whole.slice(prefix.length + old.length),
								),
					)
					.join('\r\n'),
			);
		}
		for (const [line, block] of restoring ?? []) {
			const item = declaration(after[line - 1] ?? '');
			const end = declarationEnd(after, line - 1);
			if (
				item?.kind !== block.kind ||
				item.name?.toLowerCase() !== block.name.toLowerCase() ||
				declarations.get(keyOf(block.kind, block.name))?.length !== 1 ||
				inserts.has(end) ||
				ATTRIBUTE.test(after[end + 1] ?? '')
			)
				invalid('Cannot restore hidden attributes to a different procedure.');
			const text = block.lines.join('\r\n');
			length += text.length + 2;
			if (length > limit)
				throw new VbaModelError('limit-exceeded', 'The restored module exceeds the source limit.');
			inserts.set(end, text);
		}
		for (const [end, text] of inserts) after[end] += '\r\n' + text;
		return after.join('\r\n');
	}
}
