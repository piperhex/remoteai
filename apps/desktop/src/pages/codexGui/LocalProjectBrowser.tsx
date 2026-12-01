import { createProjectBrowserClient } from '../../../../../shared/project-browser/protocol';
import { ProjectBrowserButton } from '../../../../../shared/project-browser/views/ProjectBrowserButton';
import { guiApi } from '../../../../../shared/conversation/api';
import styles from '../../../../../shared/conversation/WorkspacePicker.module.less';
import { hasLocalBackend } from '../../api/backend';
import { fileApi } from '../../../../../shared/conversation/fileApi';
import { browserHost } from '../../../../../shared/project-browser/views/browserHost';
import { projectDownloads } from '../../../../../shared/project-browser/downloads';
import { FileDownloadCard } from '../../../../../shared/file-preview/workspace/downloadResource';

const previewMode = hasLocalBackend ? 'direct' : undefined;
const client = createProjectBrowserClient(request => guiApi.request(request),
  projectDownloads(request => guiApi.request(request), previewMode), previewMode);
const host = browserHost(client);
if (hasLocalBackend) {
  host.open = async entry => {
    await fileApi.perform({ path: entry.path, threadId: null },
      { type: 'open', application: entry.directory ? 'default' : 'explorer' });
  };
  host.renderUnsupportedFile = path => <FileDownloadCard target={{ path, threadId: null }} />;
}

export function LocalProjectBrowser(props: { cwd: string; active: boolean; connected: boolean }) {
  return <ProjectBrowserButton {...props} client={client} host={host} className={styles.trigger} desktopStyle />;
}
