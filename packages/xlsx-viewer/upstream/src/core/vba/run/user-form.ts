import { DEFAULT_VBA_MODEL_LIMITS } from '../limits';
import {
	attachControls,
	defineControls,
	formFlag,
	formString,
	validateControls,
	type VbaUserFormControl,
} from './form-controls';
import { registerFormUnload } from './form-unload';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { ModalForm } from './modal-form';
import { officeIndex, officeText } from './office';
import type { VbaHostMember, VbaRunModule, VbaRunResult } from './protocol';
import type { VbaLoadResult, VbaRunner } from './runner';
import { VBA_NAME, VbaProtocolError, type VbaWireObject } from './wire';

export type { VbaUserFormControl } from './form-controls';

export interface VbaUserFormState {
	readonly name: string;
	readonly caption: string;
	readonly visible: boolean;
	readonly modal: boolean;
	readonly enabled: boolean;
	readonly controls: readonly Required<VbaUserFormControl>[];
}

export interface VbaUserFormOptions {
	readonly caption?: string;
	/** Set false for a modeless design. */
	readonly showModal?: boolean;
	/** Permit modal Show on Workers with continuation support. The UI must drive click/input while run is pending. */
	readonly allowModal?: boolean;
	readonly controls: readonly VbaUserFormControl[];
	/** Render the supplied text as plain text. Called on Show, Hide and visible changes. */
	readonly onChange: (state: VbaUserFormState) => void;
}

export interface VbaUserFormBinding {
	readonly module: VbaRunModule;
	readonly documentObject: { readonly module: string; readonly object: VbaWireObject };
	snapshot(): VbaUserFormState;
	/** Pass defer for a Worker that initializes a form on first use. */
	initialize(
		runner: VbaRunner,
		loaded: VbaLoadResult,
		options?: { defer: boolean },
	): Promise<VbaRunResult>;
	input(name: string, value: string): Promise<VbaRunResult>;
	click(name: string): Promise<VbaRunResult>;
	/** A host dismissal has the effect of Hide, including Deactivate. */
	hide(): Promise<VbaRunResult>;
	dispose(): void;
}

const members: VbaHostMember[] = [
	{ name: 'Name', get: true, params: [] },
	{ name: 'ShowModal', get: true, params: [] },
	{ name: 'Caption', get: true, let: true, params: [] },
	{ name: 'Enabled', get: true, let: true, params: [] },
	{ name: 'Visible', get: true, params: [] },
	{ name: 'Controls', get: true, params: ['Index'] },
	{ name: 'Show', call: true, params: ['Modal'] },
	{ name: 'Hide', call: true, params: [] },
];

/**
 * Bind the host's form design without touching the stored source.
 * After consent, load the returned module in place of the form module:
 *
 *     const form = bindVbaUserForm(objects, source, options);
 *     const loaded = await runner.load({
 *       modules: [main, form.module], documentObjects: [form.documentObject],
 *     });
 *     const ready = await form.initialize(runner, loaded);
 *     // Wire input and click to UI actions before starting a modal macro.
 *     if (ready.ok) await runner.run('Main.OpenForm');
 *
 * Dispose the binding when closing, resetting or replacing the project.
 */
export function bindVbaUserForm(
	objects: VbaHostObjects,
	module: VbaRunModule,
	options: VbaUserFormOptions,
): VbaUserFormBinding {
	return bindVbaUserForms(objects, [{ ...options, module }])[0]!;
}

