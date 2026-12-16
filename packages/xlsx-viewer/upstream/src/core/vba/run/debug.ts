import { VBA_NAME, VbaProtocolError, WireMeter } from './wire';

export interface VbaBreakpoint {
	readonly module: string;
	/** The 1-based physical line in the source sent to the Worker. */
	readonly line: number;
}

/** Applies to one explicit run and any procedures it invokes. */
export interface VbaDebugSettings {
	readonly breakOnEntry?: boolean;
	readonly breakpoints?: readonly VbaBreakpoint[];
}

export type VbaDebugCommand = 'continue' | 'stepInto' | 'stepOver' | 'stepOut' | 'stop';

export interface VbaDebugLocation extends VbaBreakpoint {
	readonly procedure: string;
	readonly column: number;
}

/** Copies of scalar data only. Date uses its serial, exact wide numbers use text. */
export interface VbaDebugLocal {
	readonly name: string;
	readonly vt: number;
	readonly value: string | number | boolean | null;
	readonly tailByte?: number;
	readonly truncated?: true;
}

export interface VbaDebugFrame extends VbaDebugLocation {
	readonly locals: readonly VbaDebugLocal[];
	readonly localsTruncated?: true;
}

export interface VbaDebugPause {
	readonly reason: 'entry' | 'breakpoint' | 'pause' | 'step' | 'stop' | 'assert';
	/** The statement about to execute comes first. */
	readonly stack: readonly VbaDebugFrame[];
	readonly stackTruncated?: true;
	/** A synchronous property access or initializer could not wait for the page. */
	readonly deferredFrom?: VbaDebugLocation;
}

export type VbaPauseHandler = (
	pause: VbaDebugPause,
	signal: AbortSignal,
) => VbaDebugCommand | Promise<VbaDebugCommand>;

export function isCommand(value: unknown): value is VbaDebugCommand {
	return (
		value === 'continue' ||
		value === 'stepInto' ||
		value === 'stepOver' ||
		value === 'stepOut' ||
		value === 'stop'
	);
}

function invalid(): never {
	throw new VbaProtocolError('Invalid macro debugger message.');
}

function fields(value: unknown) {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
	return value as Record<string, unknown>;
}

function list(value: unknown, max: number): unknown[] {
	if (!Array.isArray(value) || value.length > max) invalid();
	return value;
}

function index(value: unknown, max = 2 * 1024 * 1024) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
		invalid();
	return value;
}

function flag(value: unknown) {
	if (value !== undefined && typeof value !== 'boolean') invalid();
	return value;
}

export function debugSettings(value: unknown, meter = new WireMeter()): VbaDebugSettings {
	const settings = fields(value);
	const points = settings.breakpoints;
	const breakpoints =
		points === undefined
			? []
			: list(points, 1024).map((raw) => {
					const item = fields(raw);
					const module = meter.text(item.module, 'A breakpoint module', 128);
					const line = index(item.line);
					if (!line || !VBA_NAME.test(module)) invalid();
					return { module, line };
				});
	return { ...(flag(settings.breakOnEntry) && { breakOnEntry: true }), breakpoints };
}

function location(frame: Record<string, unknown>, meter: WireMeter): VbaDebugLocation {
	return {
		module: meter.text(frame.module, 'A module name', 128),
		procedure: meter.text(frame.procedure, 'A procedure name', 128),
		line: index(frame.line),
		column: index(frame.column),
	};
}

function local(raw: unknown, meter: WireMeter): VbaDebugLocal {
	const item = fields(raw);
	const name = meter.text(item.name, 'A local name', 128);
	const vt = index(item.vt, 20);
	const value = item.value;
	const truncated = flag(item.truncated);
	if (vt === 8) {
		const text = meter.text(value, 'A local string', 256);
		if (truncated && item.tailByte !== undefined) invalid();
		return {
			name,
			vt,
			value: text,
			...(item.tailByte !== undefined && { tailByte: index(item.tailByte, 255) }),
			...(truncated && { truncated: true }),
		};
	}
	if (truncated || item.tailByte !== undefined) invalid();
	if (vt === 6 || vt === 14 || vt === 20) {
		const number = meter.text(value, 'An exact local number', 40);
		if (!/^-?\d+(?:\.\d+)?$/u.test(number)) invalid();
		return { name, vt, value: number };
	}
	if ((vt === 0 || vt === 1) && value === null) return { name, vt, value };
	if (vt === 11 && typeof value === 'boolean') return { name, vt, value };
	if ([2, 3, 4, 5, 7, 10, 17].includes(vt) && typeof value === 'number' && Number.isFinite(value))
		return { name, vt, value };
	return invalid();
}

export function debugPause(value: unknown, meter: WireMeter): VbaDebugPause {
	const data = fields(value);
	const reason = data.reason;
	if (
		reason !== 'entry' &&
		reason !== 'breakpoint' &&
		reason !== 'pause' &&
		reason !== 'step' &&
		reason !== 'stop' &&
		reason !== 'assert'
	)
		invalid();
	const stack = list(data.stack, 32).map((raw): VbaDebugFrame => {
		const frame = fields(raw);
		return {
			...location(frame, meter),
			locals: list(frame.locals, 32).map((item) => local(item, meter)),
			...(flag(frame.localsTruncated) && { localsTruncated: true }),
		};
	});
	if (!stack.length || data.synchronous !== undefined) invalid();
	return {
		reason,
		stack,
		...(flag(data.stackTruncated) && { stackTruncated: true }),
		...(data.deferredFrom !== undefined && {
			deferredFrom: location(fields(data.deferredFrom), meter),
		}),
	};
}
