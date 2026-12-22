import { ChatConnection } from '../../../../../../shared/remote-chat/client/connection';
import { taskRequest, type TaskDelivery } from '../../../../../../shared/remote-chat/taskDelivery';
import { AGENT_DISCARD, AGENT_RESULT, type RpcRequest } from '../../../../../../shared/remote-chat/protocol';
import { uiText } from '../../../../../../shared/localization/uiText';
import { randomUUID } from '../../../../../../shared/crypto/randomUUID';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';
import { invoke } from '../../../api/backend';
import { AGENT_UNCONFIRMED, isAgentCommand, isTicket, stageBody }
  from '../../../remoteChat/agentCommandProtocol';

type Method = RpcRequest['method'];
type ConnectionOptions = ConstructorParameters<typeof ChatConnection>[0];

/** The initiating PC can ask Remote Command to run only an action already staged by this remote chat. */
export class AgentCommandConnection extends ChatConnection {
  private epoch = 0;
  private supported = false;
  private readonly device: string;
  private readonly delivery?: (value: TaskDelivery) => void;

  constructor(options: ConnectionOptions, private readonly identity: GuiCloudIdentity) {
    super({ ...options, mode: mode => {
      if (mode === 'offline') {
        this.epoch++;
        this.supported = false;
      }
      options.mode(mode);
    } });
    this.device = options.deviceId;
    this.delivery = options.delivery;
  }

  override async request<T>(method: Method, body?: unknown): Promise<T> {
    if (method === 'connect') {
      const epoch = this.epoch;
      const response = await super.request<T>(method, body);
      if (epoch === this.epoch) {
        this.supported = (response as { agentCommandsV1?: boolean } | null)?.agentCommandsV1 === true;
      }
      return response;
    }
    if (!isAgentCommand(method, body)) return super.request<T>(method, body);
    if (!this.supported) throw new Error(uiText('client.localAgent.upgrade'));
    const task = taskRequest({ method, id: randomUUID(), body });
    const report = (phase: TaskDelivery['phase']) => {
      if (task) this.delivery?.({ ...task, phase });
    };
    report('sending');
    try {
      const value = await this.execute<T>(method, body, () => report('sent'));
      report('received');
      return value;
    } catch (error) {
      report('unknown');
      throw error;
    }
  }

  private async execute<T>(method: Method, body: unknown, sent: () => void): Promise<T> {
    const epoch = this.epoch;
    const input = stageBody(method, body);
    const staged = await super.request<{ ticket: string }>('request', input);
    if (this.epoch !== epoch || !isTicket(staged?.ticket)) throw new Error(uiText(AGENT_UNCONFIRMED));
    const ticket = staged.ticket;
    try {
      await invoke('agent_hub_run_command', { request: { identity: this.identity, deviceId: this.device, ticket } });
    } catch (error) {
      // Failure can mean a lost receipt. Never resubmit the operation on another path or device.
      if (epoch === this.epoch) void super.request('request', { operation: AGENT_DISCARD, ticket })
        .catch(() => undefined); // The host expires abandoned stages.
      const code = error instanceof Error ? error.message : error;
      if (code === 'client.localAgent.disabled' || code === 'client.remoteCommand.busy'
        || code === 'client.localAgent.checkConnection') throw new Error(uiText(code));
      throw new Error(uiText(AGENT_UNCONFIRMED));
    }
    if (this.epoch !== epoch) throw new Error(uiText(AGENT_UNCONFIRMED));
    sent();
    return super.request<T>('request', { operation: AGENT_RESULT, ticket, agentOperation: input.agentOperation });
  }
}
