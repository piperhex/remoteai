import { useState } from 'react';
import { Alert, Button, Card, List, Modal, Typography } from 'antd';
import { Trash2 } from 'lucide-react';
import { invoke } from '../../../../../shared/platform/localBackend';
import type { Translate } from '../../i18n';
import { homeError, type PreviousHome, useRemoteAiHome } from './useRemoteAiHome';

export function PreviousHomesCleanup({ t }: { t: Translate }) {
  const { location, setLocation, error, setError } = useRemoteAiHome();
  const [selected, setSelected] = useState<PreviousHome>();
  const [busy, setBusy] = useState(false);
  const [cleaned, setCleaned] = useState(false);
  async function clean() {
    if (!selected || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await invoke('clean_previous_remoteai_home', { id: selected.id });
      setLocation(value => value && ({ ...value, history: value.history.filter(item => item.id !== selected.id) }));
      setCleaned(true);
    } catch (reason) { setError(homeError(reason)); }
    finally { setBusy(false); setSelected(undefined); }
  }

  if (!location?.history.length && !error && !cleaned) return null;
  return <div className="storage-cleanup" style={{ paddingTop: 0 }}>
    <Card size="small" title={t('settings.remoteaiHome.history')}>
      {error && <Alert type="error" showIcon message={t(error)} />}
      {cleaned && <Alert type="success" showIcon message={t('settings.remoteaiHome.cleaned')} />}
      {!!location?.history.length && <>
        <Typography.Text type="secondary">{t('settings.remoteaiHome.historyHint')}</Typography.Text>
        <List dataSource={location.history} renderItem={item => <List.Item key={item.id}
          actions={[<Button key="clean" size="small" danger icon={<Trash2 size={14} />}
            onClick={() => { setCleaned(false); setSelected(item); }}>{t('settings.remoteaiHome.clean')}</Button>]}>
          <Typography.Text code style={{ overflowWrap: 'anywhere' }}>{item.path}</Typography.Text>
        </List.Item>} />
      </>}
    </Card>
    <Modal open={!!selected} width={400} title={t('settings.remoteaiHome.cleanTitle')}
      okText={t('settings.remoteaiHome.clean')} okButtonProps={{ danger: true }}
      cancelText={t('settings.remoteaiHome.cancel')} confirmLoading={busy}
      cancelButtonProps={{ disabled: busy }} closable={!busy}
      onCancel={() => { if (!busy) setSelected(undefined); }} onOk={() => void clean()}>
      <Typography.Text code style={{ overflowWrap: 'anywhere' }}>{selected?.path}</Typography.Text>
      <p>{t('settings.remoteaiHome.cleanPrompt')}</p>
    </Modal>
  </div>;
}
