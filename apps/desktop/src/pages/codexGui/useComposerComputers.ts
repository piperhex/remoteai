import { guiApi } from '../../../../../shared/conversation/api';
import { displayError, uiText } from '../../../../../shared/localization/uiText';
import { useComputerCandidates } from '../../../../../shared/chat/useComputerCandidates';
import { canReferenceDevice, computerCandidates, computerReference, computerStatus, type LoadRemoteComputers,
  type RemoteComputer } from '../../../../../shared/conversation/computerReferences';
import { computerDetails, isAndroidDevice } from '../../../../../shared/remote-chat/devices';
import type { AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import type { ComposerOption } from './composerOptions';

const loadComputers: LoadRemoteComputers = () => guiApi.request<RemoteComputer[]>({ operation: 'remoteComputers' });

export function useComposerComputers(options: {
  active: boolean; connected: boolean; load?: LoadRemoteComputers; query: string;
  choose?: (reference: AttachmentReference) => void;
}) {
  const result = useComputerCandidates({ ...options, load: options.load ?? loadComputers });
  return { ...result, error: result.error ? displayError(result.error) : '',
    options: computerCandidates(result.items, options.query).map((computer): ComposerOption => {
      const enabled = options.connected && canReferenceDevice(computer);
      return {
        kind: 'computer', key: computer.deviceId, label: computerReference(computer).name,
        description: `${computerDetails(computer)} · ${uiText(computerStatus(computer))} · ${computer.deviceId}`,
        enabled, android: isAndroidDevice(computer),
        command: { enabled, run: () => options.choose?.(computerReference(computer)) },
      };
    }) };
}
