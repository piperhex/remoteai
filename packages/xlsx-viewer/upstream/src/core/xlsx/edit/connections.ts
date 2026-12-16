// Queries & Connections: edits a connection's properties (Connection Properties dialog) and
// deletes it as Excel does: a connection nothing uses is removed, one a query table still uses is
// marked deleted. One undo step each.
import type { DataConnection, DataConnections, Workbook } from '../model';
import { readConnections } from '../links/connections-read';
import { usesCubeConnection } from '../links/cube-connections';
import type { EditContext } from './context';

export type ConnectionProblem =
	| 'missing'
	| 'name-empty'
	| 'name-too-long'
	| 'name-taken'
	| 'interval'
	| 'in-use';

const MESSAGES: Record<ConnectionProblem, string> = {
	missing: 'The connection does not exist.',
	'name-empty': 'Enter a name for the connection.',
	'name-too-long': 'A connection name can have at most 255 characters.',
	'name-taken': 'A connection with that name already exists.',
	interval: 'Enter a whole number of minutes from 1 to 32767.',
	'in-use':
		'Another part of this workbook depends on this connection. Keep its name and connection settings.',
};

export const connectionMessage = (problem: ConnectionProblem): string => MESSAGES[problem];

export class ConnectionError extends Error {
	constructor(readonly problem: ConnectionProblem) {
		super(MESSAGES[problem]);
	}
}

export interface ConnectionPatch {
	name?: string;
	description?: string;
	refreshOnLoad?: boolean;
	/** Minutes between refreshes; `null` turns it off. */
	interval?: number | null;
	background?: boolean;
}

const MAX_DESCRIPTION = 4096;

/** Compare against the loaded connection, so reverting a change restores the
 * original spelling, defaults and each query's own refresh policy. */
function edited(workbook: Workbook, connection: DataConnection): DataConnection {
	const original = readConnections(workbook).find((item) => item.id === connection.id);
	if (!original) throw new ConnectionError('missing');
	const fields = [
		'name',
		'description',
		'interval',
		'refreshOnLoad',
		'background',
		'deleted',
	] as const;
	const editedFields = fields.filter((key) => original[key] !== connection[key]);
	return editedFields.length ? { ...connection, changed: true, editedFields } : original;
}

const stateOf = (workbook: Workbook): DataConnections =>
	workbook.dataConnections ?? { connections: readConnections(workbook), removedIds: [] };

function find(workbook: Workbook, id: number): DataConnection {
	const matches = stateOf(workbook).connections.filter((c) => c.id === id);
	const found = matches[0];
	if (!found || matches.length !== 1 || found.deleted) throw new ConnectionError('missing');
	return found;
}

/** Edits the properties of a connection. Returns whether anything changed. */
export function setConnectionProperties(
	ctx: EditContext,
	id: number,
	patch: ConnectionPatch,
): boolean {
	const { workbook } = ctx;
	const current = find(workbook, id);
	const next: DataConnection = { ...current };
	if (patch.name !== undefined) {
		const name = patch.name.trim();
		if (!name) throw new ConnectionError('name-empty');
		if (name.length > 255) throw new ConnectionError('name-too-long');
		const taken = stateOf(workbook).connections.some(
			(c) => c.id !== id && !c.deleted && c.name.toLowerCase() === name.toLowerCase(),
		);
		if (taken) throw new ConnectionError('name-taken');
		if (
			name !== current.name &&
			(current.usedElsewhere || usesCubeConnection(workbook, current.name))
		)
			throw new ConnectionError('in-use');
		next.name = name;
	}
	if (patch.description !== undefined) {
		const text = patch.description.slice(0, MAX_DESCRIPTION);
		if (text) next.description = text;
		else delete next.description;
	}
	if (patch.refreshOnLoad !== undefined) next.refreshOnLoad = patch.refreshOnLoad;
	if (patch.background !== undefined) next.background = patch.background;
	if (patch.interval !== undefined) {
		if (patch.interval === null || patch.interval === 0) delete next.interval;
		else if (!Number.isInteger(patch.interval) || patch.interval < 1 || patch.interval > 32767)
			throw new ConnectionError('interval');
		else next.interval = patch.interval;
	}
	if (JSON.stringify(next) === JSON.stringify(current)) return false;
	const updated = edited(workbook, next);
	ctx.run('Connection properties', 'view', [{ kind: 'meta' }], () => {
		const state = stateOf(workbook);
		workbook.dataConnections = {
			...state,
			connections: state.connections.map((c) => (c.id === id ? updated : c)),
		};
	});
	return true;
}

/**
 * Deletes a connection. Excel removes one nothing uses and marks one a query table still uses
 * as deleted (it then no longer lists it). Returns which happened.
 */
export function deleteConnection(ctx: EditContext, id: number): 'removed' | 'marked' {
	const { workbook } = ctx;
	const current = find(workbook, id);
	if (current.usedElsewhere || usesCubeConnection(workbook, current.name))
		throw new ConnectionError('in-use');
	const inUse = current.queryTables.length > 0;
	ctx.run('Delete connection', 'view', [{ kind: 'meta' }], () => {
		const state = stateOf(workbook);
		workbook.dataConnections = inUse
			? {
					...state,
					connections: state.connections.map((c) =>
						c.id === id ? edited(workbook, { ...c, deleted: true, refreshOnLoad: false }) : c,
					),
				}
			: {
					connections: state.connections.filter((c) => c.id !== id),
					removedIds: [...state.removedIds, id],
				};
	});
	return inUse ? 'marked' : 'removed';
}
