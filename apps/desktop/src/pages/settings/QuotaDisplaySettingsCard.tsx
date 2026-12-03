import { Switch, Tooltip } from 'antd';
import { Gauge } from 'lucide-react';
import { useQuotaDisplay } from '../../hooks/useQuotaDisplay';
import type { Translate } from '../../i18n';

export function QuotaDisplaySettingsCard({ t }: { t: Translate }) {
  const { status, saving, error, supported, update } = useQuotaDisplay();
  return <section className="settings-card">
    <div className="settings-icon"><Gauge size={23} /></div>
    <div className="settings-card-content">
      <div className="settings-card-copy"><h3><label htmlFor="quota-display-all-accounts">
        {t('settings.quotaDisplay.average')}
      </label></h3></div>
      <Tooltip title={t('settings.quotaDisplay.hint')} styles={{ root: { maxWidth: 400 } }}>
        <Switch id="quota-display-all-accounts" checked={status?.enabled ?? false} loading={supported && (!status || saving)}
          disabled={!supported || !status || saving} onChange={enabled => void update(enabled)} />
      </Tooltip>
    </div>
    {error && <p role="alert">{t('settings.petDock.saveError')}</p>}
  </section>;
}
