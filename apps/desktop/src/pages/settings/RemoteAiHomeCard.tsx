import { useEffect, useState } from 'react';
import { Alert, Button, Modal, Radio, Space, Typography } from 'antd';
import { FolderOpen, HardDrive } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '../../../../../shared/platform/localBackend';
import type { Translate } from '../../i18n';
import { homeError, type HomeLocation, useRemoteAiHome } from './useRemoteAiHome';

export function RemoteAiHomeCard({ t }: { t: Translate }) {
  const { location, error, setError } = useRemoteAiHome();
  const [target, setTarget] = useState('');
  const [copy, setCopy] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (!exiting) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    // A refused shutdown leaves the old desktop open. Restore the dialog once the helper has released it.
    const check = async () => {
      const failed = await invoke<HomeLocation>('remoteai_home_location').then(value => value.failed, () => false);
      if (!active) return;
      if (failed) {
        setError('settings.remoteaiHome.failed'); setBusy(false); setExiting(false);
      } else { timer = setTimeout(check, 3000); }
    };
    timer = setTimeout(check, 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [exiting, setError]);

  async function choose() {
    setError(undefined);
    try {
      const path = await open({ directory: true, multiple: false, title: t('settings.remoteaiHome.change') });
      if (path) { setTarget(path); setCopy(true); }
    } catch (reason) { setError(homeError(reason)); }
  }

  async function change() {
    if (busy || !target) return;
    setBusy(true);
    setError(undefined);
    try {
      await invoke('migrate_remoteai_home', { target, copy });
      setExiting(true);
    } catch (reason) { setError(homeError(reason)); setBusy(false); }
  }

  return <section className="settings-card">
    <div className="settings-icon"><HardDrive size={23} /></div>
    <div className="settings-card-content">
      <div className="settings-card-copy">
        <h3>{t('settings.remoteaiHome.title')}</h3><p>{t('settings.remoteaiHome.description')}</p>
        {location && <code>{location.current}</code>}
        {location?.failed && <Alert type="warning" showIcon message={t('settings.remoteaiHome.failed')} />}
        {error && !target && <Alert type="error" showIcon message={t(error)} />}
      </div>
      <div className="settings-folder-actions">
        <Button size="small" icon={<FolderOpen size={14} />} disabled={!location}
          onClick={() => void invoke('open_managed_folder', { target: 'remoteAiHome' }).catch(e => setError(homeError(e)))}>
          {t('settings.openFolder')}
        </Button>
        <Button size="small" disabled={!location} onClick={() => void choose()}>{t('settings.codexHome.change')}</Button>
      </div>
    </div>
    <Modal open={Boolean(target)} width={400} title={t('settings.remoteaiHome.change')}
      okText={t('settings.remoteaiHome.confirm')} cancelText={t('settings.remoteaiHome.cancel')}
      confirmLoading={busy} cancelButtonProps={{ disabled: busy }} closable={!busy}
      onCancel={() => { if (!busy) { setTarget(''); setError(undefined); } }} onOk={() => void change()}>
      <Space direction="vertical">
        <Typography.Text code style={{ overflowWrap: 'anywhere' }}>{target}</Typography.Text>
        <span>{t('settings.remoteaiHome.prompt')}</span>
        <Radio.Group value={copy} disabled={busy} onChange={event => setCopy(event.target.value)}>
          <Space direction="vertical">
            <Radio value={true}>{t('settings.remoteaiHome.copy')}</Radio>
            <Radio value={false}>{t('settings.remoteaiHome.fresh')}</Radio>
          </Space>
        </Radio.Group>
        <Typography.Text type="secondary">{t('settings.remoteaiHome.restart')}</Typography.Text>
        {error && <Alert type="error" showIcon message={t(error)} />}
      </Space>
    </Modal>
  </section>;
}
