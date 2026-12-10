import { fileApi } from '../../../../../shared/conversation/fileApi';
import { FileDownloadCard } from '../../../../../shared/file-preview/workspace/downloadResource';
import { hasLocalBackend } from '../../../../../shared/platform/localBackend';
import type { ProjectBrowserClient } from '../../../../../shared/project-browser/protocol';
import { browserHost } from '../../../../../shared/project-browser/views/browserHost';

export function localProjectBrowserHost(client: ProjectBrowserClient) {
  const host = browserHost(client);
  if (hasLocalBackend) {
    host.open = async entry => {
      await fileApi.perform({ path: entry.path, threadId: null },
        { type: 'open', application: entry.directory ? 'default' : 'explorer' });
    };
    host.renderUnsupportedFile = path => <FileDownloadCard target={{ path, threadId: null }} />;
  }
  return host;
}
