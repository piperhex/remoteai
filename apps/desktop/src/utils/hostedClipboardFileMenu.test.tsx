// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useFileMenu } from '../../../../shared/conversation/useFileMenu';
import { fileApi } from '../../../../shared/conversation/fileApi';
import { message } from 'antd';
import { uiText } from '../../../../shared/localization/uiText';

vi.mock('../../../../shared/platform/localBackend', () => ({ isHostedWebApp: true, invoke: vi.fn() }));
vi.mock('../../../../shared/conversation/fileApi', async importOriginal => ({
  ...await importOriginal<object>(), fileApi: { applications: vi.fn(), perform: vi.fn() },
}));
vi.mock('antd', async importOriginal => ({
  ...await importOriginal<object>(), message: { success: vi.fn(), error: vi.fn() },
}));
let state: ReturnType<typeof useFileMenu>;
let root: Root;
function Harness() { state = useFileMenu({ path: 'C:/project/file.txt' }); return null; }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(fileApi.applications).mockResolvedValue([]);
  vi.mocked(fileApi.perform).mockResolvedValue({ path: 'C:/project/file.txt', text: 'file text', saved: false });
  root = createRoot(document.createElement('div')); act(() => root.render(<Harness />));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('enables hosted file reads and applications without claiming a remote environment', async () => {
  expect(state.desktop).toBe(true); expect(state.hostedLocal).toBe(true); expect(state.remote).toBe(false);
  await act(async () => state.setOpen(true));
  expect(fileApi.applications).toHaveBeenCalledOnce();
});

it('copies returned text into the accessing browser clipboard', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await act(async () => state.perform({ type: 'copyContents' }));
  expect(fileApi.perform).toHaveBeenCalledWith(expect.anything(), { type: 'copyContents' });
  expect(writeText).toHaveBeenCalledWith('file text');
});

it('never requests host clipboard file copying from a hosted page', async () => {
  await act(async () => state.perform({ type: 'copyFile' }));
  expect(fileApi.perform).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it('reports a started browser download rather than claiming that the file was saved', async () => {
  vi.mocked(fileApi.perform).mockResolvedValue({ path: 'C:/project/file.txt', saved: true });
  await act(async () => state.perform({ type: 'saveAs' }));
  expect(message.success).toHaveBeenCalledWith(expect.objectContaining({
    content: uiText('client.desktopMisc.browserDownloadStarted'),
  }));
});
