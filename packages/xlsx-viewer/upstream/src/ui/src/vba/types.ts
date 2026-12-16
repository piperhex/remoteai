/**
 * The view models the shared VBA elements render. The host (a product's macro session) fills
 * them from its VBA project model and language service; the elements know nothing about the
 * parser, the codec or the runtime, so every list, token and diagnostic arrives from outside.
 *
 * @module vba/types
 */

/** What a module is, as the Project Explorer groups it. */
export type VbaModuleKind = 'document' | 'standard' | 'class' | 'form';

/** One macro the Macros dialog lists: a public, parameterless `Sub` the host found. */
export interface VbaMacroEntry {
	/** What the list shows and the name box matches, for example `Foo` or `Module1.Foo`. */
	name: string;
	/** The name the host runs, for example `Module1.Foo` or `'Book2.xlsm'!Module1.Foo`. */
	qualifiedName: string;
	/** The module that declares it. */
	module: string;
	readOnly?: boolean;
	description?: string;
	/** The macro's shortcut letter (Ctrl+letter; an uppercase letter means Ctrl+Shift+letter). */
	shortcut?: string;
}

/** A choice of the "Macros in" picker (All Open Workbooks, This Workbook, Normal.dotm...). */
export interface VbaMacroScope {
	id: string;
	label: string;
}

/** Everything the Macros dialog shows. */
export interface VbaMacrosModel {
	macros: readonly VbaMacroEntry[];
	scopes: readonly VbaMacroScope[];
	/** The selected scope's id; the first scope when unset. */
	scope?: string;
	/** Running is allowed (macros enabled, a runtime available). */
	canRun: boolean;
	/** The host accepts Step Into for this project. Disabled by default. */
	canDebug?: boolean;
	/** The project can be changed (Edit, Create, Delete, Options). */
	canEdit: boolean;
	/** Why Run (and with `canEdit` false, the editing commands) is unavailable, already translated. */
	disabledReason?: string;
	/** Why editing is unavailable, when it differs from `disabledReason` (a locked project, say). */
	editDisabledReason?: string;
	/** The product can save macro descriptions. Default true. */
	hasOptions?: boolean;
	/** The product can also assign keyboard shortcuts. Default true. */
	hasShortcuts?: boolean;
	/** The macro the name box starts with. */
	selected?: string;
}

/** A procedure of the code pane's procedure drop-down. */
export interface VbaProcedureEntry {
	name: string;
	/** 1-based line of the procedure's first line (its `Sub`/`Function`/`Property` line). */
	line: number;
	/** `Sub`, `Function`, `Property Get`, ...: shown after the name when set. */
	kind?: string;
	/**
	 * The object whose event this procedure handles (`Workbook` for `Workbook_Open`): the Object box
	 * lists it, and the Procedure box shows the procedure under it without the `Workbook_` prefix.
	 * Leave it out for a procedure of "(General)".
	 */
	object?: string;
}

export type VbaDiagnosticSeverity = 'error' | 'warning' | 'info';

/** A compile or analysis problem the host found; lines and columns are 1-based. */
export interface VbaDiagnosticEntry {
	message: string;
	line: number;
	column: number;
	severity: VbaDiagnosticSeverity;
	/** Characters the squiggle covers; to the end of the word at `column` when unset. */
	length?: number;
}

/** The token kinds a host highlighter reports. */
export type VbaTokenKind =
	| 'keyword'
	| 'type'
	| 'identifier'
	| 'number'
	| 'string'
	| 'date'
	| 'comment'
	| 'operator'
	| 'punctuation'
	| 'directive'
	| 'continuation'
	| 'header'
	| 'invalid';

/** A highlighted range of the source: `start` inclusive, `end` exclusive, UTF-16 offsets. */
export interface VbaToken {
	kind: VbaTokenKind;
	start: number;
	end: number;
}

/**
 * The host's syntax highlighter. The editor calls it with the lines it is about to draw (a
 * window of a few dozen lines, always starting at the start of a logical line), never the whole
 * module on a keystroke, so its cost does not grow with the module.
 */
export type VbaHighlighter = (source: string) => readonly VbaToken[];

/** One module of the project the editor shows. */
export interface VbaEditorModule {
	/** Stable id; the events report it. */
	id: string;
	name: string;
	kind: VbaModuleKind;
	source: string;
	readOnly?: boolean;
	procedures?: readonly VbaProcedureEntry[];
	diagnostics?: readonly VbaDiagnosticEntry[];
}

/** A Project Explorer folder: the host names it ("Microsoft Excel Objects", "Modules"...). */
export interface VbaEditorGroup {
	kind: VbaModuleKind;
	label: string;
}

/** The project the editor shows. */
export interface VbaEditorProject {
	/** Show the debugger for this project's visible source. */
	canDebug?: boolean;
	/** The project's name (`VBAProject`) and the document it belongs to, for the tree's root. */
	name: string;
	document?: string;
	groups: readonly VbaEditorGroup[];
	modules: readonly VbaEditorModule[];
	/** A locked (password protected) project: no module is listed or shown. */
	locked?: boolean;
	/** The code can be read but not changed (a read-only document, a signed project...). */
	readOnly?: boolean;
	/** Why the project is read-only, already translated. */
	readOnlyReason?: string;
}

/** What the trust bar warns about. */
export type VbaTrustKind = 'disabled' | 'signed-untrusted' | 'suspicious' | 'internet';

/** The trust bar's content. */
export interface VbaTrustModel {
	kind: VbaTrustKind;
	/** Signer of a signed project, shown for `signed-untrusted`. */
	publisher?: string;
	/** Translated text that replaces the default message (the host's own "from the internet" text). */
	message?: string;
	/** Procedures that would run on their own once content is enabled (`Workbook_Open`, `AutoOpen`). */
	autoExec?: readonly string[];
}
