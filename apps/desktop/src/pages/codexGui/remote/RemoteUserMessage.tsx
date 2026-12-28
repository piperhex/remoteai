import type { ChatController } from '../../../../../../shared/remote-chat/client/controller';
import { remoteMessageActions } from '../../../../../../shared/remote-chat/client/messageEdit';
import type { ChatState } from '../../../../../../shared/remote-chat/client/types';
import type { CliMessageEditor } from '../../../../../../shared/cli-gui/sessionActions';
import { MessageEditContext } from '../messageEditContext';
import { UserMessage } from '../UserMessage';
import type { Item, Turn } from '../../../../../../shared/conversation/types';

export function RemoteUserMessage({ item, turn, state, controller, active, cliEditor }: {
  cliEditor?: CliMessageEditor;
  item: Item; turn: Turn; state: ChatState; controller: ChatController; active: boolean;
}) {
  const { onEdit, onDelete, disabled, cwd } = remoteMessageActions({ state, editor: controller.messageEditor,
    cliEditor, active, turnId: turn.id, itemId: item.id, localEcho: Boolean(item.localEcho) });
  return <MessageEditContext.Provider value={{ cwd, active, loadSkills: controller.loadComposerCatalog }}>
    <UserMessage item={item} startedAt={turn.startedAt} editDisabled={disabled} onEdit={onEdit} onDelete={onDelete} />
  </MessageEditContext.Provider>;
}
