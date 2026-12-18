import { useEffect, useState } from 'react';
import { theme } from 'antd';
import { Check, Globe } from 'lucide-react';
import { BrowserSettingsAction } from '../../../../shared/browser/BrowserSettings';
import type { Translate } from '../i18n';
import type { DesktopOpenHost } from './transport';

interface Props {
  host: DesktopOpenHost;
  t: Translate;
  dismiss(): void;
}

export function DefaultBrowserAction({ host, t, dismiss }: Props) {
  const [current, setCurrent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { token } = theme.useToken();
  useEffect(() => {
    let active = true;
    void host.isDefault().then(value => { if (active) setCurrent(value); }).catch(() => {
      // An unavailable status check should not prevent opening system preferences.
    });
    return () => { active = false; };
  }, [host]);
  const request = async () => {
    if (busy || current) return;
    setBusy(true);
    setFailed(false);
    try {
      await host.requestDefault();
      // Windows opens Settings. Re-check the effective association on the next menu open.
      dismiss();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className="browser-system-settings" data-default={current}>
    <BrowserSettingsAction icon={Globe} disabled={current || busy} onClick={() => void request()}
      trailing={current && <Check size="1.2em" aria-hidden />}>
      {t(current ? 'browser.isDefault' : 'browser.setDefault')}
    </BrowserSettingsAction>
    {failed && <div role="alert" className="browser-agent-status" style={{ color: token.colorError }}>
      {t('browser.defaultFailed')}
    </div>}
  </div>;
}
