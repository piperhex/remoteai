/**
 * Checks every message of the run protocol before it is acted on: the Worker checks what the
 * page sends, the page checks what the Worker sends. A message that fails is a `VbaProtocolError`;
 * nothing in it is used. Sizes are bounded by the message's own meter.
 */
import {
	DEFAULT_VBA_RUN_LIMITS,
	type VbaHostClass,
	type VbaHostMember,
	type VbaLoadRequest,
	type VbaPageMessage,
	type VbaRunDiagnostic,
	type VbaRunLimits,
	type VbaRunModule,
	type VbaRunProcedure,
	type VbaRunResult,
	type VbaWorkerMessage,
} from './protocol';
import {
	DEFAULT_WIRE_BUDGET,
	VBA_NAME,
	VbaProtocolError,
	WireMeter,
	checkWireObject,
	checkWireValue,
	checkWireValues,
} from './wire';

import { debugPause, debugSettings } from './debug';

const MIB = 1024 * 1024;
/** What a load may carry: the model's own source limits, with room for the rest. */
const LOAD_BUDGET = { ...DEFAULT_WIRE_BUDGET, maxChars: 40 * MIB };
const MAX_MODULES = 1024;
const MAX_MODULE_CHARS = 2 * MIB;
const MAX_CLASSES = 1024;
const MAX_MEMBERS = 4096;
const MAX_LIST = 4096;
const MAX_TEXT = 64 * 1024;
const MODULE_KINDS = new Set(['standard', 'class', 'document', 'form']);
const STATUSES = new Set([
	'completed',
	'end',
	'stop',
	'compile',
	'runtime',
	'limit',
	'cancel',
	'stopped',
]);

