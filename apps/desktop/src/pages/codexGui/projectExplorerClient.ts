import { createProjectDirectoryLoader } from '../../../../../shared/remote-chat/projectDirectories';
import type { EntryChange, EntryRequest } from '../../../../../shared/project-browser/entryActions';
import { guiApi } from '../../../../../shared/conversation/api';

export const loadProjectExplorer = createProjectDirectoryLoader(body => guiApi.request(body));
export const mutateProjectExplorer = (request: EntryRequest) =>
  guiApi.request<EntryChange>({ operation: 'projectEntryAction', ...request });
