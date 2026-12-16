import * as Y from 'yjs';

import { applyUpdateSafe, MAX_UPDATE_BYTES, validateUpdate } from './codec';
import { encodeBase64 } from '../digest/base64';
import { sha256 } from '../digest/sha256';

const HEADER = 'base-overlay:v1';
const CHANGES = 'base-overlay:v1:changes';

export interface BaseOverlayOptions {
	/** A dedicated room, synchronized before opening. Do not connect the editor document directly. */
	room: Y.Doc;
	/** Immutable package/version identity, not the name of the latest export. */
	baseId: string;
	/** The same full V1 update on each peer, including identical Yjs item identities. */
	base: Uint8Array;
	/** Only the host provisioning a new, empty room may set this. */
	initialize?: boolean;
	/** Total bytes of edit payloads, excluding the separately supplied base and envelope. */
	maxBytes?: number;
	/** Stop editing and recover unsaved work from the local document on failure. */
	onError: (error: Error) => void;
}

export interface BaseOverlay {
	/** The materialized, local editor document. Only the room travels over the provider. */
	readonly doc: Y.Doc;
	/** A failure is terminal. Do not report the local document as saved after a refusal. */
	readonly error: Error | undefined;
	/** Detach and destroy the local document, leaving the host's room intact. */
	destroy: () => void;
}

/**
 * Open an append-only overlay on an immutable Yjs update. A plain differential update may
 * refer to items absent from a persistence server. Store it as binary data in a separate,
 * self-contained Yjs room instead. Only editors integrate it against the base. Rotate to
 * a new room at a coordinated checkpoint rather than pruning changes under live peers.
 */
export function openBaseOverlay(options: BaseOverlayOptions): BaseOverlay {
	const { room, baseId, base, onError, maxBytes = MAX_UPDATE_BYTES } = options;
	if (!baseId || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
		throw new Error('Expected an immutable base ID and a positive overlay budget.');
	}
	if (
		options.initialize &&
		(room.share.size || Y.decodeStateVector(Y.encodeStateVector(room)).size > 0)
	) {
		throw new Error('Initialize an overlay only in a new room.');
	}
	if (room.store.pendingStructs || room.store.pendingDs) {
		throw new Error('Missing dependencies in the overlay room.');
	}
	const header = room.getMap<string>(HEADER);
	const changes = room.getArray<Uint8Array>(CHANGES);
	// Concurrent identical headers leave a tombstone. Only deleted edits truncate history.
	for (const structs of room.store.clients.values()) {
		if (structs.some((item) => item instanceof Y.Item && item.parent === changes && item.deleted)) {
			throw new Error('Overlay history must be append-only.');
		}
	}
	const identity = JSON.stringify([baseId, encodeBase64(sha256(base))]);
	const doc = new Y.Doc();
	const incoming = {};
	const outgoing = {};
	let bytes = 0;
	let error: Error | undefined;
	let destroyed = false;

	function checkIdentity(): void {
		if (header.get('base') !== identity) throw new Error('Missing or mismatched overlay base.');
	}

	function reserve(update: Uint8Array): void {
		if (!(update instanceof Uint8Array) || update.length > maxBytes - bytes) {
			throw new Error('Invalid or oversized overlay.');
		}
		bytes += update.length;
	}

	function receive(update: Uint8Array): void {
		reserve(update);
		const result = applyUpdateSafe(doc, update, incoming);
		if (!result.ok) throw new Error(result.reason);
	}

	function requireCompleteHistory(): void {
		if (doc.store.pendingStructs || doc.store.pendingDs) {
			throw new Error('Missing dependencies in overlay history.');
		}
	}

	function detach(): void {
		header.unobserve(onHeader);
		changes.unobserve(onChanges);
		doc.off('update', publish);
	}

	function fail(cause: unknown): void {
		if (error || destroyed) return;
		error = cause instanceof Error ? cause : new Error(String(cause));
		detach();
		onError(error);
	}

	function onHeader(): void {
		try {
			checkIdentity();
		} catch (cause) {
			fail(cause);
		}
	}

	function onChanges(event: Y.YArrayEvent<Uint8Array>, transaction: Y.Transaction): void {
		if (transaction.origin === outgoing || destroyed || error) return;
		try {
			checkIdentity();
			for (const delta of event.changes.delta) {
				if (delta.delete) throw new Error('Overlay history must be append-only.');
				if (delta.insert) {
					if (!Array.isArray(delta.insert)) throw new Error('Invalid overlay entries.');
					for (const update of delta.insert) receive(update);
				}
			}
			requireCompleteHistory();
		} catch (cause) {
			fail(cause);
		}
	}

	function publish(update: Uint8Array, origin: unknown): void {
		if (origin === incoming || error || destroyed) return;
		try {
			checkIdentity();
			reserve(update);
			const result = validateUpdate(update);
			if (!result.ok) throw new Error(result.reason);
			room.transact(() => changes.push([update]), outgoing);
		} catch (cause) {
			fail(cause);
		}
	}

	try {
		const result = applyUpdateSafe(doc, base, incoming);
		if (!result.ok) throw new Error(result.reason);
		requireCompleteHistory();
		if (options.initialize) header.set('base', identity);
		checkIdentity();
		changes.forEach(receive);
		requireCompleteHistory();
	} catch (cause) {
		doc.destroy();
		throw cause;
	}
	header.observe(onHeader);
	changes.observe(onChanges);
	doc.on('update', publish);
	return {
		doc,
		get error() {
			return error;
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			if (!error) detach();
			doc.destroy();
		},
	};
}
