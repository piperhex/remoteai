import type {
	BasicDocumentKind,
	ReadVbaProjectOptions,
	VbaProjectModel,
	VbaProjectRead,
} from 'ooxml-core/vba';
import type { VbaWorksheetEvent } from 'ooxml-core/vba/run';
import { VBA_PRODUCT_COMMAND, type VbaProductCommand } from './commands';
import type { VbaDocumentSession, VbaDocumentSessionOptions } from './session';

export { VBA_PRODUCT_COMMAND, requestVbaCommand, type VbaProductCommand } from './commands';

type Source = (
	| {
			readonly bytes: () => Promise<Uint8Array | ArrayBuffer> | Uint8Array | ArrayBuffer;
			readonly basic?: BasicDocumentKind;
	  }
	| {
			readonly read: () => Promise<VbaProjectRead>;
	  }
) & {
	readonly options?: ReadVbaProjectOptions;
	readonly suspicious?: boolean;
};

/** A small product entry point. The macro editor, project codec and runner load on demand. */
export class ProductVba {
	#source: Source | undefined;
	#session: Promise<VbaDocumentSession | null> | undefined;
	#active: VbaDocumentSession | undefined;
	#draft: VbaProjectModel | undefined;
	#generation = 0;
	#savedExtension: string | undefined;
	readonly #extensions = new WeakMap<Uint8Array, string>();
	readonly #events = new AbortController();
	readonly #observer?: MutationObserver;

