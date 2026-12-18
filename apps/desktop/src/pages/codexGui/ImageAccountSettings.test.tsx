// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ImageAccountSettings } from '../../../../../shared/conversation/ImageAccountSettings';
import { imageSettingsFixture } from '../../../../../shared/remote-chat/testing/imageSettingsFixture';
import type { ImageSettings, ImageSettingsApi } from '../../../../../shared/remote-chat/imageAccounts';
import { setGuiLanguage, uiText } from '../../../../../shared/localization/uiText';
import { imageFailureKey, imageFailureKeys, textOnlyChat } from '../../../../../shared/conversation/imageGeneration';
import { settingsModels } from '../../../../../shared/remote-chat/testing/settingsFixture';
import { requestErrorDetails } from '../../../../../shared/conversation/requestError';
import { requestErrorLabel } from '../../../../../shared/conversation/turnRequestErrors';
import { conversationEntries } from '../../../../../shared/chat/turnPresentation';

let root: Root;
let container: HTMLDivElement;
const radios = () => [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')];
const render = (api: ImageSettingsApi, privacyMode = false) =>
  act(async () => root.render(<ImageAccountSettings api={api} privacyMode={privacyMode} />));
const click = (el: HTMLElement) => act(async () => el.click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setGuiLanguage('zh');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  setGuiLanguage('zh');
});

it('does not reveal masked emails, and writes only an account choice or chat', async () => {
  const api = imageSettingsFixture();
  const write = vi.spyOn(api, 'write');
  await render(api, true);
  expect(container.innerHTML).not.toContain('studio@example.com');
  expect(container.textContent).not.toMatch(/gpt-image|image-v2/);
  expect(container.querySelector('[aria-label="studio@example.com"]')).toBeNull();
  expect(radios()[0].checked).toBe(true);
  await click(radios()[1]);
  expect(radios()[1].checked).toBe(true);
  await click(radios()[0]);
  expect(write.mock.calls).toEqual([[{ kind: 'account', id: '000000000000000000000001' }], [{ kind: 'chat' }]]);
});

