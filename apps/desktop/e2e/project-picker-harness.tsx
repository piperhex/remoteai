import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, Input, theme } from 'antd';
import { ProjectPicker } from '../src/pages/codexGui/ProjectPicker';
import { localGitClient } from '../src/pages/codexGui/localGitClient';
import { gitProjectFixture } from '../../../shared/testing/gitProjectFixture';
import { useGitPageVisibility } from '../../../shared/git/useGitPageVisibility';
import { getGuiToolWatch, withGuiToolWatch } from '../../../shared/remote-chat/toolUpdates';
import { GIT_WORKFLOW } from '../../../shared/remote-chat/gitExtras/protocol';
import type { SyncClient, SyncRequest } from '../../../shared/remote-chat/gitExtras/sync';
import { RemoteProjectPicker } from '../../../shared/conversation/remote/RemoteProjectPicker';
import { ChatController } from '../../../shared/remote-chat/client/controller';
import { guiApi } from '../../../shared/conversation/api';
import { saveProject } from '../../../shared/conversation/projectCatalog';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { ProjectBar } from '../../../shared/conversation/ProjectBar';
import styles from '../../../shared/conversation/styles.module.less';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { useGuiLanguage } from '../../../shared/localization/useGuiLanguage';
import { setLanguage } from '../../../shared/localization/browserClient';
import { applyThemeMode } from '../src/utils/themeMode';
import { setThemeMode } from '../../web/src/theme/preference';
import { explorerRoot, explorerCalls, explorerRequest, explorerShortcuts } from './project-explorer-fixture';
import 'antd/dist/reset.css';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const dark = params.has('dark');
const disabled = params.has('disabled');
const projects = [{ cwd: explorerRoot, label: 'codex-switch' },
  { cwd: `${explorerRoot}/docs`, label: 'mailBot' }, { cwd: `${explorerRoot}/scripts`, label: '新版视频' }];
if (mode === 'web') {
  await import('../../web/src/styles.css');
  setThemeMode(dark ? 'dark' : 'light');
} else {
  await import('../src/styles.css');
  applyThemeMode(dark ? 'dark' : 'light');
}
setLanguage('zh');
saveGlobalFontSize(Number(params.get('font') ?? 14));
if (params.has('many')) {
  for (let index = 1; index <= 22; index++) projects.push({ cwd: `${explorerRoot}/studio-${index}`, label: `studio-${index}` });
}
for (const project of projects) saveProject({ path: project.cwd, name: project.label });
async function loadFixture<T>(request: object): Promise<T> {
  if (params.has('keys') && 'directory' in request && request.directory === explorerShortcuts.home) {
    const directory = request.directory;
    const entries = ['id_ed25519', 'id_ed25519.pub'].map(name => ({
      name, path: directory + '/' + name, directory: false,
    }));
    return { directory, parent: 'C:/Users', entries, truncated: false } as T;
  }
  return explorerRequest<T>(request);
}
guiApi.request = loadFixture;
const projectActions: { action: string; job?: string }[] = [];
const fixture = gitProjectFixture();
const sync = withGuiToolWatch<SyncClient>((cwd, request) => {
  projectActions.push({ action: request.action, ...('job' in request && { job: request.job }) });
  return fixture(cwd, request);
}, getGuiToolWatch(fixture));
localGitClient.sync = sync;
const controller = new ChatController(() => ({ start() {}, stop() {},
  request: async <T,>(_method: string, body: object) => {
    if ('operation' in body && body.operation === GIT_WORKFLOW) {
      const { cwd, request } = body as { cwd: string; request: SyncRequest };
      return await sync(cwd, request) as T;
    }
    if ('operation' in body && body.operation === 'guiProjects') return projects as T;
    return loadFixture<T>(body);
  },
}));
if (controller.guiTools.git.sync) withGuiToolWatch(controller.guiTools.git.sync, getGuiToolWatch(sync));
Object.assign(controller.snapshot(), { ready: !disabled, draftProject: projects[0] });
Object.assign(window, { explorerCalls, setExplorerLanguage: setLanguage, projectActions,
  setProjectConnected: (ready: boolean) => {
    Object.assign(controller.snapshot(), { ready });
    controller.setWorkspaceBusy(false);
  } });

function Harness() {
  useGuiLanguage();
  const active = useGitPageVisibility() || mode !== 'web';
  const [path, setPath] = useState(explorerRoot);
  useEffect(() => {
    const change = () => {
      if (mode === 'local') setPath(projects[1].cwd);
      else {
        Object.assign(controller.snapshot(), { draftProject: projects[1] });
        controller.setWorkspaceBusy(false);
      }
    };
    window.addEventListener('fixture-switch-project', change);
    return () => window.removeEventListener('fixture-switch-project', change);
  }, []);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm;
  return <ApplicationTypography><ConfigProvider theme={{
    algorithm: mode === 'web' ? algorithm : [algorithm, theme.compactAlgorithm], token: { motion: false },
  }}><main className={styles.page} style={{ padding: 40, height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'end',
    gap: 12, background: 'var(--bg)', color: 'var(--ink)' }}>
    {mode === 'local' ? <ProjectPicker value={path} projects={projects.map(project => project.cwd)} disabled={disabled}
      onChange={setPath} onError={error => { throw error; }} />
      : <ProjectBar active={active} scope={state.draftProject?.cwd ?? ''}>
        <RemoteProjectPicker state={state} controller={controller} active={active} pickerActive /></ProjectBar>}
    <Input.TextArea aria-label="消息草稿" rows={3} />
    <output data-testid="selected-project" hidden>{mode === 'local' ? path : state.draftProject?.cwd}</output>
  </main></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
