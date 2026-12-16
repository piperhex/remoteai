/**
 * Runs the document's macros in the sandbox, with its declared Office object surface, shared
 * dialogs for MsgBox and InputBox, and an Immediate output sink for Debug.Print.
 */
import type { VbaHostProduct, VbaProjectModel } from 'ooxml-core/vba';
import {
	VbaHostObjects,
	VbaRunner,
	type VbaLoadResult,
	type VbaDebugSettings,
	type VbaPauseHandler,
	type BasicVbaProject,
	type VbaOfficeHost,
	type VbaOfficeBindings,
	type VbaWorkbookEvent,
	type VbaWorksheetEvent,
	type VbaRunLimits,
	type VbaRunResult,
	type VbaUserFormBinding,
	type VbaWorkerChannel,
	type VbaWireObject,
} from 'ooxml-core/vba/run';
import { createVbaSandboxChannel } from '../host/index';
import { askVbaInputBox, showVbaMsgBox } from '../index';
import { documentClassOf } from './policy';
import { projectForms, type RunFormAction } from './forms';

export interface VbaRunBridgeOptions {
	readonly product: VbaHostProduct;
	/** Where MsgBox and InputBox mount. */
	readonly dialogHost: () => Node | null;
	readonly locale: () => string;
	/** The default title of MsgBox and InputBox (`Microsoft Excel`). */
	readonly appName: string;
	readonly debug: (text: string) => void;
	readonly onPause?: VbaPauseHandler;
	readonly runForm?: RunFormAction;
	readonly start?: () => VbaWorkerChannel | Promise<VbaWorkerChannel>;
	readonly limits?: Partial<VbaRunLimits>;
	readonly officeHost?: (
		signal: AbortSignal,
		basic?: boolean,
	) => VbaOfficeHost | Promise<VbaOfficeHost>;
}

/** One runner for one document's session, loading the project again whenever it changed. */
export class VbaRunBridge {
	readonly #options: VbaRunBridgeOptions;
	#runner: VbaRunner | null = null;
	#objects: VbaHostObjects | null = null;
	#loadedRevision = -1;
	#loaded: VbaLoadResult | undefined;
	#worksheetEvents: VbaOfficeBindings['worksheetEvents'];
	#workbookEvents: VbaOfficeBindings['workbookEvents'];
	#lifetime?: AbortController;
	#forms = new Map<string, VbaUserFormBinding>();

	constructor(options: VbaRunBridgeOptions) {
		this.#options = options;
	}

	get busy(): boolean {
		return !!this.#runner?.busy;
	}

