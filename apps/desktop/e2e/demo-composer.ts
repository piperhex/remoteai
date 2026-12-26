import { composerPatch, composerThreadId, COMPOSER_EVENT, DEFAULT_COMPOSER,
  type ComposerSnapshot } from '../../../shared/remote-chat/composer';
import type { ChatLink } from '../../../shared/remote-chat/link';
import { resolveModelSelection } from '../../../shared/conversation/modelSelection';
import { object } from '../../../shared/remote-chat/protocol';

let snapshot: ComposerSnapshot = { revision: 1,
  settings: { ...DEFAULT_COMPOSER, model: 'test-model', effort: 'medium', speed: 'normal' },
  models: ['test-model', 'second-model'].map((model, index) => ({
    id: model, model, displayName: index === 0 ? '测试模型' : '第二模型', isDefault: index === 0,
    defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['medium', 'high', 'xhigh']
      .map((reasoningEffort) => ({ reasoningEffort, description: '' })),
  })) };
export const composerErrors: string[] = [];
const scoped = new Map<string | null, ComposerSnapshot>();
const initial = snapshot;
export function demoComposer(threadId?: unknown) {
  if (threadId === undefined || !scoped.size) return snapshot;
  const id = composerThreadId(threadId)!;
  snapshot = scoped.get(id) ?? { ...initial, threadId: id, speedByThread: true };
  scoped.set(id, snapshot);
  return snapshot;
}

export function startDemoComposer(threadId: string) {
  if (!scoped.size) return;
  scoped.set(threadId, { ...demoComposer(null), threadId });
}
const discoveredModels = snapshot.models;

export function refreshDemoModels(link: Pick<ChatLink, 'send'>, threadId?: unknown) {
  return changeDemoComposer({ models: discoveredModels, syncing: false, catalogTimedOut: false }, link, threadId);
}

export function changeDemoComposer(input: unknown, link: Pick<ChatLink, 'send'>, threadId?: unknown) {
  const { syncing, models, catalogTimedOut, scopedSpeed, ...settings } = object(input);
  if (scopedSpeed && !scoped.size) {
    snapshot = { ...snapshot, threadId: null, speedByThread: true };
    scoped.set(null, snapshot);
  }
  demoComposer(threadId);
  const patch = composerPatch(settings);
  const selection = { ...snapshot.settings, ...patch };
  if (Array.isArray(models)) snapshot = { ...snapshot, models: models as ComposerSnapshot['models'] };
  if (typeof syncing === 'boolean') snapshot = { ...snapshot, syncing };
  if (typeof catalogTimedOut === 'boolean') snapshot = { ...snapshot, catalogTimedOut };
  snapshot = { ...snapshot, revision: snapshot.revision + 1,
    settings: { ...resolveModelSelection(snapshot.models, selection),
      access: selection.access, speed: selection.speed } };
  if (snapshot.threadId !== undefined) scoped.set(snapshot.threadId, snapshot);
  void link.send({ kind: 'event', event: { method: COMPOSER_EVENT, params: snapshot } })
    .catch((error: unknown) => composerErrors.push(String(error)));
  return snapshot;
}
