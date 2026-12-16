import type { DocumentStorage } from 'ooxml-core/embedding';
import { createRecoveryScheduler } from '../recovery-scheduler';
import type { OfficeOptionValues } from '../dialog/options-dialog';
import { RecoverDialog } from './recover-dialog';
import { DEFAULT_RECOVERY_OPTIONS, recoverMinutes } from './recovery-options';
import {
	indexedDbRecoveryStore,
	type RecoveryEntry,
	RecoverySlot,
	replaceRecovery,
	storageRecoveryStore,
} from './recovery-store';

type RecoveryOptions = typeof DEFAULT_RECOVERY_OPTIONS;
type Product = 'docx' | 'xlsx';
interface OpenedFile {
	name: string;
	original: Uint8Array;
	/** A recovery snapshot cannot establish ownership of the original macro project. */
	protectOriginal?: boolean;
	restore(bytes: Uint8Array, source: RecoveryEntry): Promise<void>;
}

interface RecoveryHost {
	element: HTMLElement;
	storage(): DocumentStorage | undefined;
	canRecover(): boolean;
	dirty(): boolean;
	requiresCopy?(): boolean;
	snapshot(): Promise<Uint8Array | undefined>;
	report(message: string, failed?: boolean): void;
	locale(): string;
	t(text: string): string;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
	a.byteLength === b.byteLength && a.every((value, index) => value === b[index]);

/** Keeps one recovery copy of an open file, independently of the user's normal saves. */
export class FileRecovery {
	readonly #key: string;
	readonly #browserStore;
	readonly #scheduler = createRecoveryScheduler({ tick: () => this.#tick() });
	#options: RecoveryOptions;
	#connected = false;
	#file: Omit<OpenedFile, 'original'> | undefined;
	#original: Uint8Array | undefined;
	#dialog: RecoverDialog | undefined;
	#lookup = 0;
	#slot = new RecoverySlot();
	constructor(
		product: Product,
		private readonly host: RecoveryHost,
	) {
		this.#key = `ooxml.${product}.recoveryOptions`;
		this.#browserStore = indexedDbRecoveryStore(`ooxml-${product}-recovery`, 'files');
		this.#options = this.#readOptions();
	}
	get options(): RecoveryOptions {
		return { ...this.#options };
	}
	get requiresCopy(): boolean {
		return this.#file?.protectOriginal === true;
	}
	apply(values: OfficeOptionValues, changed: readonly string[]): void {
		if (!changed.includes('autoRecover') && !changed.includes('autoRecoverMinutes')) return;
		this.#setOptions({
			autoRecover: values.autoRecover === true,
			autoRecoverMinutes: recoverMinutes(
				values.autoRecoverMinutes,
				this.#options.autoRecoverMinutes,
			),
		});
		try {
			this.host.element.ownerDocument.defaultView?.localStorage.setItem(
				this.#key,
				JSON.stringify(this.#options),
			);
		} catch {
			// Keep the setting for this page session.
		}
		this.host.element.ownerDocument.dispatchEvent(
			new CustomEvent(this.#key, { detail: this.#options }),
		);
	}
	connect(): void {
		if (this.#connected) return;
		this.#connected = true;
		const doc = this.host.element.ownerDocument;
		doc.addEventListener('visibilitychange', this.#hidden);
		doc.addEventListener(this.#key, this.#settingsChanged);
		doc.defaultView?.addEventListener('storage', this.#storageChanged);
		this.#schedule();
		this.#check();
	}
	disconnect(): void {
		this.#connected = false;
		this.#scheduler.clear();
		++this.#lookup;
		this.#dialog?.close();
		const doc = this.host.element.ownerDocument;
		doc.removeEventListener('visibilitychange', this.#hidden);
		doc.removeEventListener(this.#key, this.#settingsChanged);
		doc.defaultView?.removeEventListener('storage', this.#storageChanged);
	}
	reset(): void {
		this.#slot = new RecoverySlot();
		this.#file = undefined;
		this.#original = undefined;
		++this.#lookup;
		this.#dialog?.close();
	}
	opened({ original, ...file }: OpenedFile, restored?: RecoveryEntry): void {
		this.reset();
		this.#file = file;
		if (restored) {
			if (restored.requiresCopy) file.protectOriginal = true;
			this.#slot.accept(restored);
			return;
		}
		this.#original = original;
		this.#check();
	}
	saved(): void {
		this.saveAcknowledgement()();
	}
	/** Capture the open file before an explicit save that may take time. */
	saveAcknowledgement(): (name?: string) => void {
		const file = this.#file;
		const store = this.#store();
		const slot = this.#slot;
		return (name) => {
			if (!file || file !== this.#file) return;
			++this.#lookup;
			this.#dialog?.close();
			if (name && name !== file.name) {
				this.#file = { ...file, name };
				this.#slot = new RecoverySlot();
			}
			if (store) void this.#scheduler.run(() => slot.replace(store, file.name)).catch(() => {});
		};
	}
	#readOptions(): RecoveryOptions {
		try {
			const storage = this.host.element.ownerDocument.defaultView?.localStorage;
			const values: unknown = JSON.parse(storage?.getItem(this.#key) ?? 'null');
			if (
				values &&
				typeof values === 'object' &&
				'autoRecover' in values &&
				'autoRecoverMinutes' in values
			)
				return {
					autoRecover: values.autoRecover === true,
					autoRecoverMinutes: recoverMinutes(
						values.autoRecoverMinutes,
						DEFAULT_RECOVERY_OPTIONS.autoRecoverMinutes,
					),
				};
		} catch {
			// Storage can be unavailable.
		}
		return { ...DEFAULT_RECOVERY_OPTIONS };
	}
	#setOptions(options: RecoveryOptions): void {
		if (
			this.#options.autoRecover === options.autoRecover &&
			this.#options.autoRecoverMinutes === options.autoRecoverMinutes
		)
			return;
		this.#options = { ...options };
		this.#schedule();
	}
	#settingsChanged = (event: Event): void => {
		if (event instanceof CustomEvent && event.detail) this.#setOptions(event.detail);
	};
	#storageChanged = (event: StorageEvent): void => {
		if (event.key === null || event.key === this.#key) this.#setOptions(this.#readOptions());
	};
	#store() {
		return storageRecoveryStore(this.host.storage()) ?? this.#browserStore;
	}
	#hidden = (): void => {
		if (this.host.element.ownerDocument.visibilityState === 'hidden') void this.#write();
	};
	#schedule(): void {
		this.#scheduler.clear();
		if (this.#connected && this.#options.autoRecover)
			this.#scheduler.arm(this.#options.autoRecoverMinutes * 60_000);
	}
	#tick(): void {
		this.#schedule();
		void this.#write();
	}
	async #write(): Promise<void> {
		const ready = () =>
			this.#connected && this.#options.autoRecover && this.host.canRecover() && this.host.dirty();
		if (!this.#file || !ready()) return;
		try {
			await this.#scheduler.run(async () => {
				const file = this.#file;
				const store = this.#store();
				const lookup = this.#lookup;
				if (!file || !store || !ready()) return;
				const bytes = await this.host.snapshot();
				if (bytes && lookup === this.#lookup && ready())
					await this.#slot.replace(store, file.name, {
						name: file.name,
						bytes,
						savedAt: Date.now(),
						...(file.protectOriginal || this.host.requiresCopy?.() ? { requiresCopy: true } : {}),
					});
			});
		} catch {
			// A failed recovery write leaves the document dirty; normal Save is still available.
		}
	}
	#check(): void {
		const original = this.#original;
		if (!this.#connected || !this.#file || !original) return;
		this.#original = undefined;
		void this.#offer(this.#file, original).catch(() => {});
	}
	async #offer(file: Omit<OpenedFile, 'original'>, original: Uint8Array): Promise<void> {
		const store = this.#store();
		const lookup = ++this.#lookup;
		const current = () => lookup === this.#lookup && this.host.canRecover() && !this.host.dirty();
		if (!store || !this.host.canRecover()) return;
		const entry = await this.#scheduler.run(() => store.get(file.name));
		const root = this.host.element.shadowRoot;
		if (!entry || lookup !== this.#lookup) return;
		if (sameBytes(original, entry.bytes)) {
			this.#slot.accept(entry);
			return;
		}
		if (!current() || !root) return;
		this.#dialog ??= new RecoverDialog(
			root,
			this.host.report,
			this.host.locale,
			this.host.t,
			'Recover unsaved changes',
			'Restored {name}. Save to keep your changes.',
		);
		this.#dialog.show({
			name: file.name,
			savedAt: entry.savedAt,
			restore: async () => {
				if (!current())
					throw new Error(this.host.t('Reopen the file to restore the recovery copy.'));
				await file.restore(entry.bytes, entry);
			},
			discard: async () => {
				const discarded = await this.#scheduler.run(() =>
					current() ? replaceRecovery(store, file.name, entry) : Promise.resolve(false),
				);
				if (!discarded)
					throw new Error(this.host.t('Reopen the file to restore the recovery copy.'));
			},
		});
	}
}
