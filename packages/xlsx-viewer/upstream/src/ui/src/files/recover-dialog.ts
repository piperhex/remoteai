import { defineButton } from '../ribbon/button';
import { defineDialog } from '../dialog/dialog';

export interface RecoveryOffer {
	name: string;
	savedAt: number;
	restore(): Promise<void>;
	discard(): Promise<void>;
}

type Dialog = HTMLElement & { open: boolean; show(): void; close(): void };

/**
 * "Recover Drawing": shown when a file is opened that has a kept AutoRecover copy. The file name
 * and time are user data and go in as text only. Restore opens the kept copy; Discard deletes it;
 * closing the dialog keeps it for next time.
 */
export class RecoverDialog {
	readonly dialog: Dialog;
	readonly #message: HTMLElement;
	#offer: RecoveryOffer | undefined;
	constructor(
		root: ShadowRoot,
		/** Told what was done, for the status line. */
		private readonly done: (message: string, failed?: boolean) => void,
		private readonly locale: () => string | undefined = () => undefined,
		private readonly translate: (text: string) => string = (text) => text,
		private readonly heading = 'Recover Drawing',
		private readonly restored = 'Restored {name}. Save a copy to keep it.',
	) {
		defineButton();
		defineDialog();
		const doc = root.ownerDocument;
		this.dialog = doc.createElement('office-ui-dialog') as Dialog;
		this.dialog.className = 'recover-dialog';

		this.#message = doc.createElement('p');
		this.dialog.append(this.#message);
		for (const [name, command] of [
			['Keep for later', 'later'],
			['Discard', 'discard'],
			['Restore', 'restore'],
		] as const) {
			const button = doc.createElement('office-ui-button');
			button.slot = 'footer';
			button.dataset.recoveryLabel = name;
			button.setAttribute('command', `recover-${command}`);
			button.addEventListener('office-command', () => void this.#choose(command));
			this.dialog.append(button);
		}
		root.append(this.dialog);
	}
	show(offer: RecoveryOffer): void {
		this.#offer = offer;
		const when = new Date(offer.savedAt).toLocaleString(this.locale());
		this.dialog.setAttribute('heading', this.translate(this.heading));
		for (const button of this.dialog.querySelectorAll<HTMLElement>('[data-recovery-label]'))
			button.setAttribute('label', this.translate(button.dataset.recoveryLabel ?? ''));
		this.#message.textContent = this.translate(
			'A copy of {name} with unsaved changes was kept on this device on {time}. Restore it?',
		).replace(/\{(name|time)\}/g, (_, key) => (key === 'name' ? offer.name : when));
		this.dialog.show();
	}
	close(): void {
		this.#offer = undefined;
		if (this.dialog.open) this.dialog.close();
	}
	async #choose(choice: 'later' | 'discard' | 'restore'): Promise<void> {
		const offer = this.#offer;
		this.#offer = undefined;
		this.dialog.close();
		if (!offer || choice === 'later') return;
		try {
			if (choice === 'restore') {
				await offer.restore();
				this.done(this.translate(this.restored).replace('{name}', () => offer.name));
			} else {
				await offer.discard();
				this.done(
					this.translate('Discarded the kept copy of {name}.').replace('{name}', () => offer.name),
				);
			}
		} catch (error) {
			this.done(
				error instanceof Error
					? error.message
					: this.translate('The kept copy could not be restored.'),
				true,
			);
		}
	}
}
