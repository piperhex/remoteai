// The parts of the embedding contract (`embedding.ts`) an editor needs before anything is shared:
// the off state, the change event, the room-name messages and the state of a joined session. They
// read a session without creating one, so they load without Yjs (`ooxml-core/collab/light`).
import type { CollaborationState } from './embedding';
import type { CollabSession } from './session';

/** The event every editor element dispatches, with a {@link CollaborationState} detail. */
export const COLLABORATION_CHANGE_EVENT = 'collaboration-change';

export const COLLABORATION_OFF_STATE: CollaborationState = Object.freeze({
	active: false,
	roomId: undefined,
	status: 'off',
	synced: false,
	people: [],
});

export const INVALID_ROOM_MESSAGE =
	'Use 1 to 128 letters, digits, hyphens or underscores for the room name.';
export const NO_BROADCAST_MESSAGE = 'This browser cannot share between windows; pass a server URL.';

/** The {@link CollaborationState} of a joined session, this window first. */
export function collaborationStateOf(session: CollabSession<object>): CollaborationState {
	return {
		active: true,
		roomId: session.roomId,
		status: session.status,
		synced: session.synced,
		...(session.refusal && { refusal: session.refusal }),
		people: [
			{
				clientId: session.clientId,
				name: session.identity.userName,
				color: session.identity.userColor,
				self: true,
			},
			...session.peers().map((peer) => ({
				clientId: peer.clientId,
				name: peer.userName,
				color: peer.userColor,
				self: false,
			})),
		],
	};
}

/** Calls `listener` whenever the session's {@link CollaborationState} may have changed. */
export function onCollaborationStateChange(
	session: CollabSession<object>,
	listener: () => void,
): () => void {
	const stops = [
		session.on('status', listener),
		session.on('synced', listener),
		session.on('peers', listener),
	];
	return () => {
		for (const stop of stops) stop();
	};
}