it('does not imply chat is selected when an account disappeared or the saved choice is damaged', async () => {
  const api = imageSettingsFixture(0, true);
  const write = vi.spyOn(api, 'write');
  await render(api);
  expect(radios()[0].checked).toBe(false);
  expect(container.textContent).toContain(uiText('client.imageGeneration.disabled'));
  expect(container.textContent).toContain(uiText('client.imageGeneration.unavailable'));
  vi.spyOn(api, 'read').mockResolvedValueOnce({ selection: null, accounts: [], toolDisabled: false });
  await click(container.querySelector<HTMLButtonElement>('button[aria-label="刷新账户列表"]')!);
  expect(radios()[0].checked).toBe(false);
  expect(write).not.toHaveBeenCalled();
  await click(radios()[0]);
  expect(radios()[0].checked).toBe(true);
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('keeps the last saved choice on rejected writes and invalid acknowledgements', async () => {
  const api = imageSettingsFixture();
  vi.spyOn(api, 'write').mockRejectedValueOnce(new Error('private error body'))
    .mockResolvedValueOnce({ kind: 'chat' }).mockRejectedValueOnce('client.imageGeneration.unavailable');
  await render(api);
  for (const key of ['save', 'save', 'unavailable'] as const) {
    await click(radios()[2]);
    expect(radios()[0].checked).toBe(true);
    expect(container.textContent).toContain(uiText(`client.imageGeneration.${key}`));
    expect(container.textContent).not.toContain('private error body');
  }
});

it('shows a safe retry when the connected host does not support image choices', async () => {
  const api = imageSettingsFixture();
  vi.spyOn(api, 'read').mockRejectedValueOnce('unrecognized command: host-path');
  await render(api);
  expect(container.textContent).toContain(uiText('client.imageGeneration.load'));
  expect(container.innerHTML).not.toContain('host-path');
  await click(container.querySelector('[role=alert] button')!);
  expect(radios()[0].checked).toBe(true);
});

it('ignores delayed settings reads and writes from the previous computer', async () => {
  let finishRead!: (value: ImageSettings) => void;
  let finishWrite!: () => void;
  const first = imageSettingsFixture(1);
  const second = imageSettingsFixture(2);
  const third = imageSettingsFixture(3);
  const old = await first.read();
  vi.spyOn(first, 'read').mockReturnValue(new Promise(resolve => { finishRead = resolve; }));
  const pending = vi.spyOn(second, 'write').mockImplementation(choice =>
    new Promise(resolve => { finishWrite = () => resolve(choice); }));
  await render(first);
  await render(second);
  await act(async () => finishRead(old));
  expect(radios()).toHaveLength(3);
  await click(radios()[1]);
  expect(radios().every(radio => radio.disabled)).toBe(true);
  await click(radios()[2]);
  expect(pending).toHaveBeenCalledTimes(1);
  await render(third);
  await act(async () => finishWrite());
  expect(radios()).toHaveLength(4);
  expect(radios()[0].checked).toBe(true);
});


const action = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
const radio = (name: string) => radios().find(r => r.getAttribute('aria-label') === name)!;

it('requires a model on third-party accounts and saves the two routes independently', async () => {
  const api = imageSettingsFixture();
  const output = vi.spyOn(api, 'write');
  const input = vi.spyOn(api, 'writeInput');
  await render(api);
  await click(action('Creative API'));
  expect(output).not.toHaveBeenCalled();
  expect(radio('跟随聊天账户').checked).toBe(true);
  await click(radio('image-v3'));
  expect(output).toHaveBeenCalledExactlyOnceWith({ kind: 'provider', id: 'creative', model: 'image-v3' });
  await click(action('图片输入'));
  await click(action('Creative API'));
  expect(input).not.toHaveBeenCalled();
  expect(radio('image-v3')).toBeUndefined();
  await click(radio('vision-pro'));
  expect(input).toHaveBeenCalledExactlyOnceWith({ kind: 'provider', id: 'creative', model: 'vision-pro' });
  await click(action('图像生成'));
  await click(action('Creative API'));
  expect(radio('image-v3').checked).toBe(true);
  await click(radio('跟随聊天账户'));
  expect((await api.read()).inputSelection).toEqual({ kind: 'provider', id: 'creative', model: 'vision-pro' });
});

it('keeps the saved model visible on the account while searching for another one', async () => {
  const api = imageSettingsFixture();
  await api.write({ kind: 'provider', id: 'creative', model: 'image-v3' });
  await render(api);
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'image-v2');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(action('Creative API').textContent).toContain('image-v3');
  await click(action('Creative API'));
  expect(radio('image-v3')).toBeUndefined();
  expect(radio('image-v2').checked).toBe(false);
  await click(radio('image-v2'));
  expect(action('Creative API').textContent).toContain('image-v2');
});

it('discovers official input models on demand and ignores a response for a previous account', async () => {
  const api = imageSettingsFixture();
  let resolve!: (models: string[]) => void;
  const lookup = vi.spyOn(api, 'inputModels').mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await render(api);
  await click(action('图片输入'));
  expect(lookup).not.toHaveBeenCalled();
  await click(action('studio@example.com'));
  await click(action('design@example.com'));
  await act(async () => resolve(['stale-model']));
  expect(container.textContent).not.toContain('stale-model');
  await click(radio('vision-fast'));
  expect((await api.read()).inputSelection).toEqual({
    kind: 'officialModel', id: '000000000000000000000002', model: 'vision-fast',
  });
  await click(radio('自动选择模型'));
  expect((await api.read()).inputSelection).toEqual({ kind: 'account', id: '000000000000000000000002' });
  await click(action('图像生成'));
  expect(radio('design@example.com').checked).toBe(false);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it('keeps input selection safe after a failed lookup, stale model, bad acknowledgement or older host', async () => {
  const api = imageSettingsFixture();
  await api.writeInput({ kind: 'provider', id: 'creative', model: 'removed' });
  vi.spyOn(api, 'inputModels').mockRejectedValueOnce('sensitive reason');
  const output = vi.spyOn(api, 'write');
  const input = vi.spyOn(api, 'writeInput').mockResolvedValueOnce({ kind: 'provider', id: 'creative', model: 'wrong' });
  await render(api);
  await click(action('图片输入'));
  expect(container.textContent).toContain(uiText('client.imageGeneration.inputUnavailable'));
  await click(action('Creative API'));
  await click(radio('vision-pro'));
  expect(container.textContent).toContain(uiText('client.imageGeneration.save'));
  await click(action('studio@example.com'));
  expect(container.textContent).toContain(uiText('client.imageGeneration.modelsError'));
  expect(container.textContent).not.toContain('sensitive reason');
  await click(radio('自动选择模型'));
  expect(input).toHaveBeenCalledTimes(2);
  expect(output).not.toHaveBeenCalled();
  vi.spyOn(api, 'read').mockResolvedValueOnce({ accounts: [], toolDisabled: false, selection: { kind: 'chat' } });
  await click(container.querySelector<HTMLButtonElement>('button[aria-label="刷新账户列表"]')!);
  expect(action('图片输入').disabled).toBe(true);
  expect(container.textContent).toContain(uiText('client.imageGeneration.legacy'));
  expect(radio('跟随聊天账户').checked).toBe(true);
});

it('localizes an unavailable image input target instead of exposing the upstream wrapper', () => {
  const error = { message: 'status 400: {"message":"client.imageGeneration.inputUnavailable"}' };
  expect(requestErrorDetails(error)).toBe(uiText('client.imageGeneration.inputUnavailable'));
  expect(requestErrorLabel({ id: 't', status: 'failed', items: [] }, {
    id: 'e', afterItemId: null, itemCount: 0, error, willRetry: false,
  })).toBe('client.imageGeneration.inputUnavailable');
});

it('warns only for a model explicitly advertising text and no image input', () => {
  const model = { ...settingsModels[0], isDefault: true, inputModalities: ['text'] };
  expect(textOnlyChat([model], model.model)).toBe(true);
  expect(textOnlyChat([model], '')).toBe(true);
  expect(textOnlyChat([model], 'unknown')).toBe(false);
  expect(textOnlyChat([{ ...model, inputModalities: ['text', 'image'] }], model.model)).toBe(false);
  expect(textOnlyChat(settingsModels, settingsModels[0].model)).toBe(false);
});

it('renders a single actionable failure per reason even when the whole turn completed', () => {
  const item = { id: 'image', type: 'imageGeneration', status: 'failed', failure: null, imageFailure: 'access' };
  const items = [{ id: 'collapsed', type: 'processSummary', processOutputs: [item, { ...item, id: 'other' }] }];
  const entries = conversationEntries([{ id: 'turn', status: 'completed', items }]);
  expect(entries.some(entry => entry.kind === 'summary')).toBe(true);
  expect(imageFailureKeys(items)).toEqual(['client.imageGeneration.access']);
  expect(imageFailureKey({ ...item, imageFailure: 'constructor' })).toBe('client.imageGeneration.failed');
  expect(imageFailureKey({ ...item, type: 'imageView' })).toBeNull();
  expect(imageFailureKey({ ...item, status: 'completed' })).toBeNull();
  for (const language of ['zh', 'en', 'ja', 'ru'] as const) {
    const message = uiText('client.imageGeneration.access', {}, language);
    expect(message).toContain('AgentHub');
    expect(message).not.toContain('client.imageGeneration');
  }
});
