/**
 * The messages between the page and the macro Worker (protocol version 1). The page loads a
 * project, runs procedures and fires events; the Worker asks the page for host object members and
 * for MsgBox and InputBox answers, and streams Debug.Print text. Requests carry an `id` (page) or
 * `call` (Worker) number their answer repeats.
 */
import type { VbaModuleKind } from '../types';
import type { VbaDebugPause, VbaDebugSettings } from './debug';
import type { VbaWireObject, VbaWireValue } from './wire';

export const VBA_RUN_PROTOCOL = 1;

/** One member a host class allows, and how it may be used. */
export interface VbaHostMember {
	/** The member name; lookups ignore case. */
	readonly name: string;
	readonly get?: boolean;
	readonly let?: boolean;
	readonly set?: boolean;
	/** Callable as a method (a member with only `get` is callable as a Function too). */
	readonly call?: boolean;
	/** Parameter names in order, for named arguments (`What:=`); more arguments raise 450. */
	readonly params?: readonly string[];
	/** Leading parameters that must be given. */
	readonly required?: number;
}

/** The surface of a host class: the only members a macro can reach on its objects. */
export interface VbaHostClass {
	/** What `TypeName` returns (`Range`, `Worksheet`). */
	readonly name: string;
	readonly members: readonly VbaHostMember[];
	/** The default member (`obj(1)` is `obj.Item(1)` for `Item`). */
	readonly defaultMember?: string;
	/** `For Each` over the object is allowed. */
	readonly enumerable?: boolean;
}

/** A module of the program a load compiles. */
export interface VbaRunModule {
	/** Library of an explicitly selected OpenDocument Basic module. */
	readonly basicLibrary?: string;
	/** Explicitly opt a standard module into the portable Basic subset. */
	readonly dialect?: 'basic';
	readonly name: string;
	readonly kind: VbaModuleKind;
	readonly source: string;
}

/** The bounds of one run, enforced in the Worker and, as a backstop, by the page. */
export interface VbaRunLimits {
	/** Most statements one run may execute (one billion). */
	readonly maxSteps: number;
	/**
	 * Time a run may compute, in milliseconds, not counting time waiting for the user in MsgBox
	 * or InputBox or a modal form (30 s). The page stops the Worker when it is passed by `graceMillis`.
	 */
	readonly maxMillis: number;
	/** Wall-clock time a run may take, waits for the user included (30 min). */
	readonly maxWallMillis: number;
	/** Deepest procedure call nesting before error 28 (1000). */
	readonly maxCallDepth: number;
	/** How long past `maxMillis`, or after a cancel, the page waits before it stops the Worker (2 s). */
	readonly graceMillis: number;
	/** Most Debug.Print characters one run sends the page (1 MiB); the rest is dropped. */
	readonly maxDebugChars: number;
}

export const DEFAULT_VBA_RUN_LIMITS: VbaRunLimits = Object.freeze({
	maxSteps: 1_000_000_000,
	maxMillis: 30_000,
	maxWallMillis: 30 * 60_000,
	maxCallDepth: 1000,
	graceMillis: 2000,
	maxDebugChars: 1024 * 1024,
});

/** The program a load sends: the project, the host's objects and the run settings. */
export interface VbaLoadRequest {
	/** Only opt-in pages receive the debugger capability. */
	readonly debugger?: true;
	/** The page accepts the optional UserForm lifecycle protocol. */
	readonly lazyUserForms?: true;
	readonly modules: readonly VbaRunModule[];
	readonly classes: readonly VbaHostClass[];
	/** Objects readable by name from every module (`Application`, `ThisWorkbook`). */
	readonly globals: readonly { readonly name: string; readonly object: VbaWireObject }[];
	/** The object whose members resolve as unqualified names (Excel's `Range`, `Cells`). */
	readonly globalObject?: VbaWireObject;
	/** Document module name and the host object it extends (`ThisWorkbook`, the Workbook). */
	readonly documentObjects: readonly { readonly module: string; readonly object: VbaWireObject }[];
	readonly constants: Readonly<Record<string, number | string | boolean>>;
	readonly projectName: string;
	readonly limits: VbaRunLimits;
}

