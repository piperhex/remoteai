/**
 * The Macros dialog's decisions as pure functions: the order macros are listed in, which macros
 * the typed name shows, which one it names, and whether each command is available (with the reason
 * when it is not).
 *
 * @module vba/macros-model
 */
import { isVbaReservedWord } from './reserved';
import type { VbaTranslate } from './strings/index';
import type { VbaMacroEntry, VbaMacrosModel } from './types';

/** A VBA identifier: a letter, then letters, decimal digits and underscores. */
const IDENTIFIER = /^\p{L}[\p{L}\p{Nd}_]*$/u;

/** A macro name VBA accepts: an identifier of at most 255 characters, not a reserved word. */
export function isVbaMacroName(name: string): boolean {
	return name.length <= 255 && IDENTIFIER.test(name) && !isVbaReservedWord(name);
}

/**
 * A module name VBA accepts: an identifier of at most 31 characters, not a reserved word and not
 * the name of the project it is in (`project`, compared without case).
 */
export function isVbaModuleName(name: string, project = ''): boolean {
	return (
		name.length <= 31 &&
		IDENTIFIER.test(name) &&
		!isVbaReservedWord(name) &&
		name.toLowerCase() !== project.toLowerCase()
	);
}

/** A shortcut key Excel's Macro Options accepts: empty, or one letter. */
export function isVbaShortcut(key: string): boolean {
	return key === '' || /^\p{L}$/u.test(key);
}

const fold = (text: string) => text.toLocaleLowerCase();

/** The macros in the order Office lists them: by name, then by qualified name, ignoring case. */
export function sortMacros(macros: readonly VbaMacroEntry[]): VbaMacroEntry[] {
	const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
	return [...macros].sort(
		(a, b) =>
			collator.compare(a.name, b.name) || collator.compare(a.qualifiedName, b.qualifiedName),
	);
}

/** What the list shows for `macro`: its name, or its qualified name when another has that name. */
export function macroLabel(macro: VbaMacroEntry, macros: readonly VbaMacroEntry[]): string {
	const name = fold(macro.name);
	const shared = macros.some((other) => other !== macro && fold(other.name) === name);
	return shared ? macro.qualifiedName : macro.name;
}

/** The macros whose name (or qualified name) starts with `typed`, case-insensitively; all when empty. */
export function filterMacros(
	macros: readonly VbaMacroEntry[],
	typed: string,
): readonly VbaMacroEntry[] {
	const query = fold(typed.trim());
	if (!query) return macros;
	return macros.filter(
		(macro) => fold(macro.name).startsWith(query) || fold(macro.qualifiedName).startsWith(query),
	);
}

/**
 * The macro `typed` names (case-insensitive), or null. `picked`, the entry the user chose in the
 * list, wins while the text still names it, so of two macros called `Foo` the chosen one is meant;
 * otherwise a qualified name (`Module2.Foo`) wins over a plain one.
 */
export function matchMacro(
	macros: readonly VbaMacroEntry[],
	typed: string,
	picked: VbaMacroEntry | null = null,
): VbaMacroEntry | null {
	const query = fold(typed.trim());
	if (!query) return null;
	if (picked && macros.includes(picked))
		if (fold(picked.name) === query || fold(picked.qualifiedName) === query) return picked;
	return (
		macros.find((macro) => fold(macro.qualifiedName) === query) ??
		macros.find((macro) => fold(macro.name) === query) ??
		null
	);
}

/** A command's state: `enabled`, or disabled with an optional reason to show and announce. */
export interface VbaCommandState {
	enabled: boolean;
	reason?: string;
}

export interface VbaMacrosCommands {
	run: VbaCommandState;
	stepInto: VbaCommandState;
	edit: VbaCommandState;
	create: VbaCommandState;
	delete: VbaCommandState;
	options: VbaCommandState;
}

const on: VbaCommandState = { enabled: true };
const off = (reason?: string): VbaCommandState =>
	reason ? { enabled: false, reason } : { enabled: false };

/** Each command's state for the typed name (and the entry picked in the list, if any). */
export function macrosCommands(
	model: VbaMacrosModel,
	typed: string,
	t: VbaTranslate,
	picked: VbaMacroEntry | null = null,
): VbaMacrosCommands {
	const match = matchMacro(model.macros, typed, picked);
	const name = typed.trim();
	const runReason = model.disabledReason ?? t('macrosDisabled');
	const editReason = model.editDisabledReason ?? model.disabledReason ?? t('macrosDisabled');
	const editable = (needsMatch: boolean): VbaCommandState => {
		if (!model.canEdit) return off(editReason);
		if (needsMatch && match?.readOnly) return off();
		return needsMatch && !match ? off() : on;
	};
	let create: VbaCommandState;
	if (!model.canEdit) create = off(editReason);
	else if (!name || match) create = off(match ? t('createNeedsNewName') : undefined);
	else if (!isVbaMacroName(name)) create = off(t('invalidMacroName'));
	else create = on;
	return {
		run: !model.canRun ? off(runReason) : match ? on : off(),
		stepInto: !model.canDebug
			? off(model.editDisabledReason ?? t('stepIntoUnavailable'))
			: !model.canRun
				? off(runReason)
				: match
					? on
					: off(),
		edit: editable(true),
		create,
		delete: editable(true),
		options: editable(true),
	};
}
