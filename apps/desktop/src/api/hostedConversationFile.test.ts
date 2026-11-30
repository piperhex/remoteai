// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
const host = vi.hoisted(() => ({ invoke: vi.fn(), fetch: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({ isHostedWebApp: true, invoke: host.invoke, hostedFetch: host.fetch }));
import { fileApi } from '../../../../shared/conversation/fileApi';

afterEach(() => { vi.restoreAllMocks(); host.invoke.mockReset(); host.fetch.mockReset(); });
const target = { path: 'report.txt', threadId: 'thread' };

it('uses the hosted read adapter and leaves copying to the visiting browser', async () => {
  host.invoke.mockResolvedValue({ path: 'C:/workspace/report.txt', text: 'report', saved: false });
  expect(await fileApi.perform(target, { type: 'copyContents' })).toEqual({
    path: 'C:/workspace/report.txt', text: 'report', saved: false,
  });
  expect(host.invoke).toHaveBeenCalledWith('codex_gui_hosted_file_action', {
    request: { target, action: { type: 'copyContents' } },
  });
});

it('rejects host clipboard actions and native app chooser', async () => {
  await expect(fileApi.perform(target, { type: 'copyFile' })).rejects.toThrow();
  await expect(fileApi.perform(target, { type: 'open', application: 'other' })).rejects.toThrow();
  expect(host.invoke).not.toHaveBeenCalled();
});

it('downloads a selected host file through a ticket without a host save dialog', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('鎶ュ憡.txt');
  });
  host.fetch.mockResolvedValue({ ok: true, json: async () => ({
    downloadPath: `/__codex_switch__/files/download/${'a'.repeat(64)}/file`, filename: '鎶ュ憡.txt',
  }) });
  expect(await fileApi.perform(target, { type: 'saveAs' })).toEqual({ path: 'report.txt', saved: true });
  expect(click).toHaveBeenCalledOnce();
  expect(host.invoke).not.toHaveBeenCalled();
});
