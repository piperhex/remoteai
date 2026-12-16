// `ooxml-core/collab/light`: the part of `ooxml-core/collab` that does not load Yjs. An editor
// needs it before anything is shared (the Share dialog's form helpers, name and colour checks,
// refusal errors, the off state, version ordering, teardown and write-back scheduling), so a
// document nobody shares never downloads the collaboration runtime. Everything here is also
// exported by `ooxml-core/collab`; the two entries share one copy of each module. See
// docs/shared/collab.md.
export * from '../embedding-state';
export * from '../emitter';
export * from '../identity';
export * from '../lifecycle';
export * from '../ordering';
export * from '../policy';
export * from '../presence';
export * from '../refusal';
export * from '../share';
export * from '../validation';
export * from '../write-back';
export * from '../write-back-lifecycle';
export type {
	CollaborationOptions,
	CollaborationState,
	CollaborationUser,
	CollaborativeEditor,
	Collaborator,
	RoomSessionDefaults,
} from '../embedding';
export type { CollabSession } from '../session';
export type { ConnectionStatus } from '../provider';