	#ensure(): VbaRunner {
		if (this.#runner) return this.#runner;
		const options = this.#options;
		this.#objects = new VbaHostObjects();
		this.#runner = new VbaRunner({
			start: options.start ?? (() => createVbaSandboxChannel()),
			objects: this.#objects,
			...(options.limits ? { limits: options.limits } : {}),
			debug: options.debug,
			...(options.onPause && { onPause: options.onPause }),
			ui: {
				msgBox: (prompt, buttons, title, signal) => {
					return showVbaMsgBox(options.dialogHost(), {
						prompt,
						buttons,
						title: title || options.appName,
						locale: options.locale(),
						signal,
					});
				},
				inputBox: async (prompt, title, defaultValue, signal) => {
					const answer = await askVbaInputBox(options.dialogHost(), {
						prompt,
						title: title || options.appName,
						defaultValue,
						locale: options.locale(),
						signal,
					});
					return answer.cancelled ? null : answer.value;
				},
			},
		});
		return this.#runner;
	}

	/** Loads the project when it changed since the last load; returns the load's diagnostics. */
	async load(
		project: VbaProjectModel | BasicVbaProject,
		revision: number,
	): Promise<VbaLoadResult | null> {
		if (revision === this.#loadedRevision && this.#loaded && this.#runner?.isLoaded(this.#loaded))
			return null;
		this.dispose();
		const runner = this.#ensure();
		const objects = this.#objects!;
		this.#lifetime = new AbortController();
		const basic = !('host' in project);
		const host = await this.#options.officeHost?.(this.#lifetime.signal, basic);
		if (this.#runner !== runner) return null;
		const office = host?.(objects);
		const documentObjects: { module: string; object: VbaWireObject }[] = [];
		const modules = project.runnableModules();
		const forms = basic
			? new Map<string, VbaUserFormBinding>()
			: projectForms(
					project,
					modules,
					objects,
					this.#options.dialogHost(),
					this.#options.locale,
					this.#options.runForm,
				);
		this.#forms = forms;
		for (const form of forms.values()) documentObjects.push(form.documentObject);
		for (const module of modules) {
			const cls = documentClassOf(this.#options.product, module);
			if (!cls) continue;
			if (!objects.classes().some((item) => item.name === cls))
				objects.defineClass({ name: cls, members: [] });
			const object = office?.documentObject?.(module.name, cls) ?? objects.add(cls, {});
			documentObjects.push({ module: module.name, object });
		}
		const loaded = await runner.load({
			modules: modules.map((module) => forms.get(module.name)?.module ?? module),
			documentObjects,
			...(office && { globals: office.globals }),
			...(office?.constants && { constants: office.constants }),
			...(office?.globalObject && { globalObject: office.globalObject }),
			...(basic
				? project.projectName
					? { projectName: project.projectName }
					: {}
				: { projectName: project.name }),
		});
		if (this.#runner === runner) {
			for (const form of forms.values()) {
				const ready = await form.initialize(runner, loaded, { defer: true });
				if (this.#runner !== runner) return null;
				if (!ready.ok) {
					this.dispose();
					throw new Error(ready.error?.description ?? ready.message ?? ready.status);
				}
			}
			this.#loadedRevision = revision;
			this.#loaded = loaded;
			this.#worksheetEvents = basic ? undefined : office?.worksheetEvents;
			this.#workbookEvents = basic ? undefined : office?.workbookEvents;
		}
		return loaded;
	}

	acceptsWorksheetEvent(revision: number, kind: VbaWorksheetEvent['kind']): boolean {
		// Macro writes already send their own notifications with the host reply.
		if (this.#runner?.handlingRequest) return false;
		if (this.#loadedRevision !== revision) return true;
		const event = kind.toLowerCase();
		return (
			!!this.#worksheetEvents &&
			!!this.#loaded?.procedures.some((p) => {
				const name = p.name.toLowerCase();
				return name === 'worksheet_' + event || name === 'workbook_sheet' + event;
			})
		);
	}

	async worksheetEvent(action: VbaWorksheetEvent): Promise<VbaRunResult | undefined> {
		const runner = this.#runner;
		const loaded = this.#loaded;
		if (!runner || !loaded) return;
		for (const { module, event, args } of this.#worksheetEvents?.(action) ?? []) {
			if (!runner.isLoaded(loaded)) return;
			const result = await runner.fireEvent(module, event, args);
			if (!result.ok) return result;
		}
	}

	async workbookEvent(action: VbaWorkbookEvent) {
		const runner = this.#runner;
		const loaded = this.#loaded;
		if (!runner || !loaded || !runner.isLoaded(loaded)) return;
		const entry = this.#workbookEvents?.(action)[0];
		if (entry) return runner.fireEvent(entry.module, entry.event, entry.args);
	}

	run(name: string, debug?: VbaDebugSettings): Promise<VbaRunResult> {
		return this.#ensure().run(name, [], debug);
	}

	pause(): boolean {
		return this.#runner?.pause() ?? false;
	}

	fireEvent(module: string, event: string): Promise<VbaRunResult> {
		return this.#ensure().fireEvent(module, event);
	}

	immediate(code: string): Promise<VbaRunResult> {
		return this.#ensure().immediate(code);
	}

	async reset(): Promise<void> {
		if (this.#forms.size) return this.dispose();
		await this.#runner?.reset();
	}

	cancel(): void {
		this.#runner?.cancel();
	}

	dispose(): void {
		this.#lifetime?.abort();
		for (const form of this.#forms.values()) form.dispose();
		this.#forms.clear();
		this.#runner?.dispose();
		this.#runner = null;
		this.#objects = null;
		this.#loadedRevision = -1;
		this.#loaded = undefined;
		this.#worksheetEvents = undefined;
		this.#workbookEvents = undefined;
	}
}
