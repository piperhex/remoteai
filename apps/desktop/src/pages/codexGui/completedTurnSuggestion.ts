import { guiApi } from '../../../../../shared/conversation/api';
import { browserSuggestionStorage, sharedSuggestionCache } from '../../../../../shared/chat/promptSuggestionCache';
import type { PromptSuggestionTarget } from '../../../../../shared/chat/nextPromptSuggestion';

const cache = sharedSuggestionCache(browserSuggestionStorage, 'local');
const keyOf = (target: PromptSuggestionTarget) => JSON.stringify([target.threadId, target.sourceTurnId]);

export function savedTurnSuggestion(target: PromptSuggestionTarget) { return cache.get(keyOf(target)); }
export async function completedTurnSuggestion(target: PromptSuggestionTarget) {
  const key = keyOf(target);
  await cache.load();
  await cache.request(key, target, request => guiApi.request({ ...request, operation: 'suggestNextPrompt' }));
  return { suggestion: cache.get(key) || null };
}
