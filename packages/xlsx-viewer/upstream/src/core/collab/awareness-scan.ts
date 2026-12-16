// A bounded scan of an inbound awareness update, run before y-protocols applies it. Awareness is
// ephemeral presence, so a refused update is dropped and reported rather than ending the session
// (unlike a document update, whose loss would leave this copy diverged). New code.
import * as decoding from 'lib0/decoding';

export interface AwarenessLimits {
	/** Most client states one update may carry. Default 1024. */
	maxAwarenessEntries?: number;
	/** Longest state, in characters of its JSON text. Default 65536 (the reference server's limit). */
	maxAwarenessStateChars?: number;
	/** Most remote clients this copy tracks at once; an update that would exceed it is dropped. Default 4096. */
	maxAwarenessPeers?: number;
}

export const DEFAULT_AWARENESS_ENTRIES = 1024;
export const DEFAULT_AWARENESS_STATE_CHARS = 65_536;
export const DEFAULT_AWARENESS_PEERS = 4096;

export type AwarenessScan = { ok: true } | { ok: false; reason: string };

/**
 * Check an awareness update (`count`, then `clientId, clock, json` per client) against `limits`
 * without parsing any state. `known` holds the client ids already tracked, so ids that only update
 * an existing state do not count toward the peer budget.
 */
export function scanAwarenessUpdate(
	update: Uint8Array,
	known: { has(clientId: number): boolean; readonly size: number },
	limits: AwarenessLimits = {},
): AwarenessScan {
	const maxEntries = limits.maxAwarenessEntries ?? DEFAULT_AWARENESS_ENTRIES;
	const maxChars = limits.maxAwarenessStateChars ?? DEFAULT_AWARENESS_STATE_CHARS;
	const maxPeers = limits.maxAwarenessPeers ?? DEFAULT_AWARENESS_PEERS;
	try {
		const decoder = decoding.createDecoder(update);
		const count = decoding.readVarUint(decoder);
		if (count > maxEntries)
			return { ok: false, reason: `awareness update lists ${count} clients (limit ${maxEntries})` };
		let added = 0;
		for (let i = 0; i < count; i++) {
			const clientId = decoding.readVarUint(decoder);
			decoding.readVarUint(decoder);
			const state = decoding.readVarString(decoder);
			if (state.length > maxChars)
				return { ok: false, reason: `awareness state exceeds ${maxChars} characters` };
			if (!known.has(clientId)) added++;
		}
		if (known.size + added > maxPeers)
			return { ok: false, reason: `awareness would track more than ${maxPeers} clients` };
		return { ok: true };
	} catch {
		return { ok: false, reason: 'malformed awareness update' };
	}
}

/** The slice of a y-protocols `Awareness` the budget reads: its clock table and live states. */
export interface AwarenessClockLike {
	clientID: number;
	meta: Map<number, { clock: number; lastUpdated: number }>;
	getStates(): Map<number, unknown>;
}

/**
 * Scan against the awareness clock table (`meta`), not the live states: y-protocols records a
 * clock for every id it sees, including ids whose state is null, and never deletes the entry. Dead
 * entries (remote, no state, untouched for `maxAgeMs`) are dropped first when the table is near
 * the budget, so honest churn does not exhaust it for the life of a session.
 */
export function scanAwarenessFor(
	awareness: AwarenessClockLike,
	update: Uint8Array,
	limits: AwarenessLimits = {},
	now: number = Date.now(),
	maxAgeMs = 30_000,
): AwarenessScan {
	const maxPeers = limits.maxAwarenessPeers ?? DEFAULT_AWARENESS_PEERS;
	if (awareness.meta.size > maxPeers / 2) {
		const states = awareness.getStates();
		for (const [id, m] of awareness.meta)
			if (id !== awareness.clientID && !states.has(id) && now - m.lastUpdated > maxAgeMs)
				awareness.meta.delete(id);
	}
	return scanAwarenessUpdate(update, awareness.meta, limits);
}
