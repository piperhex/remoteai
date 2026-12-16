// The stock provider: Yjs document sync plus awareness over any {@link Transport}, using the
// y-websocket wire format (message type 0 = sync, 1 = awareness; sync sub-types step1/step2/update),
// so a stock y-websocket server works with a WebSocket transport. Inbound payloads are decoded
// defensively: a malformed or oversized message is reported as an `error` event and dropped, never
// thrown, and updates are validated before they touch the document (see codec.ts). A refused
// update stops the sync: this copy would lack it, and every later change that builds on it, so the
// provider disconnects with status `error` and an `UpdateRefusedError` instead of drifting silently.
// New code written for the collab area; protocol constants follow y-protocols.
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as Y from 'yjs';
import { MAX_UPDATE_BYTES, validateUpdate } from './codec';
import { type AwarenessLimits, scanAwarenessFor } from './awareness-scan';
import { Emitter } from './emitter';
import { UpdateRefusedError } from './refusal';
import type {
	ConnectionStatus,
	ProviderContext,
	ProviderEvents,
	SyncProvider,
	Transport,
} from './provider';

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_QUERY_AWARENESS = 3;
const SYNC_STEP1 = 0;
const SYNC_STEP2 = 1;
const SYNC_UPDATE = 2;

export interface TransportProviderOptions extends AwarenessLimits {
	transport: Transport;
	/** Reject inbound messages larger than this. Default 32 MiB. */
	maxMessageBytes?: number;
}

/** Create the provider factory for a session: `provider: transportProvider({ transport })`. */
export function transportProvider(
	options: TransportProviderOptions,
): (context: ProviderContext) => SyncProvider {
	return (context) => createTransportProvider(context, options);
}

