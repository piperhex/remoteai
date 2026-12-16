/**
 * The page's side of host objects: the classes a product exposes to macros, the objects it hands
 * out (each named by an id the Worker sees), and the dispatch of a Worker's member request to the
 * product's handler. Every request is checked against the class surface here, whatever the Worker
 * already checked: a member the class does not declare, or an access it does not allow, never
 * reaches the product.
 */
import type { VbaHostClass, VbaHostMember, VbaHostRequest } from './protocol';
import { VBA_NAME, VbaProtocolError, type VbaWireObject, type VbaWireValue } from './wire';
import type { VbaHostEvent, VbaLoadRequest, VbaRunProcedure } from './protocol';

/** An error a handler throws to raise a VBA run-time error in the macro (`Err.Number`). */
export class VbaHostError extends Error {
	override readonly name = 'VbaHostError';
	constructor(
		readonly number: number,
		readonly description = '',
	) {
		super(description || `VBA error ${number}`);
	}
}

/**
 * What a product implements for one object. `member` is the name as the class declares it ('' for
 * the default member); arguments and results are wire values. Return undefined for no value.
 */
export interface VbaHostHandler {
	get?(
		member: string,
		args: readonly VbaWireValue[],
		signal?: AbortSignal,
	): VbaWireValue | Promise<VbaWireValue>;
	let?(
		member: string,
		args: readonly VbaWireValue[],
		value: VbaWireValue,
		signal?: AbortSignal,
	): void | Promise<void>;
	set?(member: string, args: readonly VbaWireValue[], value: VbaWireObject): void | Promise<void>;
	call?(
		member: string,
		args: readonly VbaWireValue[],
		signal?: AbortSignal,
	): VbaWireValue | undefined | Promise<VbaWireValue | undefined>;
	enumerate?(): readonly VbaWireValue[] | Promise<readonly VbaWireValue[]>;
}

interface Entry {
	readonly cls: VbaHostClass;
	readonly members: ReadonlyMap<string, VbaHostMember>;
}

/** The host objects of one macro session. */
export class VbaHostObjects {
	readonly #subscribers = new Map<string, string>();
	#events: VbaHostEvent[] = [];

	get watching(): boolean {
		return this.#subscribers.size > 0;
	}

	/** Only retain events for the current project's bound document handlers. */
	watch(
		documents: VbaLoadRequest['documentObjects'],
		procedures: readonly VbaRunProcedure[],
	): void {
		this.#subscribers.clear();
		this.#events = [];
		const owners = new Map(documents.map((d) => [d.module.toLowerCase(), d.object]));
		for (const p of procedures) {
			const owner = owners.get(p.module.toLowerCase());
			if (!owner?.id || !owner.class || p.kind.toLowerCase() !== 'sub') continue;
			const prefix = owner.class.toLowerCase() + '_';
			const name = p.name.toLowerCase();
			if (owner.class === 'UserForm' && /_(?:change|click)$/.test(name))
				this.#subscribers.set(owner.id + ':control:' + name, p.module);
			if (name.startsWith(prefix))
				this.#subscribers.set(owner.id + ':' + name.slice(prefix.length), p.module);
		}
	}

