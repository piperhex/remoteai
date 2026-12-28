import type { PaseoAgent, PaseoAgentHandle } from '@getpaseo/client';
import { grantedModes } from '../../../shared/cli-gui/sessionModes';
import type { CliRequest } from '../../../shared/cli-gui/types';
import type { SessionClient } from './sessionClient';

export function sessionModes(agent: PaseoAgent) {
  const currentMode = agent.currentModeId ?? undefined;
  const available = agent.availableModes?.length ? agent.availableModes
    : currentMode ? [{ id: currentMode, label: currentMode }] : [];
  const modes = grantedModes(available.map(({ id, label }) => ({ id, label })),
    currentMode, agent.labels.remoteaiProject);
  return { modes, currentMode };
}

export async function changeSessionMode(agent: PaseoAgentHandle, controls: SessionClient['controls'],
  request: Extract<CliRequest, { action: 'setMode' }>) {
  const bound = agent.current();
  if (!bound || request.engine !== 'claude' || !controls || bound.labels.remoteaiPhoneId !== request.phone?.deviceId
    || !sessionModes(bound).modes.some(mode => mode.id === request.mode)) {
    throw new Error('client.cliGui.invalidRequest');
  }
  if (agent.archivedAt) throw new Error('client.cliGui.busy');
  if (bound.currentModeId !== request.mode) await controls.changeMode(agent.id, request.mode);
  const snapshot = await agent.refresh();
  if (snapshot?.agent.currentModeId !== request.mode) throw new Error('client.cliGui.requestFailed');
  return { currentMode: request.mode };
}
