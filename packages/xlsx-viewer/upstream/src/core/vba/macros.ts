/**
 * The procedures of a module and the macros of a project, as the VBA editor's procedure box and
 * the host's Macros dialog list them. The parsing and the host's listing rules are the VBA
 * language front end's (`listProcedures`); this maps them to the model's own plain types, with
 * lines counted in the code the editor shows (the header attributes left out).
 */
import { listProcedures, type MacroHost, type ProcedureInfo } from 'vba-interpreter/lang';
import type { VbaHostProduct, VbaModuleKind } from './types';
import type { ExcelMacroOptions } from './excel-options';

/** How a procedure runs without the user starting it (see `VbaProcedureInfo.autoExec`). */
export interface VbaAutoExecInfo {
	/** `auto-macro` (Auto_Open, AutoOpen), `document-event` (Workbook_Open), and the two others. */
	readonly kind: 'auto-macro' | 'document-event' | 'withevents-handler' | 'control-event';
	/** The object (`Workbook`, `Document`, a control, the module) and its event or macro name. */
	readonly object: string;
	readonly event: string;
}

/** One procedure of a module. */
export interface VbaProcedureInfo {
	readonly name: string;
	readonly kind: 'Sub' | 'Function' | 'Property Get' | 'Property Let' | 'Property Set';
	readonly scope: 'Public' | 'Private' | 'Friend';
	/** 1-based line of its declaration in the module's code (header attributes excluded). */
	readonly line: number;
	/** Last line occupied by this procedure, including its End statement. */
	readonly endLine?: number;
	/** The number of parameters it declares. */
	readonly parameters: number;
	/** Whether the host's Macros dialog lists it. */
	readonly isMacro: boolean;
	/** The name the Macros dialog shows, when it lists it (`ThisWorkbook.Foo` or `Foo`). */
	readonly macroName?: string;
	readonly autoExec?: VbaAutoExecInfo;
}

/** One entry of the Macros dialog. */
export interface VbaMacroInfo {
	/** The name the dialog shows: `Foo`, or `ThisWorkbook.Foo` for an Excel document module. */
	readonly name: string;
	/** The name a run takes: always `Module.Procedure`. */
	readonly qualifiedName: string;
	readonly module: string;
	readonly procedure: string;
	readonly description?: string;
	/** Excel's Ctrl+letter shortcut. An uppercase letter also requires Shift. */
	readonly shortcut?: string;
}

const KINDS: Record<ProcedureInfo['kind'], VbaProcedureInfo['kind']> = {
	Sub: 'Sub',
	Function: 'Function',
	PropertyGet: 'Property Get',
	PropertyLet: 'Property Let',
	PropertySet: 'Property Set',
};

/**
 * The procedures of one module's code, under the host's Macros dialog rules. Code the parser
 * cannot take within its own limits lists nothing (the module then has no macros to offer).
 */
export function listVbaProcedures(
	code: string,
	module: { readonly name: string; readonly kind: VbaModuleKind; readonly basic?: boolean },
	host: VbaHostProduct,
): VbaProcedureInfo[] {
	let infos: ProcedureInfo[];
	try {
		infos = listProcedures(code, {
			moduleKind: module.kind,
			moduleName: module.name,
			...(module.basic ? { parse: { basic: true } } : {}),
			host: host satisfies MacroHost,
		});
	} catch {
		return [];
	}
	return infos.map((info) => ({
		name: info.name,
		kind: KINDS[info.kind],
		scope: info.scope,
		line: info.span.start.line,
		endLine: info.span.end.line,
		parameters: info.parameters.length,
		isMacro: info.isMacro,
		...(info.macroName ? { macroName: info.macroName } : {}),
		...(info.autoExec
			? {
					autoExec: {
						kind: info.autoExec.kind,
						object: info.autoExec.object,
						event: info.autoExec.event,
					},
				}
			: {}),
	}));
}

/** The Macros dialog entries of one module's procedures (see `listVbaProcedures`). */
export function macrosOf(
	module: string,
	procedures: readonly VbaProcedureInfo[],
	options?: (line: number) => ExcelMacroOptions | undefined,
): VbaMacroInfo[] {
	const macros: VbaMacroInfo[] = [];
	for (const procedure of procedures)
		if (procedure.isMacro)
			macros.push({
				name: procedure.macroName ?? procedure.name,
				qualifiedName: `${module}.${procedure.name}`,
				module,
				procedure: procedure.name,
				...options?.(procedure.line),
			});
	return macros;
}