export type VbaPageMessage =
	| ({ readonly type: 'load'; readonly id: number } & VbaLoadRequest)
	| {
			readonly type: 'run';
			readonly id: number;
			readonly debug?: VbaDebugSettings;
			readonly procedure: string;
			readonly args: readonly VbaWireValue[];
	  }
	| {
			readonly type: 'event';
			readonly id: number;
			readonly object: string;
			readonly event: string;
			readonly args: readonly VbaWireValue[];
	  }
	| { readonly type: 'immediate'; readonly id: number; readonly code: string }
	| { readonly type: 'reset'; readonly id: number }
	| { readonly type: 'cancel' }
	| { readonly type: 'break'; readonly id: number }
	| {
			readonly type: 'reply';
			readonly call: number;
			readonly ok: true;
			readonly events?: readonly VbaHostEvent[];
			readonly value?: VbaWireValue;
	  }
	| {
			readonly type: 'reply';
			readonly call: number;
			readonly ok: false;
			readonly error: { readonly number: number; readonly description: string };
	  };

/** A document event raised by a successful host operation. */
export interface VbaHostEvent {
	/** A UserForm activation with a continuation for the modal Show statement. */
	readonly modal?: true;
	/** A named control of a bound UserForm. */
	readonly prefix?: string;
	readonly module: string;
	readonly event: string;
	readonly args: readonly VbaWireValue[];
}

/** A compile problem, with 1-based positions in the module's whole source. */
export interface VbaRunDiagnostic {
	readonly module: string;
	readonly message: string;
	readonly code: string;
	readonly severity: 'error' | 'warning';
	readonly line: number;
	readonly column: number;
}

/** A procedure of the loaded program. */
export interface VbaRunProcedure {
	readonly module: string;
	readonly name: string;
	readonly kind: string;
	readonly isMacro: boolean;
	readonly macroName?: string;
	/** False when the module (or one it uses) has a compile error. */
	readonly canRun: boolean;
}

/** An error that ended a run (compile errors have number 0). */
export interface VbaRunErrorInfo {
	readonly number: number;
	readonly description: string;
	readonly source?: string;
	readonly module?: string;
	readonly procedure?: string;
	readonly line?: number;
	readonly column?: number;
}

/**
 * How a run ended: the interpreter's statuses (`completed`, `end`, `stop`, `compile`, `runtime`,
 * `limit`, `cancel`) and `stopped`, when the page had to stop the Worker (it then starts a new
 * one: module variables start over, as after `End`).
 */
export interface VbaRunResult {
	readonly status:
		| 'completed'
		| 'end'
		| 'stop'
		| 'compile'
		| 'runtime'
		| 'limit'
		| 'cancel'
		| 'stopped';
	readonly ok: boolean;
	readonly value?: VbaWireValue;
	readonly error?: VbaRunErrorInfo;
	readonly message?: string;
	readonly steps?: number;
}

/** A host object member call the Worker asks the page to make. */
export interface VbaHostRequest {
	readonly object: string;
	readonly op: 'get' | 'let' | 'set' | 'call' | 'enumerate';
	/** The member as the class declares it ('' for the default member, and for `enumerate`). */
	readonly member: string;
	readonly args: readonly VbaWireValue[];
	/** The assigned value of `let` and `set`. */
	readonly value?: VbaWireValue;
}

export type VbaUiRequest =
	| { readonly kind: 'debugger'; readonly pause: VbaDebugPause }
	| { readonly kind: 'form-unload'; readonly module: string; readonly object: string }
	| { readonly kind: 'form'; readonly module: string }
	| {
			readonly kind: 'msgbox';
			readonly prompt: string;
			readonly buttons: number;
			readonly title: string;
	  }
	| {
			readonly kind: 'inputbox';
			readonly prompt: string;
			readonly title: string;
			readonly default: string;
	  };

export type VbaWorkerMessage =
	| { readonly type: 'ready'; readonly protocol: number }
	| {
			readonly type: 'loaded';
			readonly debugger?: true;
			readonly modal?: true;
			readonly lazyUserForms?: true;
			readonly id: number;
			readonly diagnostics: readonly VbaRunDiagnostic[];
			readonly procedures: readonly VbaRunProcedure[];
	  }
	| {
			readonly type: 'result';
			readonly id: number;
			readonly result: VbaRunResult;
			/** For `event`: the arguments after the handler (`Cancel = True`). */
			readonly args?: readonly VbaWireValue[];
	  }
	| ({ readonly type: 'host'; readonly call: number } & VbaHostRequest)
	| ({ readonly type: 'ui'; readonly call: number } & VbaUiRequest)
	| { readonly type: 'debug'; readonly text: string }
	| { readonly type: 'fault'; readonly message: string };