const fail = (message: string): never => {
	throw new VbaProtocolError(message);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: fail(`${what} must be an object.`);
const list = (value: unknown, what: string, max = MAX_LIST): unknown[] =>
	Array.isArray(value) && value.length <= max
		? value
		: fail(`${what} must be a list of at most ${max}.`);
const counter = (value: unknown, what: string): number =>
	Number.isSafeInteger(value) && (value as number) >= 0
		? (value as number)
		: fail(`${what} must be a counter.`);
const whole = (value: unknown, what: string, min: number, max: number): number =>
	Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
		? (value as number)
		: fail(`${what} must be a whole number from ${min} to ${max}.`);
const flag = (value: unknown, what: string): boolean | undefined =>
	value === undefined || typeof value === 'boolean'
		? value
		: fail(`${what} must be true or false.`);
const identifier = (value: unknown, what: string, meter: WireMeter): string => {
	const text = meter.text(value, what, 255);
	return VBA_NAME.test(text) ? text : fail(`${what} must be a VBA name.`);
};
/** A procedure or `Module.Procedure` name. */
const qualified = (value: unknown, what: string, meter: WireMeter): string => {
	const text = meter.text(value, what, 511);
	const parts = text.split('.');
	return parts.length <= 2 && parts.every((part) => VBA_NAME.test(part))
		? text
		: fail(`${what} is not a procedure name.`);
};

function checkMember(value: unknown, meter: WireMeter): VbaHostMember {
	const m = record(value, 'A member');
	const params =
		m.params === undefined
			? undefined
			: list(m.params, 'Parameters', 64).map((p) => identifier(p, 'A parameter', meter));
	const out: { -readonly [K in keyof VbaHostMember]: VbaHostMember[K] } = {
		name: identifier(m.name, 'A member name', meter),
	};
	for (const access of ['get', 'let', 'set', 'call'] as const) {
		const allowed = flag(m[access], `Member access ${access}`);
		if (allowed !== undefined) out[access] = allowed;
	}
	if (params) out.params = params;
	if (m.required !== undefined) out.required = whole(m.required, 'Required parameters', 0, 64);
	return out;
}

function checkClass(value: unknown, meter: WireMeter): VbaHostClass {
	const c = record(value, 'A host class');
	const members = list(c.members, 'Members', MAX_MEMBERS).map((member) =>
		checkMember(member, meter),
	);
	return {
		name: identifier(c.name, 'A class name', meter),
		members,
		...(c.defaultMember === undefined
			? {}
			: { defaultMember: identifier(c.defaultMember, 'A default member', meter) }),
		...(c.enumerable === undefined
			? {}
			: { enumerable: flag(c.enumerable, 'Enumerable') as boolean }),
	};
}

function checkLimits(value: unknown): VbaRunLimits {
	const l = record(value, 'Limits');
	const out: Record<string, number> = {};
	for (const key of Object.keys(DEFAULT_VBA_RUN_LIMITS) as (keyof VbaRunLimits)[])
		out[key] = whole(l[key], `The limit ${key}`, 0, Number.MAX_SAFE_INTEGER);
	return out as unknown as VbaRunLimits;
}

function checkLoad(m: Record<string, unknown>, meter: WireMeter): VbaLoadRequest {
	const modules = list(m.modules, 'Modules', MAX_MODULES).map((value): VbaRunModule => {
		const module = record(value, 'A module');
		const kind = module.kind;
		if (typeof kind !== 'string' || !MODULE_KINDS.has(kind)) fail('A module kind is unknown.');
		if (module.dialect !== undefined && (module.dialect !== 'basic' || kind !== 'standard'))
			fail('Only standard modules can select the Basic dialect.');
		if (module.basicLibrary !== undefined && kind !== 'standard')
			fail('Basic libraries can only contain standard modules.');
		return {
			...(module.basicLibrary === undefined
				? {}
				: { basicLibrary: identifier(module.basicLibrary, 'A Basic library', meter) }),
			...(module.dialect === 'basic' ? { dialect: 'basic' as const } : {}),
			name: identifier(module.name, 'A module name', meter),
			kind: kind as VbaRunModule['kind'],
			source: meter.text(module.source, 'A module source', MAX_MODULE_CHARS),
		};
	});
	const constants: Record<string, number | string | boolean> = {};
	const given = record(m.constants, 'Constants');
	const keys = Object.keys(given);
	if (keys.length > 256) fail('At most 256 constants.');
	for (const key of keys) {
		const value = given[key];
		identifier(key, 'A constant name', meter);
		if (
			typeof value === 'number'
				? !Number.isFinite(value)
				: typeof value === 'string'
					? value.length > MAX_TEXT
					: typeof value !== 'boolean'
		)
			fail('A constant must be a finite number, short text or true or false.');
		constants[key] = value as number | string | boolean;
	}
	return {
		modules,
		...(flag(m.debugger, 'Debugger') ? { debugger: true as const } : {}),
		...(flag(m.lazyUserForms, 'UserForm lifecycle') ? { lazyUserForms: true as const } : {}),
		classes: list(m.classes, 'Classes', MAX_CLASSES).map((value) => checkClass(value, meter)),
		globals: list(m.globals, 'Globals').map((value) => {
			const g = record(value, 'A global');
			return {
				name: identifier(g.name, 'A global name', meter),
				object: checkWireObject(g.object, meter),
			};
		}),
		...(m.globalObject === undefined
			? {}
			: { globalObject: checkWireObject(m.globalObject, meter) }),
		documentObjects: list(m.documentObjects, 'Document objects').map((value) => {
			const d = record(value, 'A document object');
			return {
				module: identifier(d.module, 'A module name', meter),
				object: checkWireObject(d.object, meter),
			};
		}),
		constants,
		projectName: identifier(m.projectName, 'The project name', meter),
		limits: checkLimits(m.limits),
	};
}

/** Checks a message the page sent (the Worker's side). */
export function parsePageMessage(data: unknown): VbaPageMessage {
	const m = record(data, 'A message');
	const meter = new WireMeter(m.type === 'load' ? LOAD_BUDGET : DEFAULT_WIRE_BUDGET);
	switch (m.type) {
		case 'load':
			return { type: 'load', id: counter(m.id, 'id'), ...checkLoad(m, meter) };
		case 'run':
			return {
				type: 'run',
				id: counter(m.id, 'id'),
				...(m.debug === undefined ? {} : { debug: debugSettings(m.debug, meter) }),
				procedure: qualified(m.procedure, 'The procedure', meter),
				args: checkWireValues(m.args, meter),
			};
		case 'event':
			return {
				type: 'event',
				id: counter(m.id, 'id'),
				object: identifier(m.object, 'The event object', meter),
				event: identifier(m.event, 'The event', meter),
				args: checkWireValues(m.args, meter),
			};
		case 'immediate':
			return {
				type: 'immediate',
				id: counter(m.id, 'id'),
				code: meter.text(m.code, 'Immediate code', MAX_TEXT),
			};
		case 'reset':
			return { type: 'reset', id: counter(m.id, 'id') };
		case 'cancel':
			return { type: 'cancel' };
		case 'break':
			return { type: 'break', id: counter(m.id, 'id') };
		case 'reply': {
			const call = counter(m.call, 'call');
			if (m.ok === true) {
				const events =
					m.events === undefined
						? undefined
						: list(m.events, 'Host events', 16).map((item) => {
								const e = record(item, 'A host event');
								const modal = flag(e.modal, 'Modal form');
								if (modal && e.event !== 'Activate') fail('Expected a UserForm activation.');
								const args = checkWireValues(e.args, meter);
								const prefix =
									e.prefix === undefined
										? undefined
										: identifier(e.prefix, 'A control name', meter);
								if (
									prefix &&
									(prefix.length > 40 ||
										modal ||
										args.length ||
										(e.event !== 'Click' && e.event !== 'Change'))
								)
									fail('Expected a UserForm control event.');
								return {
									...(modal ? { modal: true as const } : {}),
									...(prefix ? { prefix } : {}),
									module: identifier(e.module, 'A module name', meter),
									event: identifier(e.event, 'An event name', meter),
									args,
								};
							});
				return {
					type: 'reply',
					call,
					ok: true,
					...(events ? { events } : {}),
					...(m.value === undefined ? {} : { value: checkWireValue(m.value, meter) }),
				};
			}
			if (m.ok !== false) fail('A reply says whether it succeeded.');
			const error = record(m.error, 'A reply error');
			return {
				type: 'reply',
				call,
				ok: false,
				error: {
					number: whole(error.number, 'An error number', -0x80000000, 0xffffffff),
					description: meter.text(error.description, 'An error description', MAX_TEXT),
				},
			};
		}
	}
	return fail('Unknown message type.');
}

function checkResult(value: unknown, meter: WireMeter): VbaRunResult {
	const r = record(value, 'A result');
	if (typeof r.status !== 'string' || !STATUSES.has(r.status)) fail('A result status is unknown.');
	const out: Record<string, unknown> = {
		status: r.status,
		ok: flag(r.ok, 'ok') ?? fail('A result says whether it succeeded.'),
	};
	if (r.value !== undefined) out.value = checkWireValue(r.value, meter);
	if (r.message !== undefined) out.message = meter.text(r.message, 'A result message', MAX_TEXT);
	if (r.steps !== undefined) out.steps = counter(r.steps, 'steps');
	if (r.error !== undefined) {
		const e = record(r.error, 'A run error');
		const error: Record<string, unknown> = {
			number: whole(e.number, 'An error number', -0x80000000, 0xffffffff),
			description: meter.text(e.description, 'An error description', MAX_TEXT),
		};
		for (const key of ['source', 'module', 'procedure'] as const)
			if (e[key] !== undefined) error[key] = meter.text(e[key], `An error ${key}`, 1024);
		for (const key of ['line', 'column'] as const)
			if (e[key] !== undefined) error[key] = counter(e[key], key);
		out.error = error;
	}
	return out as unknown as VbaRunResult;
}

/** Checks a message the Worker sent (the page's side). */
export function parseWorkerMessage(data: unknown): VbaWorkerMessage {
	const m = record(data, 'A message');
	const meter = new WireMeter();
	switch (m.type) {
		case 'ready':
			return { type: 'ready', protocol: counter(m.protocol, 'protocol') };
		case 'loaded':
			return {
				type: 'loaded',
				...(flag(m.debugger, 'Debugger') ? { debugger: true as const } : {}),
				...(flag(m.modal, 'Modal forms') ? { modal: true as const } : {}),
				...(flag(m.lazyUserForms, 'UserForm lifecycle') ? { lazyUserForms: true as const } : {}),
				id: counter(m.id, 'id'),
				diagnostics: list(m.diagnostics, 'Diagnostics').map((value): VbaRunDiagnostic => {
					const d = record(value, 'A diagnostic');
					return {
						module: meter.text(d.module, 'A diagnostic module', 255),
						message: meter.text(d.message, 'A diagnostic message', MAX_TEXT),
						code: meter.text(d.code, 'A diagnostic code', 255),
						severity:
							d.severity === 'warning'
								? 'warning'
								: d.severity === 'error'
									? 'error'
									: fail('A severity is unknown.'),
						line: counter(d.line, 'line'),
						column: counter(d.column, 'column'),
					};
				}),
				procedures: list(m.procedures, 'Procedures', 65536).map((value): VbaRunProcedure => {
					const p = record(value, 'A procedure');
					return {
						module: meter.text(p.module, 'A procedure module', 255),
						name: meter.text(p.name, 'A procedure name', 255),
						kind: meter.text(p.kind, 'A procedure kind', 32),
						isMacro: flag(p.isMacro, 'isMacro') ?? false,
						...(p.macroName === undefined
							? {}
							: { macroName: meter.text(p.macroName, 'A macro name', 511) }),
						canRun: flag(p.canRun, 'canRun') ?? false,
					};
				}),
			};
		case 'result':
			return {
				type: 'result',
				id: counter(m.id, 'id'),
				result: checkResult(m.result, meter),
				...(m.args === undefined ? {} : { args: checkWireValues(m.args, meter) }),
			};
		case 'host': {
			const op = m.op;
			if (op !== 'get' && op !== 'let' && op !== 'set' && op !== 'call' && op !== 'enumerate')
				return fail('A host operation is unknown.');
			const member = m.member === '' ? '' : identifier(m.member, 'A member', meter);
			const object =
				checkWireObject({ t: 'object', id: m.object }, meter).id ??
				fail('A host call needs an object.');
			return {
				type: 'host',
				call: counter(m.call, 'call'),
				object,
				op,
				member,
				args: checkWireValues(m.args, meter),
				...(m.value === undefined ? {} : { value: checkWireValue(m.value, meter) }),
			};
		}
		case 'ui': {
			const call = counter(m.call, 'call');
			if (m.kind === 'debugger')
				return { type: 'ui', kind: 'debugger', call, pause: debugPause(m.pause, meter) };
			if (m.kind === 'form-unload')
				return {
					type: 'ui',
					call,
					kind: 'form-unload',
					module: identifier(m.module, 'A form module', meter),
					object:
						checkWireObject({ t: 'object', id: m.object }, meter).id ??
						fail('Expected a UserForm object.'),
				};
			if (m.kind === 'form')
				return {
					type: 'ui',
					call,
					kind: 'form',
					module: identifier(m.module, 'A form module', meter),
				};
			const prompt = meter.text(m.prompt, 'A prompt', MAX_TEXT);
			const title = meter.text(m.title, 'A title', 1024);
			if (m.kind === 'msgbox')
				return {
					type: 'ui',
					call,
					kind: 'msgbox',
					prompt,
					title,
					buttons: whole(m.buttons, 'Buttons', 0, 0xffffffff),
				};
			if (m.kind === 'inputbox')
				return {
					type: 'ui',
					call,
					kind: 'inputbox',
					prompt,
					title,
					default: meter.text(m.default, 'A default', MAX_TEXT),
				};
			return fail('A UI request is unknown.');
		}
		case 'debug':
			return { type: 'debug', text: meter.text(m.text, 'Debug text', MAX_TEXT) };
		case 'fault':
			return { type: 'fault', message: meter.text(m.message, 'A fault', MAX_TEXT) };
	}
	return fail('Unknown message type.');
}
