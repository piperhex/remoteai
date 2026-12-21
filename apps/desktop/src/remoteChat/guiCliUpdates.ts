import { invoke } from '../api/backend';
import { cliPolicyError, isCliVersion } from '../../../../shared/cli/installerState';
import type { CliSnapshot, CliUpdatePolicy, CliVersionPage } from '../../../../shared/cli/installerState';
import type { CliProgress, RemoteCliStatus } from '../../../../shared/remote-chat/guiTools';
import { guiApi } from '../../../../shared/conversation/api';
import { defaultText } from '../../../../shared/localization/messages';
import { subscribeGuiEvent } from '../../../../shared/conversation/webEvents';
import { getGuiController } from '../pages/codexGui/session';

// The selected computer owns the job. A disconnected request must not cancel a download.
let installing = false;
let progress: CliProgress | null = null;
let installError = '';
let targetVersion: string | undefined;

function requireIdle() {
  if (installing) throw new Error('client.cliVersions.updating');
  const state = getGuiController().getSnapshot();
  if (state.sending || state.workspaceBusy || state.approvals.length
    || Object.values(state.conversations).some(conversation => conversation.activeTurn)) {
    throw new Error(defaultText('client.app.tasksAreStillRunningOnYourComputerWaitForThem'));
  }
}

function updatePolicy(input: unknown): CliUpdatePolicy {
  if (input && typeof input === 'object' && !Array.isArray(input) && 'mode' in input) {
    const fields = Object.keys(input).length;
    if (fields === 1 && (input.mode === 'automatic' || input.mode === 'paused')) return { mode: input.mode };
    if (fields === 2 && input.mode === 'pinned' && 'version' in input && isCliVersion(input.version)) {
      return { mode: input.mode, version: input.version };
    }
  }
  throw new Error('client.cliVersions.saveFailed');
}

export async function cliStatus(): Promise<RemoteCliStatus> {
  const cli = await invoke<CliSnapshot>('codex_gui_cli_status');
  return { ...cli, installing, progress, error: installError, targetVersion };
}

async function install(version: string, pin: boolean) {
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = await subscribeGuiEvent<CliProgress>('codex-gui-download', value => { progress = value; });
    if (pin) {
      await invoke('codex_gui_cli_set_policy', { policy: { mode: 'pinned', version } });
    } else {
      await invoke('codex_gui_cli_install', { version });
    }
    try {
      if (pin) await guiApi.connect({ reuseExisting: true });
      else await guiApi.connect();
    } catch {
      // The version has already changed. Retrying the connection must not reinstall the CLI.
      installError = 'client.workspaceActions.couldNotReconnectRemoteCodexPleaseTryAgainShortly';
    }
  } catch (error) {
    installError = pin ? cliPolicyError(error) : 'client.app.theCodexUpdateDidNotFinishTryAgainLater';
  } finally { unsubscribe?.(); installing = false; targetVersion = undefined; }
}

export function installCli(version: unknown, pin = false) {
  if (!isCliVersion(version)) throw new Error('client.remoteHostMessages.invalidVersionInfoCheckForUpdatesAgain');
  requireIdle();
  installing = true; progress = null; installError = '';
  targetVersion = pin ? version : undefined;
  void install(version, pin);
  return cliStatus();
}

export function cliVersions(page: unknown) {
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 65535) {
    throw new Error('client.cliVersions.loadFailed');
  }
  return invoke<CliVersionPage>('codex_gui_cli_versions', { page });
}

export async function setCliPolicy(input: unknown): Promise<RemoteCliStatus> {
  const policy = updatePolicy(input);
  if (installing) throw new Error('client.cliVersions.updating');
  if (policy.mode === 'pinned') return installCli(policy.version, true);
  const cli = await invoke<CliSnapshot>('codex_gui_cli_set_policy', { policy });
  installError = '';
  return { ...cli, installing, progress, error: installError };
}

export async function reconnectCli() {
  requireIdle();
  await guiApi.connect();
}
