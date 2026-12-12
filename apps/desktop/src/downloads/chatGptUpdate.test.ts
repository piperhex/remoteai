import { afterEach, expect, it, vi } from 'vitest';
import { isInstallerUrl, selectInstaller } from '../../../../shared/downloads/chatGptInstaller';
import { availableUpdate, checkChatGptUpdate } from './chatGptUpdate';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/platform/localBackend', () => ({ isDesktopApp: true, invoke }));
afterEach(() => { vi.unstubAllGlobals(); });

const cdn = 'https://persistent.oaistatic.com/codex-app-prod/';
const installed = { version: '26.9.5006.0', arch: 'arm64' } as const;
function release(packageVersion: string) {
  const packages = ['arm64', 'x64'].map(architecture => ({ architecture,
    downloadUrl: cdn + 'releases/' + packageVersion + '/ChatGPT-' + architecture + '.msix' }));
  return { schemaVersion: 1, packageVersion, packages };
}
const manifest = release('26.10.1.0');
const { packages } = manifest;

it('does not advertise a Store build before a newer installer is published', async () => {
  const version = '26.1209.2770.0';
  invoke.mockResolvedValue({ version, arch: 'x64' });
  const fetchManifest = vi.fn(async (url: string) => Response.json(url.endsWith('windows-store-update.json')
    ? { schemaVersion: 1, packageIdentity: 'OpenAI.Codex', buildVersion: '26.1209.4107.0' }
    : release(version)));
  vi.stubGlobal('fetch', fetchManifest);
  const signal = new AbortController().signal;
  expect(await checkChatGptUpdate(signal)).toBeNull();
  expect(fetchManifest).toHaveBeenCalledExactlyOnceWith(cdn + 'windows-release.json',
    expect.objectContaining({ signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }));
});

it('compares MSIX versions numerically and pins the matching release for the installed architecture', async () => {
  invoke.mockResolvedValue(installed);
  vi.stubGlobal('fetch', async () => Response.json(manifest));
  expect(await checkChatGptUpdate(new AbortController().signal)).toEqual({
    version: installed.version,
    installer: { arch: 'arm64', version: manifest.packageVersion, url: packages[0].downloadUrl },
  });
  expect(availableUpdate(installed, selectInstaller(manifest, 'x64'))).toBeNull();
});

it('skips the download manifest when the app is absent or the check was cancelled', async () => {
  const fetchManifest = vi.fn();
  vi.stubGlobal('fetch', fetchManifest);
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(installed);
  expect(await checkChatGptUpdate(new AbortController().signal)).toBeNull();
  expect(await checkChatGptUpdate(AbortSignal.abort())).toBeNull();
  expect(fetchManifest).not.toHaveBeenCalled();
});

it.each([installed.version, '26.9.4999.9', '26.10.1', '26.10.1.65536', '26.10.x.0', ''])(
  'ignores an equal, older or invalid package build %s', version => {
    expect(availableUpdate(installed, selectInstaller(release(version), installed.arch))).toBeNull();
  });

it('ignores unrelated packages, Store notifications and unknown release formats', () => {
  expect(selectInstaller({ ...manifest, packageIdentity: 'Other' }, 'x64')).toBeNull();
  expect(selectInstaller({ schemaVersion: 1, packageIdentity: 'OpenAI.Codex', buildVersion: '26.10.1.0' },
    'x64')).toBeNull();
  expect(selectInstaller({ ...manifest, schemaVersion: 2 }, 'x64')).toBeNull();
  expect(selectInstaller({ ...manifest, packageVersion: null }, 'x64')).toBeNull();
  expect(selectInstaller(null, 'x64')).toBeNull();
});

it.each(['https://other.example/ChatGPT-arm64.msix', cdn + 'ChatGPT-arm64.msix',
  packages[1].downloadUrl, packages[0].downloadUrl + '?file=other', packages[0].downloadUrl.replace('26.10', '26.9')])(
  'rejects mismatched or unexpected installer URLs %s', downloadUrl => {
    expect(selectInstaller({ ...manifest, packages: [{ architecture: 'arm64', downloadUrl }] }, 'arm64')).toBeNull();
  });

it('rejects missing or ambiguous packages, and preserves existing unversioned download records', () => {
  expect(selectInstaller({ ...manifest, packages: [packages[1]] }, 'arm64')).toBeNull();
  expect(selectInstaller({ ...manifest, packages: [...packages, packages[0]] }, 'arm64')).toBeNull();
  expect(isInstallerUrl(cdn + 'ChatGPT-x64.msix')).toBe(true);
  expect(isInstallerUrl(packages[0].downloadUrl)).toBe(true);
  expect(isInstallerUrl(cdn + 'releases/../ChatGPT-x64.msix')).toBe(false);
});
