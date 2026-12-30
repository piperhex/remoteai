import { createProjectBrowserClient } from '../../../../../shared/project-browser/protocol';
import { ProjectBrowserButton } from '../../../../../shared/project-browser/views/ProjectBrowserButton';
import { guiApi } from '../../../../../shared/conversation/api';
import styles from '../../../../../shared/conversation/WorkspacePicker.module.less';
import { hasLocalBackend } from '../../../../../shared/platform/localBackend';
import { projectDownloads } from '../../../../../shared/project-browser/downloads';
import { localProjectBrowserHost } from './localProjectBrowserHost';
import { loadProjectExplorer } from './projectExplorerClient';
import { localGitClient } from './localGitClient';
import { watchLocalGuiTool } from '../../api/guiToolUpdates';

const previewMode = hasLocalBackend ? 'direct' : undefined;
const client = createProjectBrowserClient(request => guiApi.request(request),
  projectDownloads(request => guiApi.request(request), previewMode, watchLocalGuiTool), previewMode);
client.timeline = localGitClient.timeline;
client.directories = loadProjectExplorer;
const host = localProjectBrowserHost(client);

export function LocalProjectBrowser(props: { cwd: string; active: boolean; connected: boolean }) {
  return <ProjectBrowserButton {...props} client={client} host={host} className={styles.trigger} desktopStyle />;
}
