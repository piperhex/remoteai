// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { MAX_CHAT_IMAGES } from '../../../../../shared/remote-chat/attachments';
import { fileUploadTotalByteLimit, getChatPolicy, MIB } from '../../../../../shared/remote-chat/policy';
import { readDroppedFiles } from './fileDrop';

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}));

it('bounds a native map read independently and preserves the chat limit on the next drop', async () => {
  const name = '想法.rmind', paths = ['C:/maps/' + name];
  const host = vi.mocked(invoke);
  host.mockResolvedValueOnce({ files: [{ name, mimeType: 'application/octet-stream', data: btoa('RMIND') }] })
    .mockResolvedValueOnce({ files: [] });
  const [file] = await readDroppedFiles(paths, 128 * MIB);
  expect(host).toHaveBeenNthCalledWith(1, 'codex_gui_dropped_files',
    { request: { paths, mode: 'remote', maxBytes: 128 * MIB } });
  expect(file).toMatchObject({ name, size: 5, type: 'application/octet-stream' });
  const chat = ['C:/photo.png'];
  await readDroppedFiles(chat);
  const maxBytes = Math.min(Number.MAX_SAFE_INTEGER,
    fileUploadTotalByteLimit() + getChatPolicy().imageSourceMaxMb * MIB * MAX_CHAT_IMAGES);
  expect(host).toHaveBeenNthCalledWith(2, 'codex_gui_dropped_files',
    { request: { paths: chat, mode: 'remote', maxBytes } });
});
