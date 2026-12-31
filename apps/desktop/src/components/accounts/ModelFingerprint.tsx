import { useCallback, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { Fingerprint } from 'lucide-react';
import { FingerprintProvider } from '../../../../../shared/accounts/fingerprint';
import { FingerprintDialog } from '../../../../../shared/accounts/fingerprint/FingerprintDialog';
import type { FingerprintTransport } from '../../../../../shared/accounts/fingerprint/protocol';
import { maskAccountEmail } from '../../../../../shared/accounts/privacy';
import { useAccountConnection } from '../../../../../shared/accounts/useAccountConnection';
import type { GuiCloudIdentity, GuiComputer } from '../../../../../shared/conversation/remote/types';
import { uiText } from '../../../../../shared/localization/uiText';
import { hasLocalBackend, invoke } from '../../../../../shared/platform/localBackend';
import type { ConnectionEvents } from '../../../../../shared/remote-chat/client/connection';
import { desktopChatConnection } from '../../pages/codexGui/remote/desktopChatConnection';
import styles from './RemoteAntigravityAccounts.module.less';

const local: FingerprintTransport = {
  request: request => invoke('model_fingerprint_request', { request }),
};

export function LocalFingerprint({ privacyMode, children }: { privacyMode: boolean; children: ReactNode }) {
  return <FingerprintProvider host={hasLocalBackend ? {
    transport: local, ready: true, host: uiText('client.modelFingerprint.local'),
    mask: privacyMode ? maskAccountEmail : undefined,
  } : undefined}>{children}</FingerprintProvider>;
}

/** A remote check targets the selected computer's saved sources, never a local table row. */
export function RemoteFingerprint({ identity, device, privacyMode }: {
  identity: GuiCloudIdentity; device: GuiComputer; privacyMode: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { baseUrl, userId } = identity;
  const { deviceId, name, online } = device;
  const create = useCallback((events: ConnectionEvents) =>
    desktopChatConnection({ baseUrl, userId }, deviceId, events), [baseUrl, userId, deviceId]);
  const { controller, ready } = useAccountConnection(create, open && online);
  const computer = name || deviceId;
  return <>
    <Button icon={<Fingerprint size={15} />} aria-haspopup="dialog" onClick={() => setOpen(true)} disabled={!online}>
      {uiText('client.modelFingerprint.action')} · <span className={styles.computer} title={computer}>{computer}</span>
    </Button>
    {open && <FingerprintDialog transport={controller.modelFingerprint} ready={ready} host={computer}
      mask={privacyMode ? maskAccountEmail : undefined} close={() => setOpen(false)} />}
  </>;
}
