import { invoke, isDesktopApp } from '../../../../shared/platform/localBackend';
import {
  latestInstaller, msixVersionParts, selectInstaller, type InstallerArch, type InstallerRelease,
} from '../../../../shared/downloads/chatGptInstaller';

interface InstalledPackage { version: string; arch: InstallerArch }
export interface ChatGptUpdate { version: string; installer: InstallerRelease }

export function availableUpdate(installed: InstalledPackage, installer: InstallerRelease | null): ChatGptUpdate | null {
  if (!installer || installed.arch !== installer.arch) return null;
  const current = msixVersionParts(installed.version);
  const latest = msixVersionParts(installer.version);
  if (!current || !latest) return null;
  const difference = latest.findIndex((value, index) => value !== current[index]);
  return difference >= 0 && latest[difference] > current[difference]
    ? { version: installed.version, installer } : null;
}

export async function checkChatGptUpdate(signal: AbortSignal, manifest?: unknown) {
  if (!isDesktopApp) return null;
  const installed = await invoke<InstalledPackage | null>('installed_chatgpt_package');
  if (!installed || signal.aborted) return null;
  // Store builds can precede the standalone MSIX release by hours.
  const installer = manifest === undefined
    ? await latestInstaller(installed.arch, signal) : selectInstaller(manifest, installed.arch);
  return signal.aborted ? null : availableUpdate(installed, installer);
}