/** Register all designs in one pass, since a session defines each host class once. */
export function bindVbaUserForms(
	objects: VbaHostObjects,
	forms: readonly (VbaUserFormOptions & { readonly module: VbaRunModule })[],
): VbaUserFormBinding[] {
	if (!forms.length || forms.length > 32) throw new VbaProtocolError('Expected 1 to 32 forms.');
	const names = new Set<string>();
	const all = new Map<string, string>();
	let count = 0;
	const prepared = forms.map(
		({ module, controls, caption, showModal = true, allowModal = false, onChange }) => {
			if (
				module.kind !== 'form' ||
				!VBA_NAME.test(module.name) ||
				names.has(module.name.toLowerCase()) ||
				module.source.length > DEFAULT_VBA_MODEL_LIMITS.maxModuleChars
			)
				throw new VbaProtocolError('Expected a unique form module within source limits.');
			names.add(module.name.toLowerCase());
			count += controls.length;
			if (count > 512) throw new VbaProtocolError('At most 512 controls per project.');
			const items = validateControls(controls, members);
			for (const item of items) all.set(item.name.toLowerCase(), item.name);
			return {
				module: { ...module, kind: 'document' as const },
				caption: formString(caption ?? module.name, 255),
				items,
				allowModal,
				showModal,
				onChange,
			};
		},
	);
	objects.defineEnum({ vbModal: 1, vbModeless: 0 });
	defineControls(objects);
	objects.defineClass({
		name: 'UserForm',
		members: [...members, ...[...all.values()].map((name) => ({ name, get: true, params: [] }))],
	});
	return prepared.map(({ module, caption, items, showModal, allowModal, onChange }) => {
		const { name } = module;
		let visible = false,
			enabled = true,
			disposed = false,
			pending = false;
		let dialog: ModalForm | undefined;
		let runner: VbaRunner | undefined;
		let program: VbaLoadResult | undefined;
		const current = () => !!program && !!runner?.isLoaded(program);
		const handlers = new Set<string>();
		const snapshot = (): VbaUserFormState => ({
			name,
			caption,
			visible,
			modal: visible && !!dialog,
			enabled,
			controls: items.map((c) => ({ ...c })),
		});
		const notify = () => {
			if (visible && !disposed && current() && (!dialog || dialog.shown)) onChange(snapshot());
		};
		const display = (next: boolean) => {
			if (next && (!current() || disposed)) throw new VbaHostError(91);
			if (visible === next) return;
			visible = next;
			if (!dialog || dialog.shown) onChange(snapshot());
			if (!disposed && current())
				objects.notify(
					() => form,
					next ? 'Activate' : 'Deactivate',
					() => [],
				);
		};
		const defaults = snapshot();
		const restore = (state: VbaUserFormState) => {
			visible = state.visible;
			caption = state.caption;
			enabled = state.enabled;
			items.forEach((item, i) => Object.assign(item, state.controls[i]));
		};
		const controls = attachControls(objects, items, notify, () => form);
		const form = objects.add('UserForm', {
			get(member, [index]) {
				switch (member) {
					case 'Name':
						return officeText(name);
					case 'Caption':
						return officeText(caption);
					case 'Visible':
						return { t: 'boolean', v: visible };
					case 'Enabled':
						return { t: 'boolean', v: enabled };
					case 'ShowModal':
						return { t: 'boolean', v: showModal };
					case 'Controls':
						return controls.collection(index);
					default:
						return controls.get(member);
				}
			},
			let(member, _args, value) {
				if (member === 'Caption')
					caption = formString(value.t === 'string' ? value.v : undefined, 255);
				else enabled = formFlag(value);
				notify();
			},
			call(member, [modal], signal) {
				if (member === 'Show') {
					const mode =
						!modal || modal.t === 'missing'
							? Number(showModal)
							: modal.t === 'boolean'
								? Number(modal.v)
								: officeIndex(modal);
					if (mode === 1) {
						if (!allowModal) throw new VbaHostError(445, 'Modal UserForms are disabled.');
						if (!runner || !current() || disposed) throw new VbaHostError(91);
						if (visible || dialog || pending) throw new VbaHostError(400);
						const session = new ModalForm(
							name,
							() => visible,
							notify,
							() => {
								const shown = dialog?.shown;
								dialog = undefined;
								if (!visible) return;
								visible = false;
								if (shown) onChange(snapshot());
							},
						);
						runner.showModal(session, form, signal);
						dialog = session;
						visible = true;
						return undefined;
					}
					if (dialog) throw new VbaHostError(400);
					if (mode !== 0) throw new VbaHostError(5);
				}
				display(member === 'Show');
				return undefined;
			},
		});
		const unregister = registerFormUnload(objects, form.id!, name, (owner) => {
			if (disposed || owner !== runner || !current()) throw new VbaHostError(424);
			const before = snapshot();
			// Deactivate belongs to the interpreter's Unload. A modal action
			// settles when the Worker requests its next continuation.
			restore(defaults);
			try {
				if (before.visible && (!dialog || dialog.shown)) onChange(snapshot());
			} catch (error) {
				restore(before);
				throw error;
			}
			return before.visible;
		});
		const live = () => {
			if (disposed || !form.id || !objects.has(form.id) || (runner && !current()))
				throw new VbaHostError(424);
			if (pending || (runner?.busy && !dialog?.waiting)) throw new VbaHostError(5);
		};
		const event = async (
			control: string,
			type: 'Click' | 'Change',
			value?: string,
		): Promise<VbaRunResult> => {
			live();
			if (!runner || !visible || !enabled) throw new VbaHostError(91);
			const item = controls.control(control);
			if (!item.visible || !item.enabled) throw new VbaHostError(5);
			if (
				type === 'Change'
					? item.kind !== 'TextBox'
					: item.kind !== 'CommandButton' && item.kind !== 'CheckBox'
			)
				throw new VbaHostError(438);
			pending = true;
			try {
				if (type === 'Change') {
					if (value === item.value) return { ok: true, status: 'completed', steps: 0 };
					item.value = formString(value);
					notify();
				} else if (item.kind === 'CheckBox') {
					item.value = !item.value;
					notify();
				}
				if (!current() || disposed || !visible) throw new VbaHostError(424);
				let result: VbaRunResult = { ok: true, status: 'completed', steps: 0 };
				for (const action of item.kind === 'CheckBox' ? ['Change', 'Click'] : [type]) {
					const procedure = item.name + '_' + action;
					if (!handlers.has(procedure.toLowerCase())) continue;
					result = dialog
						? await dialog.action(procedure)
						: await runner.run(name + '.' + procedure);
					if (!result.ok || result.status !== 'completed' || !visible || disposed || !current())
						break;
				}
				return result;
			} finally {
				pending = false;
			}
		};
		return {
			module,
			documentObject: { module: name, object: form },
			snapshot,
			async initialize(session, loaded, options) {
				live();
				if (runner || session.busy) throw new VbaHostError(5);
				if (!session.isLoaded(loaded)) throw new VbaHostError(424);
				pending = true;
				try {
					const result: VbaRunResult =
						options?.defer && loaded.lazyUserForms
							? { ok: true, status: 'completed', steps: 0 }
							: await session.fireEvent(name, 'Initialize');
					if (result.ok && !disposed && session.isLoaded(loaded)) {
						for (const proc of loaded.procedures)
							if (proc.module === name && proc.kind === 'Sub')
								handlers.add(proc.name.toLowerCase());
						runner = session;
						program = loaded;
					}
					return result;
				} finally {
					pending = false;
				}
			},
			input: (name, value) => event(name, 'Change', value),
			click: (name) => event(name, 'Click'),
			async hide() {
				live();
				if (!runner || !visible) throw new VbaHostError(91);
				if (dialog && !program?.lazyUserForms) throw new VbaHostError(445);
				// A host dismissal happens outside a proxy call, so no subsequent
				// host reply is available to carry the normal notification.
				pending = true;
				try {
					visible = false;
					onChange(snapshot());
					return dialog
						? await dialog.action('UserForm_Deactivate')
						: await runner.fireEvent(name, 'Deactivate');
				} finally {
					pending = false;
				}
			},
			dispose() {
				disposed = true;
				unregister();
				if (dialog) runner?.cancel();
				display(false);
				runner = undefined;
				program = undefined;
			},
		};
	});
}
