import { useGuiSettingsAccounts } from '../../../../../../shared/conversation/useGuiSettingsAccounts';
import type { GuiSettingsClient } from '../../../../../../shared/remote-chat/guiSettings';
import { GuiAutoSwitchSettingsDialog } from '../GuiAutoSwitchSettingsDialog';

export function RemoteGuiSettingsDialog({ client, privacyMode, onClose, textOnly }: {
  client: GuiSettingsClient; privacyMode: boolean; onClose: () => void; textOnly?: boolean;
}) {
  const catalog = useGuiSettingsAccounts(client);
  return <GuiAutoSwitchSettingsDialog {...catalog} client={client} privacyMode={privacyMode}
    onClose={onClose} textOnly={textOnly} />;
}
