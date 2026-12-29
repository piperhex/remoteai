// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ServerSample, SshApi } from '../../../../../shared/terminal/ssh';
import { useServerMonitor } from '../../../../../shared/terminal/workspace/useServerMonitor';

import { withGuiToolWatch } from '../../../../../shared/remote-chat/toolUpdates';

it('observes the SSH workspace only while visible without issuing periodic monitor requests', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const values: ServerSample = { cpu: null, cpuPercent: 1, network: null, memory: null, disk: null, uptimeSeconds: 1 };
  const monitor = vi.fn<NonNullable<SshApi['monitor']>>().mockResolvedValue(values);
  const stopped = vi.fn();
  let push!: (sample: ServerSample) => void;
  withGuiToolWatch(monitor, (body, receive) => {
    expect(body).toEqual({ operation: 'guiTerminalSshMonitor', id: 'session' });
    push = receive as (sample: ServerSample) => void;
    return stopped;
  });
  const api: SshApi = { monitor, probe: vi.fn(), open: vi.fn(), files: vi.fn(),
    profiles: { list: vi.fn(), save: vi.fn(), remove: vi.fn() } };
  let current!: ReturnType<typeof useServerMonitor>;
  function Monitor() { current = useServerMonitor(api, 'session', true); return null; }
  const root = createRoot(document.createElement('div'));
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(<Monitor />));
    await act(async () => push(values));
    await advance(60_000);
    expect(current.reading?.values.uptimeSeconds).toBe(1);
    expect(monitor).not.toHaveBeenCalled();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(stopped).toHaveBeenCalledOnce();
    const stale = push;
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => push({ ...values, uptimeSeconds: 10 }));
    await act(async () => stale({ ...values, uptimeSeconds: 2 }));
    expect(current.reading?.values.uptimeSeconds).toBe(10);
    expect(monitor).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    hidden.mockRestore(); vi.useRealTimers(); vi.unstubAllGlobals();
  }
});
