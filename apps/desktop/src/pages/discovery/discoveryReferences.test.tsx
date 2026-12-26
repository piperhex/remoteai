// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DiscoveryReferenceProvider, isReferencePage, useDiscoveryReference,
} from '../../../../../shared/chat/DiscoveryReferences';
import {
  appendDownloadedFile, draftUpload, useDownloadedFileReceiver,
} from '../../../../../shared/chat/DownloadedFileContext';
import type { AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import { sshReference } from '../../../../../shared/conversation/sshReferences';
import { getInterfaceLanguage, setInterfaceLanguage } from '../../../../../shared/localization/interfaceLanguage';
import { systemLanguage } from '../../../../../shared/localization/language';
import { displayText as t } from '../../../../../shared/localization/messages';
import { composerSshProfiles } from '../../../../../shared/testing/sshProfiles';

const source = { id: '12345678-aaaa-4433-bbbb-000000000001', read: async () => undefined };
const note = { name: '计划.md', bytes: '## 下周计划\n', source };
const profile = { ...composerSshProfiles[0], password: 'not part of the reference', accountScope: 'private' };
const upload = (name = note.name, data = 'QQ=='): AttachmentReference => ({ name, data, kind: 'file', path: '' });
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function setup(read = async (_id: string, _signal: AbortSignal) => note) {
  const openChat = vi.fn(), report = vi.fn(), add = vi.fn(() => true);
  let actions!: { label: string; disabled: boolean; run(): void }[];
  function Probe({ scope, ready }: { scope: string; ready: boolean }) {
    useDownloadedFileReceiver({ scope, mode: ready ? 'relay' : undefined, add });
    const notes = useDiscoveryReference('notes', read);
    const ssh = useDiscoveryReference('ssh', sshReference);
    actions = [...notes.actions('clicked-row'), ...ssh.actions(profile)];
    return null;
  }
  const show = ({ page = 'notes', owner = 'alice', scope = 'first', ready = true } = {}) =>
    act(() => root.render(<DiscoveryReferenceProvider page={page} owner={owner} openChat={openChat} report={report}>
      <Probe scope={scope} ready={ready} />
    </DiscoveryReferenceProvider>));
  const click = () => act(async () => { actions[0].run(); });
  return { add, openChat, report, show, click, actions: () => actions };
}

it('offers one action on the active list and opens chat once the draft accepts the clicked row', async () => {
  const read = vi.fn(async () => note);
  const { add, openChat, report, show, click, actions } = setup(read);
  show({ page: 'discover' });
  expect(actions()).toEqual([]);
  expect(['ssh', 'notes', 'workbooks', 'mind-map', 'boards'].every(isReferencePage)).toBe(true);
  show();
  expect(actions().map(item => item.label)).toEqual([t('client.discovery.referenceInAgentHub')]);
  await click();
  expect(read).toHaveBeenCalledWith('clicked-row', expect.any(AbortSignal));
  expect(add).toHaveBeenCalledWith({ ...upload(`[${t('client.notes.title')}] ${note.name}`,
    Buffer.from(note.bytes).toString('base64')),
    discovery: { module: 'notes', id: source.id, binding: expect.stringMatching(/^[a-f0-9-]{36}$/) } }, 'relay');
  expect(add).toHaveBeenCalledBefore(openChat);
  expect(report).not.toHaveBeenCalled();
});

it('only includes the saved SSH profile identifier and display name', async () => {
  const { add, show, click } = setup();
  show({ page: 'ssh' });
  await click();
  expect(add).toHaveBeenCalledWith({ kind: 'ssh', path: 'ssh-profile://' + profile.id, name: profile.name }, 'relay');
});

it('uses bundled menu and error copy when switching languages offline', async () => {
  const previous = getInterfaceLanguage();
  const { report, show, click, actions } = setup(async () => { throw new Error(); });
  const labels = new Set<string>();
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  try {
    for (const language of ['zh', 'ja', 'ru', systemLanguage('fr-FR')] as const) {
      setInterfaceLanguage(language);
      show();
      const label = actions()[0].label;
      expect(label).toContain('Agent Hub');
      labels.add(label);
      await click();
      expect(report).toHaveBeenLastCalledWith(t('client.discovery.referenceReadFailed'));
    }
    expect(labels.size).toBe(4);
    expect(new Set(report.mock.calls.map(([message]) => message)).size).toBe(4);
    expect(fetch).not.toHaveBeenCalled();
  } finally { setInterfaceLanguage(previous); }
});

it.each([{ scope: 'another' }, { owner: 'bob' }, { page: 'boards' }, { ready: false }])(
  'drops a pending read after changing the target %j', async change => {
    let finish!: (file: typeof note) => void;
    const waiting = new Promise<typeof note>(resolve => { finish = resolve; });
    const read = vi.fn((_id: string, _signal: AbortSignal) => waiting);
    const { add, openChat, show, click, actions } = setup(read);
    show();
    await click();
    expect(actions()[0].disabled).toBe(true);
    await click();
    expect(read).toHaveBeenCalledOnce();
    show(change);
    if ('page' in change || 'owner' in change) expect(read.mock.calls[0][1].aborted).toBe(true);
    show();
    await act(async () => finish(note));
    expect(add).not.toHaveBeenCalled();
    expect(openChat).not.toHaveBeenCalled();
    expect(actions()[0].disabled).toBe(false);
  });

it('does not read a private file without a writable draft or navigate on rejection', async () => {
  const read = vi.fn(async () => note);
  const { add, report, openChat, show, click } = setup(read);
  show({ ready: false });
  await click();
  expect(read).not.toHaveBeenCalled();
  show();
  add.mockReturnValue(false);
  await click();
  expect(report).toHaveBeenCalledTimes(2);
  expect(openChat).not.toHaveBeenCalled();
});

it('reports read failures without disclosing the underlying error or changing the draft', async () => {
  const { add, report, show, openChat, click } = setup(async () => { throw new Error('private path'); });
  show();
  await click();
  expect(report).toHaveBeenCalledWith(t('client.discovery.referenceReadFailed'));
  expect(add).not.toHaveBeenCalled();
  expect(openChat).not.toHaveBeenCalled();
});

it('keeps distinct files with the same name, reuses an identical reference and enforces the draft limit', () => {
  const first = upload(), next = upload('folder/计划.md', 'Qg==');
  const pair = appendDownloadedFile([first], next, 'relay');
  expect(pair).toEqual([first, upload('(2) 计划.md', next.data)]);
  expect(appendDownloadedFile(pair, next, 'relay')).toEqual(pair);
  expect(appendDownloadedFile(pair, first, 'relay')).toEqual(pair);
  const ssh = sshReference(profile);
  const updated = { ...ssh, name: 'Renamed' };
  expect(appendDownloadedFile([ssh, ...pair], updated, 'relay')).toEqual([updated, ...pair]);
  const long = upload('预算'.repeat(42) + '.xlsx');
  const renamed = draftUpload([draftUpload([], long)], { ...long, data: next.data });
  expect(renamed.name).toMatch(/^\(2\) .*\.xlsx$/);
  expect(Buffer.byteLength(renamed.name)).toBeLessThanOrEqual(255);
  const full = Array.from({ length: 8 }, (_, i) => upload(i + '.md'));
  expect(() => appendDownloadedFile(full, first, 'relay')).toThrow();
  expect(full).toHaveLength(8);
});
