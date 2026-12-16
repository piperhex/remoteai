// `ooxml-core/xlsx/links`: Data > Edit Links and Queries & Connections. Loaded on demand, apart
// from the main entry (which only answers `[n]Sheet!A1` from the cached values of a link).
export { externalLinksOf } from './external-eval';
export { readExternalLinks, startupPromptOf } from './external-read';
export { connectionsOf, readConnections } from './connections-read';
export { linksReadBy, renumberLinks } from './external-refs';
export {
	LinkError,
	linkMessage,
	linkTargetProblem,
	type BreakLinkResult,
	type LinkProblem,
} from '../edit/external-links';
export { queryTargets, type QueryTarget } from './query-targets';
export {
	RefreshError,
	REFRESH_MAX_CELLS,
	REFRESH_MAX_COLUMNS,
	REFRESH_MAX_ROWS,
	type RefreshOutcome,
} from '../edit/connection-refresh';
export {
	ConnectionError,
	connectionMessage,
	type ConnectionPatch,
	type ConnectionProblem,
} from '../edit/connections';
export {
	applyConnectionData,
	breakLink,
	changeLinkSource,
	deleteConnection,
	setConnectionProperties,
	setLinkValues,
	setStartupPrompt,
} from './session-api';
