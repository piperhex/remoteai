import { expect, it } from 'vitest';
import { isInstallerUrl, selectInstallerUrl } from '../../../../shared/downloads/chatGptInstaller';
import { availableUpdate } from './chatGptUpdate';

const installed = { version: '26.9.5006.0', arch: 'arm64' } as const;
const manifest = { schemaVersion: 1, packageIdentity: 'OpenAI.Codex', buildVersion: '26.10.1.0' };
const update = { ...installed, target: manifest.buildVersion };
it('compares the four MSIX components numerically and preserves the installed architecture', () => {
  expect(availableUpdate(installed, { ...manifest, releaseVersion: '1.0.0' })).toEqual(update);
});

it.each([installed.version, '26.9.4999.9', '26.10.1', '26.10.1.65536', '26.10.x.0', '', null])(
  'ignores an equal, older or invalid package build %s', buildVersion => {
    expect(availableUpdate(installed, { ...manifest, buildVersion })).toBeNull();
  });

it('ignores other package identities and unknown manifest formats', () => {
  expect(availableUpdate(installed, { ...manifest, packageIdentity: 'Other' })).toBeNull();
  expect(availableUpdate(installed, { ...manifest, schemaVersion: 2 })).toBeNull();
  expect(availableUpdate(installed, null)).toBeNull();
});

const cdn = 'https://persistent.oaistatic.com/codex-app-prod/';
const packages = ['arm64', 'x64'].map(architecture => ({ architecture,
  downloadUrl: cdn + 'releases/' + update.target + '/ChatGPT-' + architecture + '.msix' }));
const release = { schemaVersion: 1, packageVersion: update.target, packages };

it('selects the release entry for the installed architecture and confirmed version', () => {
  expect(selectInstallerUrl(release, 'arm64', update.target)).toBe(packages[0].downloadUrl);
  expect(selectInstallerUrl(release, 'x64')).toBe(packages[1].downloadUrl);
  expect(() => selectInstallerUrl(release, 'x64', installed.version)).toThrow();
});

it.each(['https://other.example/ChatGPT-arm64.msix', cdn + 'ChatGPT-arm64.msix',
  packages[1].downloadUrl, packages[0].downloadUrl + '?file=other', packages[0].downloadUrl.replace('26.10', '26.9')])(
  'rejects mismatched or unexpected installer URLs %s', downloadUrl => {
    expect(() => selectInstallerUrl({ ...release, packages: [{ architecture: 'arm64', downloadUrl }] }, 'arm64'))
      .toThrow();
  });

it('rejects missing or ambiguous packages, and preserves existing unversioned download records', () => {
  expect(() => selectInstallerUrl({ ...release, packages: [] }, 'arm64')).toThrow();
  expect(() => selectInstallerUrl({ ...release, packages: [...packages, packages[0]] }, 'arm64')).toThrow();
  expect(isInstallerUrl(cdn + 'ChatGPT-x64.msix')).toBe(true);
  expect(isInstallerUrl(packages[0].downloadUrl)).toBe(true);
  expect(isInstallerUrl(cdn + 'releases/../ChatGPT-x64.msix')).toBe(false);
});
