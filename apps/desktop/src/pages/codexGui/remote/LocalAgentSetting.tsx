import { useId, useState } from 'react';
import { Switch } from 'antd';
import { uiText } from '../../../../../../shared/localization/uiText';
import styles from '../../../../../../shared/conversation/GuiMessageSettings.module.less';
import { saveLocalAgentSetting, useLocalAgentSetting } from './useLocalAgentSetting';

export function LocalAgentSetting() {
  const id = useId();
  const enabled = useLocalAgentSetting();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (value: boolean) => {
    setSaving(true);
    setFailed(false);
    try { await saveLocalAgentSetting(value); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  };
  return <section className={styles.panel} style={{ marginTop: 16 }}>
    <div className={styles.card}>
      <div className={styles.row}>
        <label htmlFor={id}>{uiText('client.localAgent.enabled')}</label>
        <Switch id={id} checked={enabled === true} loading={saving} disabled={enabled === undefined}
          aria-describedby={`${id}-description`} onChange={value => void save(value)} />
      </div>
      <p id={`${id}-description`}>{uiText('client.localAgent.description')}</p>
    </div>
    {failed && <p role="alert" className={styles.error}>{uiText('client.messageQueue.saveError')}</p>}
  </section>;
}
