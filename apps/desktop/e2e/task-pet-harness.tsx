import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { CompanionPetSettingsCard } from '../src/pages/settings/CompanionPetSettingsCard';
import settingsStyles from '../src/pages/SettingsPage/index.module.less';
import { GuiWorkspace } from '../src/pages/codexGui/GuiWorkspace';
import { useGuiComputers } from '../src/pages/codexGui/remote/useGuiComputers';
import { getGuiController } from '../src/pages/codexGui/session';
import { PetGate } from '../src/taskPet/PetGate';
import type { ThreadNavigation } from '../src/pages/codexGui/useNotificationNavigation';
import { useNotificationNavigation } from '../src/pages/codexGui/useNotificationNavigation';
import { DEMO_ACCOUNTS } from '../src/demo';
import { translate, type Translate } from '../src/i18n';
import '../src/styles.css';
import 'antd/dist/reset.css';

const identity = { baseUrl: 'https://fixture.test', userId: 'owner' };
const t: Translate = (key, values) => translate('zh', key, values);
const plugins = { authenticated: true, baseUrl: identity.baseUrl, currentUserId: identity.userId,
  onLogin() {}, notify() {}, t };

function Harness() {
  const computers = useGuiComputers({ identity, active: true, login() {} });
  const [active, setActive] = useState(true);
  const [request, setRequest] = useState<ThreadNavigation>();
  const [initialRemote, setInitialRemote] = useState(location.search.includes('remote'));
  const target = useNotificationNavigation(() => setActive(true), request);
  useEffect(() => {
    if (!initialRemote || !computers.devices.length) return;
    setInitialRemote(false);
    computers.choose(computers.devices[0]);
  }, [computers, initialRemote]);
  useEffect(() => { void getGuiController().connect(); }, []);
  return <ConfigProvider theme={{ algorithm: theme.compactAlgorithm, token: { fontSize: 14 } }}><App>
    <main style={{ height: '100vh' }} hidden={!active}><GuiWorkspace active={active} accounts={DEMO_ACCOUNTS}
      providers={[]} privacyMode={false} loading={false} computers={computers} plugins={plugins}
      notificationTarget={target} /></main>
    <section hidden={active} className={settingsStyles.styleScope}><div className="settings-page">
      <CompanionPetSettingsCard t={t} /></div></section>
    <PetGate language="zh" onOpen={item => setRequest({ ...item, requestId: crypto.randomUUID() })}
      onError={() => { throw Error('Could not open the fixture pet'); }} />
    <button hidden id="fixture-settings" onClick={() => setActive(false)} />
  </App></ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
