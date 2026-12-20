// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SkillInput } from './SkillInput';
import { ComposerReferences } from './ComposerReferences';
import { readEditor } from './skillEditorDom';
import type { ComposerText } from '../../../../../shared/conversation/types';
import type { AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import { androidDeviceFixtures, remoteComputerFixtures } from '../../../../../shared/testing/remoteComputers';
import { computerReference } from '../../../../../shared/conversation/computerReferences';

const profiles = { list: vi.fn() };
const send = vi.fn();
let host: HTMLDivElement;
let root: Root;
function Fixture({ draftKey = 'new' }: { draftKey?: string }) {
  const [value, onChange] = useState<ComposerText>({ text: '', mentions: [] });
  const [items, setItems] = useState<AttachmentReference[]>([]);
  return <><ComposerReferences items={items} disabled={false}
    onRemove={path => setItems(items.filter(item => item.path !== path))} />
    <SkillInput value={value} draftKey={draftKey} cwd="F:/project" active connected disabled={false}
      loadComputers={profiles.list} onComputer={item => setItems([...items, item])}
      placeholder="" onChange={onChange} onPaste={() => {}}
      onSend={() => send({ ...value, attachments: items })} /></>;
}
const editor = () => host.querySelector<HTMLDivElement>('[role="textbox"]')!;
async function type(text: string) {
  await act(async () => {
    editor().textContent = text;
    const range = document.createRange();
    range.setStart(editor().firstChild!, text.length); range.collapse(true);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    editor().dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}
const key = (value: string) => act(async () => {
  editor().dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
});
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks();
  profiles.list.mockReset().mockResolvedValue(remoteComputerFixtures);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Fixture />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it.each(['#@', '＃＠', '#＠', '＃@'])('opens %s candidates and selects a reference without sending', async prefix => {
  expect(profiles.list).not.toHaveBeenCalled();
  await type(`请使用 ${prefix}`);
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(3);
  await type(`请使用 ${prefix}开发`);
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(profiles.list).toHaveBeenCalledOnce();
  await key('Tab');
  expect(readEditor(editor()).text).toBe('请使用 ');
  expect(host.textContent).toContain('#@开发电脑');
  expect(send).not.toHaveBeenCalled();
  await key('Enter');
  expect(send).toHaveBeenCalledWith({ text: '请使用 ', mentions: [],
    attachments: [computerReference(remoteComputerFixtures[0])] });
});

it('can reference an unpaired Android in basic mode and explains how to enable system commands', async () => {
  profiles.list.mockResolvedValueOnce(androidDeviceFixtures);
  await type('#@安卓');
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(4);
  expect(host.textContent).toContain('基础模式');
  expect(host.textContent).toContain('执行系统命令需开启 Wi-Fi 调试');
  expect(host.textContent).toContain('Wi-Fi 调试已连接');
  expect(host.textContent).toContain('Root 模式');
  await type('#@phone-basic');
  await key('Enter');
  expect(send).not.toHaveBeenCalled();
  await key('Enter');
  expect(send.mock.calls[0][0].attachments).toEqual([computerReference(androidDeviceFixtures[0])]);
});

it('supports arrow selection, mouse selection, removal and Escape', async () => {
  await type('#@'); await key('Enter');
  expect(host.textContent).toContain(`#@${remoteComputerFixtures[0].name}`);
  await type('#@开发');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(host.textContent).toContain('#@开发电脑');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="移除附件：开发电脑"]')!.click());
  expect(host.textContent).not.toContain('#@开发电脑');
  await type('#@'); await key('Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it('keeps empty or failed menus from submitting and drops late results on a scope change', async () => {
  profiles.list.mockRejectedValueOnce(new Error('secret server error'));
  await type('#@'); await key('Enter');
  expect(host.textContent).toContain('暂时无法读取设备列表');
  expect(host.textContent).not.toContain('secret server error');
  expect(send).not.toHaveBeenCalled();
  await key('Escape');
  let finish!: (value: typeof remoteComputerFixtures) => void;
  profiles.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await type('#@');
  await act(async () => root.render(<Fixture draftKey="other" />));
  await act(async () => finish(remoteComputerFixtures));
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});
