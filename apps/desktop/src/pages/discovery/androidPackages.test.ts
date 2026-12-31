import { File } from 'node:buffer';
import { expect, it, vi } from 'vitest';
import { APK_CHUNK_BYTES, apkIssue, installApk } from '../../../../../shared/android-display/apkTransfer';
import { androidClient, transientAndroidRequest, type AndroidClient, type DisplayRequest }
  from '../../../../../shared/android-display/protocol';

const serial = 'target-phone';
const user = 10;
const device = { name: 'Pixel', serial, wifi: false, status: 'online' as const };
const apk = (name = 'test.APK', size = APK_CHUNK_BYTES + 7) =>
  new File([Buffer.alloc(size, 9)], name) as unknown as globalThis.File;

function transfer(onRequest: (request: DisplayRequest) => void = () => {}) {
  const controller = new AbortController();
  const sent: DisplayRequest[] = [];
  const call = async (request: DisplayRequest) => {
    sent.push(request);
    onRequest(request);
    if (request.action === 'beginInstall') return { upload: 'receipt' };
  };
  const client = androidClient(call as AndroidClient['call']);
  const progress = vi.fn();
  const start = (file = apk()) => installApk({ client, device, user, file, signal: controller.signal, progress });
  return { cancel: () => controller.abort(), sent, progress, start };
}

it('rejects incorrect extensions, empty files and oversized APKs before starting a transfer', async () => {
  const upload = transfer();
  await expect(upload.start(apk('file.apk.exe'))).rejects.toThrow('invalidApk');
  await expect(upload.start(apk('empty.apk', 0))).rejects.toThrow('invalidApk');
  const file = apk();
  Object.defineProperty(file, 'size', { value: 2 * 1024 ** 3 + 1 });
  expect(apkIssue(file)).toBe('apkTooLarge');
  expect(upload.sent).toEqual([]);
});

it('uploads one fixed range at a time to the original Android profile without sending a path', async () => {
  const upload = transfer();
  await upload.start();
  expect(upload.sent[0]).toEqual({ action: 'beginInstall', serial, user, size: APK_CHUNK_BYTES + 7 });
  expect(upload.sent[1]).toMatchObject({ action: 'writeInstall', upload: 'receipt', offset: 0 });
  expect(upload.sent[2]).toEqual({ action: 'writeInstall', upload: 'receipt', offset: APK_CHUNK_BYTES,
    data: Buffer.alloc(7, 9).toString('base64') });
  expect(upload.sent[3]).toEqual({ action: 'finishInstall', upload: 'receipt' });
  expect(upload.progress.mock.calls).toEqual([[99], [100]]);
  expect(upload.sent.map(transientAndroidRequest)).toEqual([false, true, true, false]);
  expect(transientAndroidRequest({ action: 'uninstall' })).toBe(false);
});

it('releases a partially uploaded file if cancelled or interrupted, without ever installing it', async () => {
  for (const interrupted of [false, true]) {
    const upload = transfer(request => {
      if (request.action !== 'writeInstall') return;
      if (interrupted) throw new Error('network unavailable');
      upload.cancel();
    });
    await expect(upload.start()).rejects.toThrow('transferFailed');
    expect(upload.sent.map(request => request.action)).toEqual(['beginInstall', 'writeInstall', 'cancelInstall']);
    expect(upload.sent.at(-1)).toEqual({ action: 'cancelInstall', upload: 'receipt' });
  }
});

it('does not replay an installation when the device result is unknown', async () => {
  const transferFailure = transfer(request => {
    if (request.action === 'finishInstall') throw new Error('transport lost');
  });
  await expect(transferFailure.start()).rejects.toThrow('packageUnknown');
  expect(transferFailure.sent.slice(3)).toEqual([{ action: 'finishInstall', upload: 'receipt' }]);
  const rejected = transfer(request => {
    if (request.action === 'finishInstall') throw new Error('client.androidDisplay.installFailed');
  });
  await expect(rejected.start()).rejects.toThrow('installFailed');
});

it('cleans up a late upload token but does not cancel work already handed to Android', async () => {
  const pending = transfer(request => {
    if (request.action === 'beginInstall') pending.cancel();
  });
  await expect(pending.start()).rejects.toThrow('transferFailed');
  expect(pending.sent.map(request => request.action)).toEqual(['beginInstall', 'cancelInstall']);
  const committed = transfer(request => {
    if (request.action === 'finishInstall') committed.cancel();
  });
  await committed.start();
  expect(committed.sent.slice(3)).toEqual([{ action: 'finishInstall', upload: 'receipt' }]);
});
