import { Button } from 'antd';
import { Trash2 } from 'lucide-react';
import { uiText } from '../../../../../shared/localization/uiText';

export function CleanupSettingsCard({ onOpen }: { onOpen: () => void }) {
  return <section className="settings-card">
    <div className="settings-icon"><Trash2 size={23} /></div>
    <div className="settings-card-content"><div className="settings-card-copy">
      <h3>{uiText('client.cleanup.title')}</h3><p>{uiText('client.cleanup.description')}</p>
    </div><Button size="small" onClick={onOpen}>{uiText('client.cleanup.open')}</Button></div>
  </section>;
}
