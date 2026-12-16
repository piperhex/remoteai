import { VbaHostError } from './host-objects';
import type { VbaRunResult } from './protocol';
import type { VbaWireValue } from './wire';

/**
 * One Show statement owns one dialog. The Worker asks for the next action after
 * Activate and after each control handler. There is never a nested runner.run().
 */
export class ModalForm {
	#shown = false;
	#send: ((action: VbaWireValue) => void) | undefined;
	#ack: ((result: VbaRunResult) => void) | undefined;

	constructor(
		readonly module: string,
		readonly visible: () => boolean,
		readonly present: () => void,
		readonly dismiss: () => void,
	) {}

	get waiting(): boolean {
		return !!this.#send;
	}

	get shown(): boolean {
		return this.#shown;
	}

	/** Called only for an enabled control with a registered Sub on the bound form. */
	action(procedure: string): Promise<VbaRunResult> {
		const send = this.#send;
		if (!send) throw new VbaHostError(5);
		this.#send = undefined;
		return new Promise((resolve) => {
			this.#ack = resolve;
			send({ t: 'string', v: procedure });
		});
	}

	async next(): Promise<VbaWireValue> {
		this.#ack?.({ status: 'completed', ok: true });
		this.#ack = undefined;
		if (!this.visible()) return { t: 'empty' };
		return new Promise((resolve) => {
			this.#send = resolve;
			if (!this.#shown) {
				this.#shown = true;
				this.present();
			}
		});
	}

	/** On cancel, timeout or handler failure, settle both sides of a pending action. */
	finish(result: VbaRunResult): void {
		this.#ack?.(result);
		this.#ack = undefined;
		this.#send?.({ t: 'empty' });
		this.#send = undefined;
		this.dismiss();
	}
}