export function createTransportProvider(
	{ doc, awareness }: ProviderContext,
	options: TransportProviderOptions,
): SyncProvider {
	const { transport, maxMessageBytes = MAX_UPDATE_BYTES } = options;
	const events = new Emitter<ProviderEvents>();
	let status: ConnectionStatus = 'disconnected';
	let synced = false;
	let open = false;
	let destroyed = false;
	/** An update was refused: the connection ends in `error` until `connect` is called again. */
	let refused = false;
	const origin = {}; // identifies our own writes so they are not echoed back

	const setStatus = (next: ConnectionStatus): void => {
		if (status === next) return;
		status = next;
		events.emit('status', next);
	};
	const setSynced = (next: boolean): void => {
		if (synced === next) return;
		synced = next;
		events.emit('synced', next);
	};
	const fail = (reason: string): void => events.emit('error', new Error(reason));
	/** Stop syncing: the document keeps what it has, and nothing more is sent or received. */
	// The reason comes first, so a listener hearing the status change already knows why.
	const refuse = (error: UpdateRefusedError): void => {
		refused = true;
		events.emit('error', error);
		transport.disconnect();
		open = false;
		setSynced(false);
		dropRemotePeers();
		setStatus('error');
	};

	const send = (encoder: encoding.Encoder): void => {
		if (open) transport.send(encoding.toUint8Array(encoder));
	};
	const sendStep1 = (): void => {
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, MESSAGE_SYNC);
		encoding.writeVarUint(encoder, SYNC_STEP1);
		encoding.writeVarUint8Array(encoder, Y.encodeStateVector(doc));
		send(encoder);
	};
	const sendAwareness = (clients: number[]): void => {
		if (clients.length === 0) return;
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
		encoding.writeVarUint8Array(
			encoder,
			awarenessProtocol.encodeAwarenessUpdate(awareness, clients),
		);
		send(encoder);
	};
	const handshake = (): void => {
		sendStep1();
		// Re-setting the state bumps the awareness clock: peers that already recorded our departure
		// (clock + 1) would otherwise ignore the announcement. The update event broadcasts it.
		const local = awareness.getLocalState();
		if (local !== null) awareness.setLocalState(local);
	};

	const sendUpdate = (update: Uint8Array): void => {
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, MESSAGE_SYNC);
		encoding.writeVarUint(encoder, SYNC_UPDATE);
		encoding.writeVarUint8Array(encoder, update);
		send(encoder);
	};
	const onDocUpdate = (update: Uint8Array, updateOrigin: unknown): void => {
		if (updateOrigin !== origin && open) sendUpdate(update);
	};
	const onAwarenessUpdate = (
		change: { added: number[]; updated: number[]; removed: number[] },
		updateOrigin: unknown,
	): void => {
		if (updateOrigin === origin) return;
		sendAwareness([...change.added, ...change.updated, ...change.removed]);
	};

	const readSync = (decoder: decoding.Decoder): void => {
		const kind = decoding.readVarUint(decoder);
		const payload = decoding.readVarUint8Array(decoder);
		if (kind === SYNC_STEP1) {
			// Announce ourselves before the reply completes the newcomer's sync, so it knows who is
			// in the room when it decides whether to seed an empty document.
			if (awareness.getLocalState() !== null) sendAwareness([doc.clientID]);
			const encoder = encoding.createEncoder();
			encoding.writeVarUint(encoder, MESSAGE_SYNC);
			encoding.writeVarUint(encoder, SYNC_STEP2);
			let diff: Uint8Array;
			try {
				diff = Y.encodeStateAsUpdate(doc, payload);
			} catch {
				return fail('malformed state vector');
			}
			encoding.writeVarUint8Array(encoder, diff);
			return send(encoder);
		}
		if (kind !== SYNC_STEP2 && kind !== SYNC_UPDATE) return fail(`unknown sync message ${kind}`);
		const checked = validateUpdate(payload, maxMessageBytes);
		if (!checked.ok) return refuse(new UpdateRefusedError(checked.code, checked.reason));
		try {
			Y.applyUpdate(doc, payload, origin);
		} catch (cause) {
			// The update was well formed and Yjs integrated it; a listener of the document threw.
			// That is this client's error, not a refusal, so sync goes on.
			return fail(
				`a document listener failed: ${cause instanceof Error ? cause.message : String(cause)}`,
			);
		}
		if (kind === SYNC_STEP2) setSynced(true);
	};

	/** Presence is ephemeral: an update over budget is dropped and reported, and sync goes on. */
	const readAwareness = (update: Uint8Array): void => {
		const scan = scanAwarenessFor(awareness, update, options);
		if (!scan.ok) return fail(`awareness update dropped: ${scan.reason}`);
		awarenessProtocol.applyAwarenessUpdate(awareness, update, origin);
	};

	const onMessage = (data: Uint8Array): void => {
		if (destroyed) return;
		if (data instanceof Uint8Array && data.byteLength > maxMessageBytes)
			return refuse(
				new UpdateRefusedError('too-large', `message exceeds the ${maxMessageBytes} byte limit`),
			);
		if (!(data instanceof Uint8Array) || data.byteLength === 0)
			return fail('message is empty or not binary');
		try {
			const decoder = decoding.createDecoder(data);
			const type = decoding.readVarUint(decoder);
			if (type === MESSAGE_SYNC) readSync(decoder);
			else if (type === MESSAGE_AWARENESS) readAwareness(decoding.readVarUint8Array(decoder));
			else if (type === MESSAGE_QUERY_AWARENESS) sendAwareness([...awareness.getStates().keys()]);
			// Other types (auth, custom) are ignored for forward compatibility.
		} catch (cause) {
			fail(`malformed message: ${cause instanceof Error ? cause.message : String(cause)}`);
		}
	};

	const dropRemotePeers = (): void => {
		const remote = [...awareness.getStates().keys()].filter((id) => id !== doc.clientID);
		if (remote.length > 0) awarenessProtocol.removeAwarenessStates(awareness, remote, origin);
	};

	const connect = (): void => {
		if (destroyed) return;
		refused = false;
		setStatus('connecting');
		transport.connect({
			open: () => {
				if (destroyed) return;
				open = true;
				setStatus('connected');
				handshake();
			},
			close: () => {
				open = false;
				setSynced(false);
				dropRemotePeers();
				if (!destroyed) setStatus(refused ? 'error' : 'disconnected');
			},
			message: onMessage,
			error: (error) => {
				if (error instanceof UpdateRefusedError) refused = true;
				events.emit('error', error);
				if (!open) setStatus('error');
			},
			peer: () => {
				if (open && !destroyed) handshake();
			},
		});
	};

	doc.on('update', onDocUpdate);
	awareness.on('update', onAwarenessUpdate);

	return {
		get status() {
			return status;
		},
		get synced() {
			return synced;
		},
		connect,
		resync: () => {
			if (destroyed || !open) return;
			setSynced(false);
			handshake();
			// Step 1 pulls missing remote updates. Also repair local updates that the remote missed.
			sendUpdate(Y.encodeStateAsUpdate(doc));
		},
		disconnect: () => {
			if (destroyed) return;
			// Tell peers we are gone before the channel closes.
			const local = awareness.getLocalState();
			if (open && local !== null) awareness.setLocalState(null); // broadcasts the removal
			transport.disconnect();
			open = false;
			if (local !== null) awareness.setLocalState(local); // restored for the next connect
			setSynced(false);
			dropRemotePeers();
			setStatus('disconnected');
		},
		destroy: () => {
			if (destroyed) return;
			if (open) awareness.setLocalState(null);
			destroyed = true;
			open = false;
			doc.off('update', onDocUpdate);
			awareness.off('update', onAwarenessUpdate);
			transport.disconnect();
			events.clear();
		},
		on: (event, listener) => events.on(event, listener),
	};
}
