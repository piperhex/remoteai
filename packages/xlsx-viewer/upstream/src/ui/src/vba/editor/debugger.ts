import type {
	VbaBreakpoint,
	VbaDebugCommand,
	VbaDebugFrame,
	VbaDebugPause,
	VbaDebugSettings,
} from 'ooxml-core/vba/run';

/** The visible editor uses code lines. The worker sees hidden module headers too. */
type Headers = ReadonlyMap<string, number>;
type Update = (frame?: VbaDebugFrame) => void;

/** One editor's breakpoints, watched names and suspended command. No evaluator or live
 * object references. Only one snapshot exists at a time, and only while paused. */
export class EditorDebugger {
	#points: VbaBreakpoint[] = [];
	lastPoint: (VbaBreakpoint & { added: boolean }) | undefined;
	#finish: ((command: VbaDebugCommand) => void) | undefined;
	#headers: Headers | undefined;
	#watched = new Map<string, string>();
	#snapshot: VbaDebugPause | undefined;
	#frame = 0;
	constructor(private readonly update: Update) {}

	get running() {
		return !!this.#headers;
	}
	get snapshot() {
		return this.#snapshot;
	}
	get frame() {
		return this.#frame;
	}
	get current() {
		return this.#snapshot?.stack[this.#frame];
	}
	get breakpoints(): readonly VbaBreakpoint[] {
		return this.#points;
	}
	get watches(): ReadonlyMap<string, string> {
		return this.#watched;
	}

	toggle(module: string, line: number) {
		if (this.running || !module || line < 1 || !Number.isSafeInteger(line)) return;
		const points = this.#points;
		const index = points.findIndex((item) => item.module === module && item.line === line);
		if (index >= 0) this.#points = points.filter((_, i) => i !== index);
		else if (points.length < 1024 && module.length <= 128)
			this.#points = [...points, { module, line }];
		else return;
		this.lastPoint = { module, line, added: index < 0 };
		this.update();
	}

	clearBreakpoints(module?: string) {
		if (this.running) return;
		this.lastPoint = undefined;
		this.#points = module ? this.#points.filter((p) => p.module !== module) : [];
		this.update();
	}

	watch(name: string) {
		const key = name.toLowerCase();
		if (
			!this.#watched.delete(key) &&
			this.#watched.size < 64 &&
			this.current?.locals.some((l) => l.name === name)
		)
			this.#watched.set(key, name);
		this.update();
	}

	select(index: number) {
		const frame = this.#snapshot?.stack[index];
		if (!frame) return;
		this.#frame = index;
		this.update(frame);
	}

	start(headers: Headers, breakOnEntry: boolean): VbaDebugSettings {
		this.lastPoint = undefined;
		this.#headers = headers;
		this.update();
		return {
			breakOnEntry,
			breakpoints: this.#points.flatMap(({ module, line }) => {
				const offset = headers.get(module.toLowerCase());
				return offset === undefined ? [] : [{ module, line: line + offset }];
			}),
		};
	}

	hold(data: VbaDebugPause, signal: AbortSignal): Promise<VbaDebugCommand> {
		const headers = this.#headers;
		if (this.#finish || !headers || signal.aborted) return Promise.resolve('stop');
		const visible = <T extends VbaBreakpoint>(item: T) => ({
			...item,
			line: Math.max(1, item.line - (headers.get(item.module.toLowerCase()) ?? 0)),
		});
		if (data.stack.some((frame) => !headers.has(frame.module.toLowerCase())))
			return Promise.resolve('stop');
		this.#snapshot = {
			...data,
			stack: data.stack.map(visible),
			...(data.deferredFrom ? { deferredFrom: visible(data.deferredFrom) } : {}),
		};
		this.#frame = 0;
		return new Promise((resolve) => {
			const cancel = () => this.resume('stop');
			signal.addEventListener('abort', cancel, { once: true });
			this.#finish = (command) => {
				signal.removeEventListener('abort', cancel);
				this.#finish = undefined;
				this.#snapshot = undefined;
				resolve(command);
				this.update();
			};
			this.update(this.current);
		});
	}

	resume(command: VbaDebugCommand) {
		this.#finish?.(command);
	}

	end() {
		this.resume('stop');
		this.#headers = undefined;
		this.update();
	}

	reset() {
		this.lastPoint = undefined;
		this.#points = [];
		this.#watched.clear();
		this.end();
	}
}

export type DebugAction = VbaDebugCommand | 'pause' | 'toggle' | 'clear';

/** Return a VBA command only for an unambiguous chord, leaving Alt+F8 to the document. */
export function debugKey(event: KeyboardEvent): DebugAction | undefined {
	if (event.defaultPrevented || event.altKey || event.metaKey) return;
	const { key, ctrlKey, shiftKey } = event;
	if (key === 'F8') {
		if (!ctrlKey) return shiftKey ? 'stepOver' : 'stepInto';
		if (shiftKey) return 'stepOut';
	}
	if (key === 'F9' && ctrlKey === shiftKey) return ctrlKey ? 'clear' : 'toggle';
	if ((key === 'Pause' || key === 'Cancel') && ctrlKey && !shiftKey) return 'pause';
	return;
}
