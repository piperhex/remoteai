// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useTabletDevice } from '../../../../shared/remote-desktop/views/useTabletControls';

function Picker({ ids }: { ids: string[] }) {
  const { selected, choose } = useTabletDevice(ids.map(deviceId => ({
    deviceId, name: deviceId, online: true, platform: 'Windows',
  })));
  return <button onClick={() => choose('b')}>{selected?.deviceId}</button>;
}

it('never retargets an existing display selection when the online devices change', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  const root = createRoot(element);
  const render = async (...ids: string[]) => {
    await act(async () => root.render(<Picker ids={ids} />));
    return element.textContent;
  };
  try {
    expect(await render()).toBe('');
    expect(await render('a', 'b')).toBe('a');
    expect(await render('b', 'a')).toBe('a');
    expect(await render('b')).toBe('');
    expect(await render('a', 'b')).toBe('a');
    await act(async () => element.querySelector('button')!.click());
    expect(await render('a')).toBe('');
    expect(await render('a', 'b')).toBe('b');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