	/** Defer creating Range handles until a listener needs one. */
	notify(
		owner: () => VbaWireObject,
		event: string,
		args: () => readonly VbaWireValue[],
		out: VbaHostEvent[] = this.#events,
	): void {
		if (!this.#subscribers.size) return;
		const module = this.#subscribers.get(owner().id + ':' + event.toLowerCase());
		if (!module) return;
		if (out.length >= 16) throw new VbaHostError(7);
		out.push({ module, event, args: args() });
	}

	/** Only a macro's property write uses the host reply. UI actions run through the binding. */
	notifyControl(owner: VbaWireObject, prefix: string, event: 'Change' | 'Click'): void {
		const key = owner.id + ':control:' + (prefix + '_' + event).toLowerCase();
		const module = this.#subscribers.get(key);
		if (!module) return;
		if (this.#events.length >= 16) throw new VbaHostError(7);
		this.#events.push({ module, prefix, event, args: [] });
	}

	/** The Worker must wait even if this form has no UserForm_Activate procedure. */
	activateModal(module: string): void {
		if (this.#events.length >= 16) throw new VbaHostError(7);
		this.#events.push({ module, event: 'Activate', args: [], modal: true });
	}

	takeEvents(): VbaHostEvent[] {
		const events = this.#events;
		this.#events = [];
		return events;
	}
	#constants = new Map<string, { name: string; value: number }>();
	readonly #classes = new Map<string, Entry>();
	readonly #objects = new Map<
		string,
		{ readonly entry: Entry; readonly handler: VbaHostHandler }
	>();
	#next = 1;

	/** @param maxObjects the most objects the session may hold before `add` refuses (100 000). */
	constructor(readonly maxObjects = 100_000) {}

	/** Register the host's Long constants for ordinary VBA expressions. The
	 * runner's separate constants field controls conditional compilation only. */
	defineEnum(values: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
		const entries = Object.entries(values);
		if (entries.length > 256) throw new VbaProtocolError('At most 256 host constants.');
		const next = new Map(this.#constants);
		for (const [name, value] of entries) {
			if (
				!/^[A-Za-z][A-Za-z0-9_]{0,254}$/.test(name) ||
				!Number.isInteger(value) ||
				value < -2147483648 ||
				value > 2147483647
			)
				throw new VbaProtocolError('Expected a host constant name and a Long value.');
			const key = name.toLowerCase();
			const existing = next.get(key);
			if (existing && existing.value !== value)
				throw new VbaProtocolError('Conflicting host constants.');
			next.set(key, { name, value });
		}
		if (next.size > 256) throw new VbaProtocolError('At most 256 host constants.');
		this.#constants = next;
		return values;
	}

	/** Declarations only, never procedures or document-supplied source. */
	enumSource(): string {
		return Array.from(
			this.#constants.values(),
			({ name, value }) => `Public Const ${name} As Long = ${value}\r\n`,
		).join('');
	}

	/** Declares a class (once per name). */
	defineClass(cls: VbaHostClass): void {
		if (!VBA_NAME.test(cls.name))
			throw new VbaProtocolError(`${cls.name} is not a VBA class name.`);
		if (this.#classes.has(cls.name.toLowerCase()))
			throw new VbaProtocolError(`The class ${cls.name} is already defined.`);
		const members = new Map<string, VbaHostMember>();
		for (const member of cls.members) members.set(member.name.toLowerCase(), member);
		this.#classes.set(cls.name.toLowerCase(), { cls, members });
	}

	/** The classes, as a load sends them. */
	classes(): VbaHostClass[] {
		return [...this.#classes.values()].map((entry) => entry.cls);
	}

	/** Adds an object of a defined class and returns its reference for a value or a global. */
	add(className: string, handler: VbaHostHandler): VbaWireObject {
		const entry = this.#classes.get(className.toLowerCase());
		if (!entry) throw new VbaProtocolError(`The class ${className} is not defined.`);
		if (this.#objects.size >= this.maxObjects)
			throw new VbaHostError(7, 'Out of memory: the macro holds too many application objects.');
		const id = `o${this.#next++}`;
		this.#objects.set(id, { entry, handler });
		return { t: 'object', id, class: entry.cls.name };
	}

	#mark = 1;

	/** Remembers the objects added so far (the program's globals) as the ones `release` keeps. */
	mark(): void {
		this.#mark = this.#next;
	}

	/** Forgets the objects added since `mark` (the Worker that held them was stopped). */
	release(): void {
		this.watch([], []);
		for (const id of this.#objects.keys())
			if (Number(id.slice(1)) >= this.#mark) this.#objects.delete(id);
	}

	/** Forgets every object (the session is over). */
	clear(): void {
		this.watch([], []);
		this.#constants.clear();
		this.#objects.clear();
	}

	/** Whether an object id names a live object of this session. */
	has(id: string): boolean {
		return this.#objects.has(id);
	}

	/** Key for host metadata whose lifetime follows this object's registration. */
	objectKey(id: string): object | undefined {
		return this.#objects.get(id)?.handler;
	}

	/** Runs one request from the Worker, after checking it against the object's class surface. */
	async dispatch(request: VbaHostRequest, signal?: AbortSignal): Promise<VbaWireValue | undefined> {
		const object = this.#objects.get(request.object);
		if (!object) throw new VbaHostError(424, 'Object required');
		for (const arg of request.args) this.#checked(arg);
		this.#checked(request.value);
		const { entry, handler } = object;
		if (request.op === 'enumerate') {
			if (!entry.cls.enumerable || !handler.enumerate) throw new VbaHostError(438);
			return this.#items(handler);
		}
		const key = (
			request.member === '' ? (entry.cls.defaultMember ?? '') : request.member
		).toLowerCase();
		const member = key ? entry.members.get(key) : undefined;
		if (!member) throw new VbaHostError(438);
		if (member.params && request.args.length > member.params.length) throw new VbaHostError(450);
		if (signal?.aborted) throw new VbaHostError(18);
		switch (request.op) {
			case 'get':
				if (!member.get || !handler.get)
					throw new VbaHostError(member.let || member.set ? 394 : 438);
				return this.#checked(await handler.get(member.name, request.args, signal));
			case 'call': {
				if (member.call && handler.call)
					return this.#checked(await handler.call(member.name, request.args, signal));
				if (member.get && handler.get)
					return this.#checked(await handler.get(member.name, request.args, signal));
				throw new VbaHostError(438);
			}
			case 'let':
				if (!member.let || !handler.let || !request.value)
					throw new VbaHostError(member.get ? 383 : 438);
				await handler.let(member.name, request.args, request.value, signal);
				return undefined;
			case 'set':
				if (!member.set || !handler.set || request.value?.t !== 'object')
					throw new VbaHostError(member.get ? 383 : 438);
				await handler.set(member.name, request.args, request.value);
				return undefined;
		}
	}

	async #items(handler: VbaHostHandler): Promise<VbaWireValue> {
		const items = await handler.enumerate!();
		for (const item of items) this.#checked(item);
		return { t: 'array', bounds: [[0, items.length - 1]], items };
	}

	/** A handler's result: objects it returns must be live objects of this session. */
	#checked<T extends VbaWireValue | undefined>(value: T): T {
		if (value?.t === 'object' && value.id !== null) {
			const objectClass = this.#objects.get(value.id)?.entry.cls.name;
			if (!objectClass || objectClass.toLowerCase() !== value.class?.toLowerCase())
				throw new VbaHostError(424, 'Object required');
		}
		if (value?.t === 'array') for (const item of value.items) this.#checked(item);
		return value;
	}
}
