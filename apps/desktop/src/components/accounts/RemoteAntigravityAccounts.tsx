import { useCallback, useState } from 'react';
import { Button, Modal, Spin, theme } from 'antd';
import { Monitor } from 'lucide-react';
import { AntigravityAccountsPanel } from '../../../../../shared/accounts/AntigravityAccountsPanel';
import { useAccountConnection } from '../../../../../shared/accounts/useAccountConnection';
import type { GuiCloudIdentity, GuiComputer } from '../../../../../shared/conversation/remote/types';
import { uiText } from '../../../../../shared/localization/uiText';
import type { ConnectionEvents } from '../../../../../shared/remote-chat/client/connection';
import { desktopChatConnection } from '../../pages/codexGui/remote/desktopChatConnection';
import styles from './RemoteAntigravityAccounts.module.less';

/** Never mix a remote proxy switch with the local account table or its current-account control. */
export function RemoteAntigravityAccounts({ identity, device, privacyMode }: {
  identity: GuiCloudIdentity; device: GuiComputer; privacyMode: boolean;
}) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const { baseUrl, userId } = identity;
  const { deviceId, name, online } = device;
  const create = useCallback((events: ConnectionEvents) =>
    desktopChatConnection({ baseUrl, userId }, deviceId, events), [baseUrl, userId, deviceId]);
  const { controller, ready, revision } = useAccountConnection(create, open && online);
  const computer = name || deviceId;
  const target = <>{uiText('client.workspaceActions.remoteComputer')} · {computer}</>;
  return <>
    <Button icon={<Monitor size={15} />} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      Antigravity · <span className={styles.computer} title={computer}>{computer}</span>
    </Button>
    <Modal open={open} centered width={860} footer={null} onCancel={() => setOpen(false)}
      title={<span className={styles.target}>{target}</span>}
      styles={{ content: { paddingInline: 0 }, header: { paddingInline: token.paddingLG } }}>
      <div className={styles.viewport}>
        {online && !ready ? <div className={styles.connecting} role="status">
          <Spin size="small" />{uiText('client.settings.connecting')}
        </div> : <AntigravityAccountsPanel transport={controller.antigravityAccounts}
          ready={ready} privacyMode={privacyMode} revision={revision} />}
      </div>
    </Modal>
  </>;
}
