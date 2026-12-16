// The update scan for providers that apply sync messages themselves. y-websocket decodes and
// applies every sync message it receives inside its own handler, so an update never passes through
// `applyUpdateSafe`. Its providers keep a per-instance `messageHandlers` table; this replaces the
// sync entry with one that scans the update first (see `update-scan.ts`) and drops a message over
// budget before Yjs decodes it. The caller hears each refusal and decides what the session does
// next; `adaptYjsProvider` and PowerPoint stop syncing. New code.
import * as decoding from 'lib0/decoding';

import {
	type AwarenessClockLike,
	type AwarenessLimits,
	scanAwarenessFor,
	scanAwarenessUpdate,
} from './awareness-scan';
import { MAX_UPDATE_BYTES } from './codec';
import { UpdateRefusedError } from './refusal';
import { scanUpdate, type UpdateLimits } from './update-scan';

const MESSAGE_SYNC = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;
const MESSAGE_AWARENESS = 1;

type MessageHandler = (encoder: unknown, decoder: decoding.Decoder, ...rest: unknown[]) => void;

/** A y-websocket `WebsocketProvider`, structurally: its per-instance message handler table. */
export interface MessageHandlerProviderLike {
	messageHandlers?: (MessageHandler | undefined)[];
}

export interface ProviderGuardOptions extends UpdateLimits, AwarenessLimits {
	/** Largest update accepted. Default {@link MAX_UPDATE_BYTES}. */
	maxBytes?: number;
	/** Told about each dropped message, with why it was refused. */
	onRejected?: (error: UpdateRefusedError) => void;
	/**
	 * Told about each dropped awareness (presence) message. It is only dropped: presence is
	 * ephemeral, so unlike a refused update it does not end the session.
	 */
	onAwarenessRejected?: (reason: string) => void;
}

/**
 * Make `provider` scan each incoming update before it is decoded, dropping one that is too large or
 * would allocate more than `options` allow. Returns false when the provider has no handler table to
 * guard (it is not a y-websocket provider), in which case nothing changed.
 */
export function guardProviderUpdates(
	provider: MessageHandlerProviderLike,
	options: ProviderGuardOptions = {},
): boolean {
	const handlers = provider.messageHandlers;
	const sync = handlers?.[MESSAGE_SYNC];
	if (!handlers || typeof sync !== 'function') return false;
	const maxBytes = options.maxBytes ?? MAX_UPDATE_BYTES;
	handlers[MESSAGE_SYNC] = (encoder, decoder, ...rest) => {
		const peek = decoding.clone(decoder);
		let refused: UpdateRefusedError | undefined;
		try {
			const kind = decoding.readVarUint(peek);
			if (kind === SYNC_STEP_2 || kind === SYNC_UPDATE) {
				const update = decoding.readVarUint8Array(peek);
				if (update.byteLength > maxBytes)
					refused = new UpdateRefusedError(
						'too-large',
						`update exceeds the ${maxBytes} byte limit`,
					);
				else {
					const scan = scanUpdate(update, options);
					if (!scan.ok)
						refused = new UpdateRefusedError(
							scan.overLimit ? 'too-large' : 'malformed',
							scan.reason,
						);
				}
			}
		} catch {
			refused = new UpdateRefusedError('malformed', 'malformed sync message');
		}
		if (refused) {
			options.onRejected?.(refused);
			return;
		}
		sync(encoder, decoder, ...rest);
	};
	guardAwareness(handlers, options);
	return true;
}

type Owner = { awareness?: Partial<AwarenessClockLike> };

/** y-websocket passes the provider (and with it its awareness) after the encoder and decoder. */
function guardAwareness(
	handlers: (MessageHandler | undefined)[],
	options: ProviderGuardOptions,
): void {
	const original = handlers[MESSAGE_AWARENESS];
	if (typeof original !== 'function') return;
	handlers[MESSAGE_AWARENESS] = (encoder, decoder, ...rest) => {
		let reason: string | undefined;
		try {
			const update = decoding.readVarUint8Array(decoding.clone(decoder));
			const awareness = (rest[0] as Owner | undefined)?.awareness;
			const scan =
				awareness?.meta && awareness.getStates
					? scanAwarenessFor(awareness as AwarenessClockLike, update, options)
					: scanAwarenessUpdate(update, new Map(), options);
			if (!scan.ok) reason = scan.reason;
		} catch {
			reason = 'malformed awareness message';
		}
		if (reason !== undefined) return options.onAwarenessRejected?.(reason);
		original(encoder, decoder, ...rest);
	};
}
