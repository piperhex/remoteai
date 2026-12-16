import type { VbaProjectModel, VbaUserFormDesign } from 'ooxml-core/vba';
import {
	bindVbaUserForms,
	type VbaHostObjects,
	type VbaUserFormBinding,
	type VbaUserFormControl,
	type VbaUserFormState,
	type VbaRunModule,
	type VbaRunResult,
} from 'ooxml-core/vba/run';
import type { FormAction, OfficeUiVbaUserForm } from '../user-form';

export type RunFormAction = (
	modal: boolean,
	run: () => Promise<VbaRunResult | undefined>,
) => Promise<void>;

/** One view per visible form instance. Hidden forms keep their state in the
 * binding. Pending input belongs only to the particular view that received it. */
class FormView {
	#element: OfficeUiVbaUserForm | undefined;
	binding!: VbaUserFormBinding;

	constructor(
		readonly host: Node,
		readonly design: VbaUserFormDesign,
		readonly locale: () => string,
		readonly run: RunFormAction,
	) {}

	show(state: VbaUserFormState) {
		if (!state.visible) {
			this.#element?.remove();
			this.#element = undefined;
			return;
		}
		const element = this.#element;
		if (element) {
			element.model = state;
			return;
		}
		const view = (this.host.ownerDocument ?? (this.host as Document)).createElement(
			'office-ui-vba-user-form',
		) as OfficeUiVbaUserForm;
		view.design = this.design;
		view.locale = this.locale();
		view.model = state;
		let tail = Promise.resolve();
		let pending = 0;
		view.action = (action: FormAction) => {
			if (pending >= 64 || view !== this.#element) return Promise.resolve();
			pending++;
			const run = () =>
				this.run(state.modal, async () => {
					if (this.#element !== view || !view.isConnected) return;
					const form = this.binding;
					if (action.kind === 'hide') return form.hide();
					const control = view.model?.controls.find((c) => c.name === action.name);
					if (!control?.visible || !control.enabled || !view.model?.enabled) return;
					return action.kind === 'input'
						? form.input(action.name, action.value)
						: form.click(action.name);
				});
			tail = tail.then(run, run).finally(() => {
				pending--;
			});
			return tail;
		};
		this.#element = view;
		this.host.appendChild(view);
	}
}

/** Bind only complete, supported designs. An unavailable form remains a
 * regular unbound form module, so unrelated macro entry points still work. */
export function projectForms(
	project: VbaProjectModel,
	modules: readonly VbaRunModule[],
	objects: VbaHostObjects,
	host: Node | null,
	locale: () => string,
	run?: RunFormAction,
) {
	const bindings = new Map<string, VbaUserFormBinding>();
	if (!host || !run) return bindings;
	const views: FormView[] = [];
	let controls = 0;
	const options = [];
	for (const module of modules) {
		if (module.kind !== 'form') continue;
		const design = project.userForm(module.name);
		if (!design) continue;
		// The reader can inspect more controls than the editor can bind. Never
		// present an incomplete form or change a three-state value into false.
		const controlsForForm = design.controls;
		if (
			!controlsForForm.every((c): c is typeof c & VbaUserFormControl => {
				switch (c.kind) {
					case 'CheckBox':
						return !c.tripleState && typeof c.value === 'boolean';
					case 'TextBox':
						return !c.multiLine && typeof c.value === 'string';
					case 'Label':
					case 'CommandButton':
						return true;
					default:
						return false;
				}
			})
		)
			continue;
		controls += design.controls.length;
		if (views.length === 32 || controls > 512) return bindings;
		const view = new FormView(host, design, locale, run);
		views.push(view);
		options.push({
			module,
			caption: design.caption,
			showModal: design.showModal,
			controls: controlsForForm,
			allowModal: true,
			onChange: (state: VbaUserFormState) => view.show(state),
		});
	}
	if (options.length) {
		bindVbaUserForms(objects, options).forEach((binding, index) => {
			views[index]!.binding = binding;
			bindings.set(binding.module.name, binding);
		});
	}
	return bindings;
}
