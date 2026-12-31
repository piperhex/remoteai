import { ModelPicker as SharedModelPicker, type ModelPickerProps } from '../../../../../shared/conversation/ModelPicker';
import { displayText } from '../../../../../shared/localization/uiText';
import { RequestSpeedButton } from '../../../../../shared/remote-chat/RequestSpeedButton';
import { canManageCodexConnection, isHostedWebApp } from '../../api/backend';
import { useGuiRequestSpeed } from './useGuiRequestSpeed';

type Props = ModelPickerProps & { active?: boolean; speedThreadId?: string | null };

export function ModelPicker(props: Props) {
  // The trigger and open menu must switch together, including when the previous save is still pending.
  const key = props.speedThreadId === null ? 'draft' : `thread:${props.speedThreadId ?? ''}`;
  return <ConversationModelPicker key={key} {...props} />;
}

function ConversationModelPicker({ active = true, speedThreadId, ...props }: Props) {
  const speed = useGuiRequestSpeed(active, speedThreadId);
  return <SharedModelPicker {...props} speed={speed.speed}
    renderSpeed={() => speedThreadId !== undefined && <RequestSpeedButton {...speed} translate={displayText}
      disabled={isHostedWebApp && !canManageCodexConnection} />} />;
}
