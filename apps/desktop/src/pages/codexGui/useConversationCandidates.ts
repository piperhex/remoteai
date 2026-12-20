import { useCallback } from 'react';
import { useConversationCandidates as useCandidates,
  type ConversationSearch } from "../../../../../shared/chat/useConversationCandidates";
import { guiApi } from "../../../../../shared/conversation/api";
import { phoneThreads } from '../../../../../shared/conversation/phoneThreads';
import { ThreadListCache } from '../../../../../shared/remote-chat/client/threadListCache';
import { readThreadListPage } from '../../../../../shared/remote-chat/client/threadListPages';

export function useConversationCandidates(options: {
  active: boolean; connected: boolean; query: string; phoneId?: string }) {
  const { phoneId } = options;
  const load = useCallback<ConversationSearch>(({ search, archived, limit }) => {
    if (phoneId && !phoneThreads.hasPhone(phoneId)) return Promise.resolve({ data: [], nextCursor: null });
    const cache = new ThreadListCache(query => guiApi.request({ operation: 'list', ...query }));
    return readThreadListPage(cache, { search: search || undefined, archived },
      { pageSize: limit, phoneId, include: id => phoneThreads.matches(id, phoneId) });
  }, [phoneId]);
  return useCandidates({ ...options, load });
}
