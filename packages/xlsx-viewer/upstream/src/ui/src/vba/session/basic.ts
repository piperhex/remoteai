import type { BasicDocumentKind } from 'ooxml-core/vba';
import {
	inspectBasicVbaProject,
	listOpenDocumentBasicModules,
	type BasicVbaProject,
} from 'ooxml-core/vba/run';
import type { OfficeUiVbaBasicPicker } from '../basic-picker';
import type { VbaUiStrings } from '../strings/index';

export type BasicBytes = () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;

/** Keep one immutable package snapshot per document. Disposing the session
 * also invalidates any outstanding catalog read or source inspection. */
export class BasicSelection {
	#picker: OfficeUiVbaBasicPicker | undefined;
	#reading = false;
	#disposed = false;
	#snapshot: Uint8Array | undefined;
	#entries?: Awaited<ReturnType<typeof listOpenDocumentBasicModules>>;
	project?: BasicVbaProject;
	constructor(
		readonly kind: BasicDocumentKind,
		readonly source: BasicBytes,
	) {}

	async #prepare(
		host: HTMLElement | ShadowRoot,
		locale: string,
		strings: VbaUiStrings,
		notice: (message: string) => void,
	) {
		if (this.#disposed || this.#reading || this.#picker) return false;
		this.#reading = true;
		try {
			if (!this.#snapshot) {
				const source = await this.source();
				if (this.#disposed) return;
				this.#snapshot =
					source instanceof Uint8Array ? Uint8Array.from(source) : new Uint8Array(source.slice(0));
			}
			const bytes = this.#snapshot;
			const entries = (this.#entries ??= await listOpenDocumentBasicModules(bytes, this.kind));
			if (this.#disposed) return;
			if (!entries.length) {
				notice(strings.basicEmpty);
				return;
			}
			const dialog = host.ownerDocument.createElement(
				'office-ui-vba-basic-picker',
			) as OfficeUiVbaBasicPicker;
			this.#picker = dialog;
			dialog.entries = entries;
			dialog.locale = locale;
			return { bytes, dialog };
		} catch {
			if (!this.#disposed) notice(strings.basicUnavailable);
		} finally {
			this.#reading = false;
		}
	}

	async open(
		host: HTMLElement | ShadowRoot,
		locale: string,
		strings: VbaUiStrings,
		notice: (message: string) => void,
		picked: (project: BasicVbaProject) => void,
	) {
		const prepared = await this.#prepare(host, locale, strings, notice);
		if (!prepared || this.#disposed) return;
		const { bytes, dialog } = prepared;
		dialog.selection = new Set(
			dialog.entries.filter((e) => this.project?.module(e.name)?.library === e.library),
		);
		dialog.cancel = () => {
			if (this.#picker !== dialog) return;
			this.#picker = undefined;
			dialog.remove();
		};
		dialog.choose = async (selection) => {
			if (dialog.busy || !selection.length || this.#picker !== dialog) return;
			dialog.busy = true;
			let selected;
			try {
				selected = await inspectBasicVbaProject(bytes, this.kind, selection);
			} catch {
				dialog.unavailable = true;
				dialog.busy = false;
				return;
			}
			if (this.#picker !== dialog || this.#disposed || !dialog.isConnected) return;
			dialog.cancel?.();
			picked(selected);
		};
		host.append(dialog);
	}

	/** Save As is independent of the running project. Each new copy starts
	 * with an empty selection, even if the user previously enabled modules. */
	async copy(
		host: HTMLElement | ShadowRoot,
		locale: string,
		strings: VbaUiStrings,
		notice: (message: string) => void,
	) {
		const prepared = await this.#prepare(host, locale, strings, notice);
		if (this.#disposed) return false;
		if (!prepared) return prepared;
		const { bytes, dialog } = prepared;
		dialog.forCopy = true;
		type Copy = { basicModules?: { source: Uint8Array; modules: typeof dialog.entries } };
		return new Promise<Copy | false>((resolve) => {
			const finish = (copy: Copy | false) => {
				if (this.#picker !== dialog) return;
				this.#picker = undefined;
				dialog.remove();
				resolve(copy);
			};
			dialog.cancel = () => finish(false);
			dialog.choose = (selection) => {
				if (this.#disposed || !dialog.isConnected || this.#picker !== dialog) return;
				finish(
					selection.length ? { basicModules: { source: bytes.slice(), modules: selection } } : {},
				);
			};
			host.append(dialog);
		});
	}

	dispose() {
		this.#disposed = true;
		this.#picker?.cancel?.();
		this.#snapshot = undefined;
	}
}
