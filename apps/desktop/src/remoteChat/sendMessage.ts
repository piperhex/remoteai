import { getGuiController } from '../pages/codexGui/session';
import type { Request } from '../../../../shared/conversation/types';
import { continuationInputs, startWithInputs } from '../pages/codexGui/interruptedInput';

/** The host owns send receipts so every viewer and subsequent history read sees the same message. */
export async function sendRemoteMessage(request: Extract<Request, { operation: 'send' }>) {
  const controller = getGuiController();
  const release = controller.retainConversation(request.threadId);
  try {
    if (controller.getSnapshot().connection !== 'ready') await controller.connect({ reuseExisting: true });
    // thread/started already supplies a new thread; its history may not be readable until the first send.
    if (!controller.getSnapshot().conversations[request.threadId]) await controller.loadRemoteThread(request.threadId);
    const current = controller.getSnapshot().conversations[request.threadId];
    const input = { ...request, images: request.images ?? [], skills: request.skills ?? [] };
    const inputs = await continuationInputs(request.threadId, current?.turns.at(-1), input);
    const result = await startWithInputs({ threadId: request.threadId, model: request.model,
      effort: request.effort, access: request.access, cwd: request.cwd }, inputs);
    controller.acceptSentTurn(request.threadId, result.turn, inputs.length === 1 ? inputs[0] : inputs);
    return result;
  } finally { release(); }
}
