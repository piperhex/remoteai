import { guiApi } from '../../../../../../shared/conversation/api';
import { fileApi } from '../../../../../../shared/conversation/fileApi';
import { createProjectBrowserClient } from '../../../../../../shared/project-browser/protocol';
import { projectDownloads } from '../../../../../../shared/project-browser/downloads';
import type { TerminalFiles } from '../../../../../../shared/terminal/pathFiles';
import { localProjectBrowserHost } from '../localProjectBrowserHost';
import { watchLocalGuiTool } from '../../../api/guiToolUpdates';

const browser = createProjectBrowserClient(request => guiApi.request(request),
  projectDownloads(request => guiApi.request(request), undefined, watchLocalGuiTool));

export const localTerminalFiles: TerminalFiles = {
  browser,
  host: localProjectBrowserHost(browser),
  metadata: async path => {
    const result = await fileApi.perform({ path, threadId: null }, { type: 'metadata' });
    if (!result.metadata) throw new Error('client.projectExplorer.loadError');
    return result.metadata;
  },
};
