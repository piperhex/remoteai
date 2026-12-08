import { invoke, isDesktopApp } from '../../../../shared/platform/localBackend';
import { msixVersionParts, type InstallerArch } from '../../../../shared/downloads/chatGptInstaller';

const MANIFEST = 'https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json';

interface InstalledPackage { version: string; arch: InstallerArch }
export interface ChatGptUpdate extends InstalledPackage { target: string }

export function availableUpdate(installed: InstalledPackage, manifest: unknown): ChatGptUpdate | null {
  if (!manifest || typeof manifest !== 'object' || !('schemaVersion' in manifest) || manifest.schemaVersion !== 1
    || !('packageIdentity' in manifest) || manifest.packageIdentity !== 'OpenAI.Codex'
    || !('buildVersion' in manifest) || typeof manifest.buildVersion !== 'string') return null;
  const current = msixVersionParts(installed.version);
  const latest = msixVersionParts(manifest.buildVersion);
  if (!current || !latest) return null;
  const difference = latest.findIndex((value, index) => value !== current[index]);
  return difference >= 0 && latest[difference] > current[difference]
    ? { ...installed, target: manifest.buildVersion } : null;
}

export async function checkChatGptUpdate(signal: AbortSignal) {
  if (!isDesktopApp) return null;
  const installed = await invoke<InstalledPackage | null>('installed_chatgpt_package');
  if (!installed || signal.aborted) return null;
  const response = await fetch(MANIFEST, { signal, credentials: 'omit', redirect: 'error' });
  return response.ok ? availableUpdate(installed, await response.json()) : null;
}