	constructor(
		readonly element: HTMLElement,
		private readonly options: () => VbaDocumentSessionOptions | null,
	) {
		const signal = this.#events.signal;
		element.addEventListener(
			VBA_PRODUCT_COMMAND,
			(event) => {
				const command = (event as CustomEvent<unknown>).detail;
				if (command === 'macros' || command === 'editor' || command === 'security') {
					event.stopPropagation();
					void this.open(command);
				}
			},
			{ signal },
		);
		element.addEventListener(
			'keydown',
			(event) => {
				if (
					event.defaultPrevented ||
					!event.altKey ||
					event.ctrlKey ||
					event.metaKey ||
					event.shiftKey ||
					event.repeat ||
					!this.enabled
				)
					return;
				const command = event.key === 'F8' ? 'macros' : event.key === 'F11' ? 'editor' : null;
				if (!command) return;
				event.preventDefault();
				event.stopPropagation();
				void this.open(command);
			},
			{ capture: true, signal },
		);
		if (typeof MutationObserver !== 'undefined') {
			this.#observer = new MutationObserver(() => {
				if (element.hasAttribute('disable-macros')) this.dispose();
				else this.mount();
			});
			this.#observer.observe(element, { attributes: true, attributeFilter: ['disable-macros'] });
		}
	}

	get enabled(): boolean {
		return (
			!this.#events.signal.aborted &&
			this.element.isConnected &&
			!this.element.hasAttribute('disable-macros')
		);
	}

	/** Replacing the document always discards its consent and stops its worker. */
	document(source?: Source, showTrust = false): void {
		this.dispose();
		this.#draft = undefined;
		this.#savedExtension = undefined;
		this.#source = source;
		if (showTrust) this.mount();
	}

	mount(): void {
		if (this.enabled && (this.#source || this.#draft)) void this.#ensure();
	}

	#ensure(): Promise<VbaDocumentSession | null> {
		const options = this.options();
		if (!this.enabled || !options) return Promise.resolve(null);
		const generation = this.#generation;
		const source = this.#source;
		const draft = this.#draft;
		this.#session ??= (async () => {
			let session: VbaDocumentSession | undefined;
			try {
				const { VbaDocumentSession } = await import('./session');
				if (generation !== this.#generation || !this.enabled) return null;
				session = new VbaDocumentSession(options);
				this.#active = session;
				if (source?.suspicious) session.block();
				else if (draft) await session.loadResult(async () => ({ status: 'ok', project: draft }));
				else if (source && 'read' in source) await session.loadResult(source.read);
				else if (source?.basic) session.bindBasic(source.basic, source.bytes);
				else if (source) {
					const bytes = await source.bytes();
					if (generation === this.#generation) await session.load(bytes, source.options);
				}
				if (generation === this.#generation && this.enabled) {
					if (draft && session.editedProject !== draft)
						throw new Error('Unable to restore VBA edits.');
					this.#draft = undefined;
					return session;
				}
			} catch (error) {
				if (generation === this.#generation)
					options.onNotice(error instanceof Error ? error.message : String(error));
			}
			session?.dispose();
			return null;
		})();
		return this.#session;
	}

	/** Only an explicit spreadsheet Save As may request an unsigned Basic copy. */
	async chooseBasicCopy() {
		const source = this.#source;
		if (!this.enabled || !source || !('basic' in source) || source.basic !== 'spreadsheet') return;
		const session = await this.#ensure();
		if (!session) return;
		const current = () => this.enabled && this.#active === session;
		const selection = await session.chooseBasicCopy();
		if (!current() || selection === false) return false;
		if (selection) return { ...selection, current };
	}

	buttonMacros(): readonly string[] | undefined {
		return this.enabled ? this.#active?.buttonMacros() : undefined;
	}

	/** A button press never starts a session or queues a run behind a consent prompt. */
	runAssignedMacro(name: string): boolean {
		return this.enabled && !!this.#active?.runAssignedMacro(name);
	}

	macroShortcut(key: string): string | undefined {
		return this.enabled ? this.#active?.macroShortcut(key) : undefined;
	}

	syncWorksheets(): void {
		if (this.enabled) this.#active?.syncWorksheets(true);
	}

	/** An editor action alone never opens a session or grants consent. */
	worksheetEvent(action: VbaWorksheetEvent): void {
		if (this.enabled) this.#active?.worksheetEvent(action);
	}

	/** Only an editor's explicit Save or Save As can raise workbook save events.
	 * A delayed storage result may never enter another session or revision. */
	async beginWorkbookSave(
		saveAsUI: boolean,
	): Promise<false | undefined | ((success: boolean) => Promise<void>)> {
		const session = this.#active;
		if (!this.enabled || !session || !session.workbookEventsEnabled) return;
		const revision = session.editRevision;
		if (!(await session.workbookEvent({ kind: 'BeforeSave', saveAsUI }))) return false;
		return async (success) => {
			if (this.enabled && this.#active === session && session.editRevision === revision)
				await session.workbookEvent({ kind: 'AfterSave', success });
		};
	}

	beforeWorkbookClose(): Promise<boolean> | boolean {
		return this.enabled && this.#active
			? this.#active.workbookEvent({ kind: 'BeforeClose' })
			: true;
	}

	async open(command: VbaProductCommand): Promise<void> {
		const session = await this.#ensure();
		if (!session || session !== this.#active || !this.enabled) return;
		if (this.#source && 'basic' in this.#source && this.#source.basic && command !== 'security')
			return session.chooseBasic(command);
		if (command === 'macros') session.openMacros();
		else if (command === 'editor') session.openEditor();
		else session.macroSecurity();
	}

	async #savingSession(generation: number) {
		const session = await (this.#draft && this.enabled ? this.#ensure() : this.#session);
		if (generation !== this.#generation)
			throw new Error('The document changed while saving its VBA project.');
		if (session && session === this.#active && this.enabled) return session;
		if (this.hasProjectChanges)
			throw new Error('Reconnect the editor and enable the VBA editor to save pending VBA edits.');
		return undefined;
	}

	async save(input: Uint8Array | Promise<Uint8Array>, recovery = false): Promise<Uint8Array> {
		const generation = this.#generation;
		const revision = this.#active?.editRevision;
		const bytes = await input;
		const session = await this.#savingSession(generation);
		if (!session) {
			if (!recovery) this.#savedExtension = undefined;
			return bytes;
		}
		if (revision !== undefined && session.editRevision !== revision)
			throw new Error('The VBA project changed while writing the document.');
		const result = await session.save(bytes, this.#source?.options, recovery);
		if (generation !== this.#generation || !this.enabled)
			throw new Error('The document changed while saving its VBA project.');
		if (result.extension) this.#extensions.set(result.bytes, result.extension);
		if (!recovery) this.#savedExtension = result.extension;
		return result.bytes;
	}

	/** Concurrent exports may have different container kinds. */
	extensionOf(bytes: Uint8Array): string | undefined {
		return this.#extensions.get(bytes);
	}

	get savedExtension(): string | undefined {
		// Disabling the editor after serialization cannot change the package
		// type of the bytes a host is still naming or encrypting.
		return this.#savedExtension;
	}

	get hasProjectChanges(): boolean {
		return !!this.#draft || this.#active?.hasProjectChanges === true;
	}

	/** A serialization can outlive the VBA write itself, particularly while encrypting.
	 * Restoring the same pending draft in a mounted editor preserves its identity. */
	saveCheckpoint(): () => void {
		const generation = this.#generation;
		const current = () => this.#draft ?? this.#active?.editedProject;
		const project = current();
		const revision = project?.editRevision;
		return () => {
			if (
				generation !== this.#generation ||
				project !== current() ||
				revision !== project?.editRevision
			)
				throw new Error('The document or its VBA project changed while saving.');
		};
	}

	get removesSignature(): boolean {
		return (this.#draft ?? this.#active?.editedProject)?.signaturesWillBeRemoved === true;
	}

	/** Keep the project and revision together across the copy prompt and encryption. */
	binaryProjectEdit(host: 'excel' | 'word') {
		const session = this.#active;
		const project = session?.editedProject;
		const revision = session?.editRevision;
		const projectRevision = project?.editRevision;
		if (
			!this.enabled ||
			!session ||
			revision === undefined ||
			!project ||
			project.host !== host ||
			project.signature.signed ||
			project.hasDetachedWorksheetEdits
		)
			return undefined;
		return {
			project,
			current: () =>
				this.enabled &&
				session === this.#active &&
				session.editedProject === project &&
				session.editRevision === revision &&
				project.editRevision === projectRevision,
		};
	}

	async preparePresentationSave(macroEnabled: boolean, recovery: boolean, extension = 'pptm') {
		return (await this.preparePresentationEdit(macroEnabled, recovery, extension))?.vbaProject;
	}

	async preparePresentationEdit(macroEnabled: boolean, recovery: boolean, extension = 'pptm') {
		const generation = this.#generation;
		const session = await this.#savingSession(generation);
		if (!session) return undefined;
		const edit = await session.preparePresentationEdit(macroEnabled, recovery, extension);
		if (generation !== this.#generation || !this.enabled)
			throw new Error('The presentation changed while saving its VBA project.');
		return edit;
	}

	dispose(): void {
		this.#generation++;
		this.#draft = this.#active?.editedProject ?? this.#draft;
		this.#session = undefined;
		this.#active?.dispose();
		this.#active = undefined;
	}

	destroy(): void {
		this.#events.abort();
		this.#observer?.disconnect();
		this.#source = undefined;
		this.dispose();
		this.#draft = undefined;
	}
}

type PresentationVbaOptions = Omit<
	VbaDocumentSessionOptions,
	'product' | 'appName' | 'dialogs' | 'notices'
>;

type PresentationVbaSource = {
	readonly bytes: Uint8Array | ArrayBuffer;
	readonly macroEnabled: boolean;
	readonly suspicious?: boolean;
};

/** Hosts the same VBA session in the suite and in a PowerPoint binding. */
export function createPresentationVba(host: HTMLElement, options: PresentationVbaOptions) {
	const notices = host.ownerDocument.createElement('div');
	host.setAttribute('data-office-vba', '');
	host.prepend(notices);
	const product = new ProductVba(host, () => ({
		...options,
		product: 'powerpoint',
		appName: 'Microsoft PowerPoint',
		dialogs: host,
		notices,
	}));
	let macroEnabled = false;
	const savedExtension = () => product.savedExtension ?? (macroEnabled ? 'pptm' : undefined);
	return {
		document(source?: PresentationVbaSource) {
			macroEnabled = source?.macroEnabled ?? false;
			product.document(
				source && {
					bytes: () => source.bytes,
					options: { mainPart: 'ppt/presentation.xml' },
					suspicious: source.suspicious ?? false,
				},
				macroEnabled || source?.suspicious === true,
			);
		},
		async save(serialize: (format: 'pptx' | 'pptm') => Promise<Uint8Array>) {
			return product.save(serialize(savedExtension() === 'pptm' ? 'pptm' : 'pptx'));
		},
		saveMacroCopy: (bytes: Uint8Array) => product.save(bytes),
		savedExtension,
		dispose() {
			product.destroy();
			notices.remove();
			host.removeAttribute('data-office-vba');
		},
	};
}
