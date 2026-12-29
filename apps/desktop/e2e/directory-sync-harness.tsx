import { useEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { ChatController } from '../../../shared/remote-chat/client/controller';
import { ConnectedChat } from '../../../shared/remote-chat/views/ConnectedChat';
import { RemoteGuiSidebar } from '../src/pages/codexGui/remote/RemoteGuiSidebar';
import { CodexGuiPage } from '../src/pages/CodexGuiPage';
import { getGuiController } from '../src/pages/codexGui/session';
import { saveGrouping } from '../src/pages/codexGui/groupActions';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { setInterfaceLanguage } from '../../../shared/localization/interfaceLanguage';
import { createDirectoryFixture, directoryFixtureGrouping } from '../../../shared/testing/directoryFixture';
import { readGroupIcon } from '../../../shared/chat/groups/icon';
import { createProjectFixture } from '../../../shared/testing/projectFixture';
import { chatDirectory } from '../src/remoteChat/directory';
import { changeRemoteProject } from '../src/remoteChat/projectActions';
import { loadProjectExplorer } from '../src/pages/codexGui/projectExplorerClient';
import { readRemoteProjects } from '../src/remoteChat/projects';
import { guiSidebar } from '../src/pages/codexGui/sidebarBridge';
import { DESKTOP_QUERY } from '../../../shared/layout/useDesktopLayout';
import { uiText } from '../../../shared/localization/uiText';
import { applyThemeMode } from '../src/utils/themeMode';
import { setThemeMode } from '../../web/src/theme/preference';
import styles from '../../../shared/conversation/styles.module.less';
import 'antd/dist/reset.css';
import '../src/pages/codexGui/remote/remoteGui.less';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'remote';
const dark = params.has('dark');
await (mode === 'web' ? import('../../web/src/styles.css') : import('../src/styles.css'));
setInterfaceLanguage('zh'); saveGlobalFontSize(params.has('large') ? 20 : 14);
(mode === 'web' ? setThemeMode : applyThemeMode)(dark ? 'dark' : 'light');
const projects = params.has('projects');
if (!projects && mode === 'local') {
  // The compact wire fixture has a one-pixel icon. Local preferences require normalized group icons.
  const groups = await Promise.all(directoryFixtureGrouping.groups.map(async group => {
    const image = await (await fetch(group.icon)).blob();
    const icon = await readGroupIcon(new File([image], 'group.png', { type: image.type }));
    return { ...group, icon };
  }));
  saveGrouping({ ...directoryFixtureGrouping, groups });
}
const fixture = projects ? createProjectFixture(body => chatDirectory.request(body)) : createDirectoryFixture();
async function request<T>(method: string, value?: unknown): Promise<T> {
  const body = value as Record<string, unknown>;
  if (projects && method === 'request') {
    if (body.operation === 'guiProjects') return readRemoteProjects() as T;
    if (body.operation === 'projectDirectories') {
      return await loadProjectExplorer(String(body.directory), body.includeFiles === true) as T;
    }
    if (['guiProjectPin', 'guiProjectEdit', 'guiProjectRemove'].includes(String(body.operation))) {
      return await changeRemoteProject(body) as T;
    }
  }
  return fixture.request<T>(method, value);
}
const controller = new ChatController(events => ({ request,
  start: () => {
    fixture.listen(events.event);
    if (projects) chatDirectory.subscribe(event =>
      events.event(event as unknown as Parameters<typeof events.event>[0]));
    events.mode('direct'); events.ready();
  }, stop() {} }));
controller.compactDirectory = mode === 'web' && !window.matchMedia(DESKTOP_QUERY).matches;
const device = { deviceId: 'directory-fixture', name: '测试电脑', online: true, platform: 'windows' };
if (projects && mode !== 'local') guiSidebar.attach(getGuiController());
Object.assign(window, { directoryFixture: fixture, directoryController: controller,
  emitSidebarEvent: guiSidebar.receive.bind(guiSidebar) });

function Harness() {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useEffect(() => { if (mode !== 'local') controller.start(); return () => controller.stop(); }, []);
  const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm;
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: mode === 'web' ? algorithm
    : [algorithm, theme.compactAlgorithm], token: { colorPrimary: '#28837f' } }}><App>
    <main className={mode === 'remote' ? `${styles.page} chat-page gui-remote-workspace` : mode === 'web' ? 'chat-page' : ''}
      style={{ height: '100dvh' }}>
      {mode === 'local' ? <CodexGuiPage active accountPicker={null} providers={[]} aggregateApis={[]}
        plugins={{ authenticated: false, onLogin() {}, notify() {}, t: uiText }} />
        : <ConnectedChat chat={{ controller, state, foreground: true }} device={device} devices={[device]}
          active scope={`directory-${mode}`} email="fixture@example.test" chooseDevice={() => {}}
          renderSidebar={mode === 'remote' ? actions => <RemoteGuiSidebar state={state} controller={controller}
            actions={actions} accountPicker={null} focusMode={{ focused: false, onToggleFocus() {} }} /> : undefined} />}
    </main>
  </App></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
