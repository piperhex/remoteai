// Edit Links and Queries & Connections edits as functions of a session, so the main entry does not
// carry them: `ooxml-core/xlsx/links` loads on demand and reaches the session's edit context
// through the registered symbol `createEditSession` stores it under.
import { EDIT_CONTEXT } from '../edit/context-key';
import type { EditContext } from '../edit/context';
import type { EditSession } from '../edit/types';
import type { ConnectionRefreshResult } from '../../embedding/data-sources';
import type { ExternalLink, UpdateLinksPrompt } from '../model';
import * as links from '../edit/external-links';
import * as connections from '../edit/connections';
import * as refresh from '../edit/connection-refresh';

function contextOf(session: EditSession): EditContext {
	const ctx = (session as unknown as Record<symbol, EditContext | undefined>)[EDIT_CONTEXT];
	if (!ctx) throw new TypeError('This is not an edit session of ooxml-core');
	return ctx;
}

/** Change Source: points link `index` (zero based) at another file. Throws a `LinkError`. */
export const changeLinkSource = (session: EditSession, index: number, target: string): void =>
	links.changeLinkSource(contextOf(session), index, target);

/** Break Link: formulas and names that read the link become values and the link is removed. */
export const breakLink = (session: EditSession, index: number): links.BreakLinkResult =>
	links.breakLink(contextOf(session), index);

/** Update Values: installs values read from the linked workbook; recalculates. */
export const setLinkValues = (
	session: EditSession,
	index: number,
	cache: Pick<ExternalLink, 'sheetNames' | 'sheets' | 'definedNames'>,
): void => links.setLinkValues(contextOf(session), index, cache);

/** Startup Prompt (`workbookPr updateLinks`). */
export const setStartupPrompt = (session: EditSession, prompt: UpdateLinksPrompt): void =>
	links.setStartupPrompt(contextOf(session), prompt);

/** Connection Properties: name, description, refresh on open, every N minutes, background. */
export const setConnectionProperties = (
	session: EditSession,
	id: number,
	patch: connections.ConnectionPatch,
): boolean => connections.setConnectionProperties(contextOf(session), id, patch);

/** Deletes a connection as Excel does; returns whether it was removed or marked deleted. */
export const deleteConnection = (session: EditSession, id: number): 'removed' | 'marked' =>
	connections.deleteConnection(contextOf(session), id);

/** Refresh: writes host data into every query table that uses connection `id`. */
export const applyConnectionData = (
	session: EditSession,
	id: number,
	result: ConnectionRefreshResult,
): refresh.RefreshOutcome[] => refresh.applyConnectionData(contextOf(session), id, result);
